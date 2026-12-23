/* "Fill my evening" runs (spec 11.7): the run lives in storage.session (the event page may sleep between videos).
 * It plays in the single player tab, advances only on a real end of a video (after a 10 s cancelable countdown on
 * the watch page), and ends if that tab closes or goes somewhere else. */
(function (root) {
  const { store, log, library, model } = root.WL;
  const U = root.WL.url;
  const KEY = 'eveningRun';

  async function get() { const o = await browser.storage.session.get(KEY); return o[KEY] || null; }
  async function put(run) { await browser.storage.session.set({ [KEY]: run }); }
  async function clear() { await browser.storage.session.remove(KEY); }

  async function titleOf(rec, id) { return rec ? model.displayTitle(rec, (await store.getSettings()).showDeArrowTitle) : id; }
  const left = (run) => run.items.slice(run.index).reduce((a, x) => a + (x.leftSec || 0), 0);
  const summary = (run, extra) => Object.assign({ runId: run.runId, n: run.items.length, index: run.index, budgetSec: run.budgetSec,
    totalSec: run.items.reduce((a, x) => a + (x.leftSec || 0), 0), mood: run.mood || 'any', edits: run.edits || 0 }, extra || {});

  async function start(m) {
    const items = (Array.isArray(m.items) ? m.items : []).filter((x) => x && U.isValidId(x.id)).slice(0, 40)
      .map((x) => ({ id: x.id, leftSec: Math.max(0, Math.round(Number(x.leftSec) || 0)), reason: String(x.reason || 'pick').slice(0, 20) }));
    if (!items.length) return { ok: false };
    const old = await get();
    if (old) await log.record({ type: 'evening_run', surface: m.surface, data: summary(old, { phase: 'stopped', reason: 'replaced' }) });
    const run = { runId: Date.now().toString(36), items, index: 0, budgetSec: Math.round(Number(m.budgetSec) || 0), mood: m.mood || 'any',
      edits: Math.max(0, Number(m.edits) || 0), startedAt: Date.now(), tabId: null, expectId: items[0].id };
    await put(run);
    const opened = await library.open(items[0].id, { surface: m.surface, source: 'evening' });
    run.tabId = opened.tabId;
    await put(run);
    await log.record({ type: 'evening_run', surface: m.surface, data: summary(run, { phase: 'started' }) });
    return { ok: true, run };
  }

  async function stop(reason, surface) {
    const run = await get();
    if (!run) return { ok: false };
    await clear();
    await log.record({ type: 'evening_run', surface, data: summary(run, { phase: 'stopped', reason: reason || 'user', watchedMin: Math.round((Date.now() - run.startedAt) / 60000) }) });
    return { ok: true };
  }

  /** The watch page saw a real end (not an ad, not a threshold completion). */
  async function ended(m, sender) {
    const run = await get();
    const tabId = sender && sender.tab && sender.tab.id;
    if (!run || tabId !== run.tabId || !run.items[run.index] || run.items[run.index].id !== m.id) return { run: false };
    const next = run.items[run.index + 1];
    if (next) { run.endedAt = Date.now(); await put(run); }
    if (!next) {
      await clear();
      await log.record({ type: 'evening_run', surface: 'watch', data: summary(run, { phase: 'finished', index: run.index + 1, watchedMin: Math.round((Date.now() - run.startedAt) / 60000) }) });
      return { run: true, done: true };
    }
    const rec = await store.get(next.id);
    return { run: true, seconds: 10, next: { id: next.id, title: await titleOf(rec, next.id), position: run.index + 2, n: run.items.length } };
  }

  /** Move to the next item (countdown ran out, or "Play now"). */
  async function advance(m) {
    const run = await get();
    if (!run || !run.items[run.index] || run.items[run.index].id !== m.from) return { ok: false };
    run.index++;
    const it = run.items[run.index];
    if (!it) { await clear(); return { ok: false }; }
    run.expectId = it.id; run.endedAt = null;
    await put(run);
    const opened = await library.open(it.id, { surface: 'watch', source: 'evening', tabId: run.tabId });
    run.tabId = opened.tabId;
    await put(run);
    await log.record({ type: 'evening_run', surface: 'watch', data: summary(run, { phase: 'advanced', via: ['now', 'autoplay'].includes(m.via) ? m.via : 'countdown' }) });
    return { ok: true };
  }

  async function state() {
    const run = await get();
    if (!run) return null;
    const ids = run.items.map((x) => x.id);
    const recs = await Promise.all(ids.map((id) => store.get(id)));
    return Object.assign({}, run, { leftSec: left(run), titles: await Promise.all(recs.map((r, i) => titleOf(r, ids[i]))) });
  }

  // the run ends when its tab closes, or navigates to a video that isn't the one the run expects
  browser.tabs.onRemoved.addListener(async (tabId) => {
    const run = await get();
    if (run && run.tabId === tabId) await stop('tab_closed', 'background');
  });
  browser.tabs.onUpdated.addListener(async (tabId, info) => {
    if (!info.url) return;
    const run = await get();
    if (!run || run.tabId !== tabId) return;
    const id = U.videoIdFrom(info.url);
    const cur = run.items[run.index];
    if (id && (id === run.expectId || (cur && id === cur.id))) return;
    // YouTube's own autoplay beat our countdown (its cancel button moved or wasn't there): carry on with the run
    if (id && run.endedAt && Date.now() - run.endedAt < 25000 && run.items[run.index + 1]) {
      await log.record({ type: 'friction', surface: 'background', data: { kind: 'autoplay_raced', featureId: 'evening_countdown' } });
      await advance({ from: cur.id, via: 'autoplay' });
      return;
    }
    await stop(id ? 'navigated_other_video' : 'navigated_away', 'background');
  });

  root.WL.eveningRun = { start, stop, ended, advance, state };
})(globalThis);
