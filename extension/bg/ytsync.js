/* YouTube history sync, background side (see lib/ytsync.js for the rules).
 *   sync(trigger)     fetch youtube.com/feed/history (my signed-in session), reconcile page one
 *   ingest(items, …)  reconcile readings from content scripts: progress bars on thumbnails anywhere on
 *                     YouTube, and every item on the history page as I scroll it (YouTube's own paging)
 *   undo()            put back what the last sync changed
 * State in storage.local 'ytSync'. Never throws to callers. */
(function (root) {
  const { store, log, library, db, ytsync: Y, parse, settings: S, events: EV } = root.WL;
  const SRC = root.WL.sources.HISTORY;
  const { READING } = root.WL.sources;
  const U = root.WL.url;
  const HISTORY_URL = 'https://www.youtube.com/feed/history?hl=en';
  const MIN_GAP_MS = { alarm: 25 * 60000, startup: 0, ui: 10 * 60000, youtube: 10 * 60000, manual: 0 };
  let running = null;

  async function getState() {
    const { ytSync } = await browser.storage.local.get('ytSync');
    return ytSync || { lastAttemptAt: 0, lastOkAt: 0, account: null, result: null, gapSince: null, changes: [], changesAt: 0, backedUp: false };
  }
  async function setState(patch) {
    const cur = await getState();
    const next = Object.assign({}, cur, patch);
    await browser.storage.local.set({ ytSync: next });
    return next;
  }

  async function sync(trigger, opts) {
    if (running) return running;
    running = doSync(trigger || 'manual', opts || {}).catch((e) => {
      log.error('ytsync', e);
      return { state: 'error', message: String((e && e.message) || e).slice(0, 200) };
    }).finally(() => { running = null; });
    return running;
  }

  async function doSync(trigger, opts) {
    const cfg = await store.getSettings();
    if (!cfg.ytHistorySync) return { state: 'off' };
    const st = await getState();
    const now = Date.now();
    if (trigger !== 'manual' && now - (st.lastAttemptAt || 0) < (MIN_GAP_MS[trigger] != null ? MIN_GAP_MS[trigger] : 10 * 60000)) return { state: 'skipped' };
    await setState({ lastAttemptAt: now });
    const t0 = Date.now();
    let res;
    try { res = await fetch(HISTORY_URL, { credentials: 'include', cache: 'no-store' }); }
    catch (e) { return finish(trigger, { state: 'network', ms: Date.now() - t0 }); }
    if (!res.ok) return finish(trigger, { state: 'http_' + res.status, ms: Date.now() - t0 });
    if (/(^|\/\/)consent\./.test(res.url || '')) return finish(trigger, { state: 'consent', ms: Date.now() - t0 });
    const html = await res.text();
    const signed = Y.signedIn(html);
    if (signed === false || /accounts\.google\.com\/ServiceLogin/.test(res.url || '')) return finish(trigger, { state: 'signed_out', ms: Date.now() - t0 });
    const account = Y.accountOf(html);
    if (st.account && account && account !== st.account && !opts.adoptAccount) return finish(trigger, { state: 'other_account', ms: Date.now() - t0 });
    const data = parse.extractInitialData(html);
    if (!data) return finish(trigger, { state: 'parse_failed', ms: Date.now() - t0 });
    const { items, hasMore, list } = Y.parseHistory(data, now);
    if (!items.length) return finish(trigger, { state: 'empty', ms: Date.now() - t0, signedIn: signed });
    const gap = Y.hasGap(items, hasMore, st.lastOkAt);
    const r = await ingest(items, { source: SRC.YOUTUBE_HISTORY, surface: 'background' });
    r.removed = await verify(list, hasMore, now, now);
    const patch = { lastOkAt: now };
    if (account) patch.account = account;
    if (gap) patch.gapSince = Y.midnight(st.lastOkAt);
    else if (st.gapSince && items.some((i) => i.day != null && i.day <= st.gapSince)) patch.gapSince = null;
    await setState(patch);
    return finish(trigger, Object.assign({ state: 'ok', items: items.length, hasMore, gap: gap || !!(await getState()).gapSince, ms: Date.now() - t0 }, r));
  }

  async function finish(trigger, result) {
    result.at = Date.now();
    result.trigger = trigger;
    await setState({ result });
    await log.record({ type: 'youtube_sync', surface: 'background', data: {
      trigger, state: result.state, items: result.items || 0, updated: result.updated || 0, completed: result.completed || 0,
      progressed: result.progressed || 0, history: result.history || 0, gap: !!result.gap, hasMore: !!result.hasMore, ms: result.ms || 0,
    } });
    return result;
  }

  const KEEP = ['status', 'positionSec', 'completedAt', 'completedElsewhere', 'archivedAt', 'durationSec'];

  /**
   * Reconcile readings. items: [{ id, pct, day, title?, channel?, durationSec? }].
   * ctx.source: youtube_history (page fetch), history_page (I scrolled it), thumbnail (a progress bar
   * on a thumbnail: library videos only, never logged as a watch).
   */
  async function ingest(items, ctx) {
    const cfg = await store.getSettings();
    if (!cfg.ytHistorySync) return { updated: 0 };
    const st = await getState();
    const now = Date.now();
    const source = ctx.source || SRC.YOUTUBE_HISTORY;
    const changes = [];
    let completed = 0, progressed = 0, history = 0;
    for (const it of items) {
      if (!it || !U.isValidId(it.id)) continue;
      const pct = it.pct == null ? null : Math.max(0, Math.min(100, Math.round(+it.pct)));
      const day = it.day != null ? it.day : (it.dayLabel ? Y.dayFromLabel(it.dayLabel, it.listAt || now) : null);
      // a history reading needs its day: without one it didn't come from the history list
      if (source !== READING.THUMBNAIL && day == null) continue;
      const item = { pct, day, durationSec: it.durationSec || null };
      let before = null, kind = null;
      if (pct != null) {
        if (!st.backedUp && source !== READING.THUMBNAIL) { await library.backup('before_youtube_sync'); st.backedUp = true; await setState({ backedUp: true }); }
        await store.update(it.id, (cur) => {
          const out = Y.applyRemote(cur, item, cfg, now, source);
          if (!out) return null;
          before = {}; for (const k of KEEP) before[k] = cur[k] == null ? null : cur[k];
          kind = out.kind;
          return out.record;
        });
      }
      if (kind === 'completed' || kind === 'progress') {
        changes.push({ id: it.id, before, kind });
        if (kind === 'completed') completed++; else progressed++;
        const rec = await store.get(it.id);
        if (rec && rec.status !== before.status) {
          await log.record({ type: 'status_changed', videoId: it.id, surface: ctx.surface || 'background', data: { from: before.status, to: rec.status, reason: 'youtube_history', source, pct } });
        }
      }
      if (source !== READING.THUMBNAIL && await logWatch(it, day, now, cfg)) history++;
    }
    if (changes.length) {
      // Undo covers the latest batch; batches within 10 minutes (sync + scrolling history) are combined
      const prev = now - (st.changesAt || 0) < 10 * 60000 ? (st.changes || []) : [];
      const merged = prev.concat(changes.filter((c) => !prev.some((p) => p.id === c.id)));
      await setState({ changes: merged.slice(-500), changesAt: now });
    }
    return { updated: changes.length, completed, progressed, history };
  }

  /** Log a remote watch as historical_watch (shows in Completed → history), once per video per day,
   * and not when this browser's own watch that day got as far (that's already there as a watch here).
   * A later reading of the same day that is further on updates the entry. */
  async function logWatch(it, day, now, cfg) {
    const info = EV.info('historical_watch');
    const groupKey = S.GROUP_SETTING[info.group];
    if (cfg.logPaused || (groupKey && cfg[groupKey] === false)) return false;
    const d = day == null ? Y.midnight(now) : day;
    const end = d + Y.DAY;
    await log.flush();
    const same = (t) => t >= d && t < end;
    const pct = it.pct == null ? null : it.pct;
    const today = ((await db.eventsForVideos([it.id], ['historical_watch', 'watch_start', 'watch_summary']))[it.id] || []).filter((e) => same(e.ts));
    const of = (type) => today.filter((e) => e.type === type);
    const logged = of('historical_watch');
    if (logged.length) {
      const e = logged.find((x) => x.data && x.data.source === SRC.YOUTUBE_HISTORY);
      const patch = {};
      if (e && pct != null && (e.data.pct == null || pct > e.data.pct)) patch.pct = pct;
      if (e && !e.data.durationSec && it.durationSec) patch.durationSec = it.durationSec;
      if (Object.keys(patch).length) await db.patchEventData(e.id, patch);
      return false;
    }
    const starts = of('watch_start'), sums = of('watch_summary');
    if (starts.length) {
      // watched here: log it only if I got further on another device after closing it here
      const last = (l) => Math.max(...l.map((e) => e.ts));
      if (pct == null || !sums.length || last(starts) > last(sums)) return false; // still open here, or nothing to compare
      const reached = sums.map(root.WL.history.pctOf);
      if (reached.includes(null) || pct <= Math.max(...reached) + 2) return false;
    }
    await db.addEvents([{
      ts: Y.watchTs(day, now), type: 'historical_watch', schemaVersion: info.v, group: info.group,
      sessionId: null, tabId: null, surface: 'youtube_history', videoId: it.id,
      data: { imported: false, source: SRC.YOUTUBE_HISTORY, product: 'youtube', title: it.title || null, channel: it.channel || null, channelId: null, durationSec: it.durationSec || null, pct },
    }]);
    return true;
  }

  /** Drop synced entries that YouTube's history list contradicts (see ytsync.contradicted). */
  async function verify(list, more, now, listAt) {
    if (!list.length) return 0;
    const from = list[list.length - 1].day;
    const events = [];
    await log.flush();
    await db.eachEvent(from, now, (e) => { if (e.type === 'historical_watch') events.push(e); });
    const ids = Y.contradicted(list, more, events, now, listAt);
    if (!ids.length) return 0;
    await db.deleteEventIds(ids);
    await log.record({ type: 'youtube_sync', surface: 'background', data: { trigger: 'verify', state: 'removed', items: list.reduce((n, s) => n + s.ids.length, 0), removed: ids.length } });
    return ids.length;
  }

  /** The history page as shown (content script): [{ label, ids }] newest first. */
  async function historyList(sections, more, listAt) {
    const cfg = await store.getSettings();
    if (!cfg.ytHistorySync) return 0;
    const now = Date.now();
    const list = sections.map((s) => ({ day: Y.dayFromLabel(s.label, listAt), ids: s.ids }));
    return verify(list, more, now, listAt);
  }

  async function undo() {
    const st = await getState();
    let n = 0;
    for (const c of st.changes || []) {
      let from = null;
      const rec = await store.update(c.id, (cur) => { if (!cur) return null; from = cur.status; return Object.assign({}, cur, c.before, { touchedAt: Date.now(), updatedAt: Date.now() }); });
      if (rec && from) {
        n++;
        if (from !== rec.status) await log.record({ type: 'status_changed', videoId: c.id, surface: 'library_page', data: { from, to: rec.status, reason: 'youtube_sync_undo', source: SRC.YOUTUBE_HISTORY } });
      }
    }
    // the remote memo stays on each record, so the same readings don't apply again
    await setState({ changes: [], changesAt: 0 });
    return { undone: n };
  }

  async function status() {
    const st = await getState();
    const cfg = await store.getSettings();
    return { enabled: !!cfg.ytHistorySync, lastOkAt: st.lastOkAt, result: st.result, gapSince: st.gapSince, changes: (st.changes || []).length, changesAt: st.changesAt, account: !!st.account };
  }

  /** Scrolling the history page back past the last sync closes a gap. */
  async function historyScrolled(items) {
    const st = await getState();
    if (!st.gapSince) return;
    const now = Date.now();
    if (items.some((i) => { const d = Y.dayFromLabel(i.dayLabel, i.listAt || now); return d != null && d <= st.gapSince; })) await setState({ gapSince: null, result: Object.assign({}, st.result, { gap: false }) });
  }

  async function dismiss() { await setState({ changes: [], changesAt: 0 }); return true; }

  root.WL.ytsyncBg = { sync, ingest, undo, status, dismiss, historyScrolled, historyList };
})(globalThis);
