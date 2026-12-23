/* Library operations: add, remove/undo, progress, manual status changes, backups, player tab. */
(function (root) {
  const { model, store, log, meta, db, url: U } = root.WL;

  function snapshotFrom(pm, page) {
    pm = pm || {};
    return {
      originalTitle: pm.originalTitle || null, dearrowTitle: null,
      domTitle: (page && page.domTitle) || null,
      channel: pm.channel || (page && page.domChannel) || null, channelId: pm.channelId || null,
      description: pm.description || null, uploadDate: pm.uploadDate || null,
      tags: pm.tags || [], chapters: pm.chapters || [], viewCount: pm.viewCount != null ? pm.viewCount : null,
      capturedAt: Date.now(), hasThumb: false,
    };
  }

  /**
   * Add a video. p = { id, positionSec?, source, surface, context?, page?: {domTitle, domChannel, domDurationSec},
   *   pageMeta?: fields from the player response (trusted), tabId? }.
   * Returns { created, record }.
   */
  async function add(p) {
    if (!U.isValidId(p.id)) throw new Error('invalid video id');
    const settings = await store.getSettings();
    let created = false;
    const rec = await store.update(p.id, (cur) => {
      if (cur) {
        // already saved: keep the furthest position, never downgrade status
        if ((p.positionSec || 0) > (cur.positionSec || 0) && cur.status !== 'completed') {
          const r = Object.assign({}, cur, { positionSec: Math.round(p.positionSec), updatedAt: Date.now() });
          r.status = model.statusFromProgress(r, settings);
          return r;
        }
        return null;
      }
      created = true;
      let r = model.newRecord(p.id);
      r = model.applyMeta(r, Object.assign({}, p.pageMeta || {}, p.page || {}));
      r.snapshot = snapshotFrom(p.pageMeta, p.page);
      r.positionSec = Math.max(0, Math.round(p.positionSec || 0));
      r.status = model.statusFromProgress(r, settings);
      r.addedContext = Object.assign({ surface: p.surface || null, source: p.source || null }, p.context || {});
      return r;
    });
    await log.record({ type: 'video_added', videoId: p.id, tabId: p.tabId, surface: p.surface, data: {
      source: p.source, created, positionSec: rec.positionSec, status: rec.status,
      context: rec.addedContext && { surface: rec.addedContext.surface, fromVideoId: rec.addedContext.fromVideoId || null, referrer: rec.addedContext.referrer || null },
    } });
    if (created) {
      const tasks = ['thumb'];
      if (!rec.originalTitle || !rec.snapshot.description || !rec.durationSec) tasks.unshift('meta');
      tasks.push('sponsor', 'branding', 'ryd');
      await meta.enqueue(p.id, tasks);
    }
    return { created, record: rec };
  }

  /** Remove (asked for by the user). Returns the removed record so Undo can restore it. */
  async function remove(id, source, surface) {
    const rec = await store.remove(id);
    if (rec) await log.record({ type: 'video_removed', videoId: id, surface, data: { source, status: rec.status } });
    return rec;
  }

  async function restore(rec, source, surface) {
    if (!rec || !U.isValidId(rec.id)) return null;
    await store.update(rec.id, (cur) => cur ? model.mergeRecords(cur, rec) : rec);
    await log.record({ type: 'video_restored', videoId: rec.id, surface, data: { source } });
    return store.get(rec.id);
  }

  async function setStatus(id, action, source, surface) {
    const settings = await store.getSettings();
    let from = null, archivedAt = null, before = null;
    const rec = await store.update(id, (cur) => {
      if (!cur) return null;
      from = cur.status; archivedAt = cur.archivedAt; before = model.undoState(cur);
      return model.manual(cur, action, settings);
    });
    // re-opening something just archived is friction (spec: feature usage)
    if (rec && from === 'archived' && action === 'restore' && archivedAt && Date.now() - archivedAt < 10000) {
      await log.record({ type: 'friction', videoId: id, surface, data: { kind: 'archive_undone', featureId: 'item_archive', afterMs: Date.now() - archivedAt } });
    }
    if (rec && (from !== rec.status || action === 'reset')) {
      await log.record({ type: 'status_changed', videoId: id, surface, data: { from, to: rec.status, reason: 'manual_' + action, source } });
    }
    return { record: rec, before };
  }

  /** Undo status changes: items = [{ id, before }], `before` as returned by the change. */
  async function undoStatus(items, surface) {
    let n = 0;
    for (const it of items) {
      if (!it || !U.isValidId(it.id) || !it.before) continue;
      let from = null;
      const rec = await store.update(it.id, (cur) => { if (!cur) return null; from = cur.status; return model.applyUndo(cur, it.before); });
      if (!rec) continue;
      n++;
      if (from !== rec.status) await log.record({ type: 'status_changed', videoId: it.id, surface, data: { from, to: rec.status, reason: 'undo', source: 'undo' } });
    }
    return { undone: n };
  }

  /** Replace a video's tags. */
  async function setTags(id, tags, surface, via) {
    let before = [];
    tags = model.normaliseTags(tags);
    const rec = await store.update(id, (cur) => {
      if (!cur) return null;
      before = cur.tags || [];
      return Object.assign({}, cur, { tags, updatedAt: Date.now(), touchedAt: Date.now() });
    });
    const added = tags.filter((t) => !before.includes(t)), removed = before.filter((t) => !tags.includes(t));
    if (rec && (added.length || removed.length)) await log.record({ type: 'video_tagged', videoId: id, surface, data: { added, removed, count: tags.length, via: via || 'details' } });
    return rec;
  }

  async function setNote(id, note, surface) {
    note = String(note || '').slice(0, 5000);
    let had = false;
    const rec = await store.update(id, (cur) => {
      if (!cur) return null;
      had = !!cur.note;
      if ((cur.note || '') === note) return null;
      return Object.assign({}, cur, { note: note || null, updatedAt: Date.now(), touchedAt: Date.now() });
    });
    if (rec) await log.record({ type: 'video_noted', videoId: id, surface, data: { length: note.length, had } });
    return rec;
  }

  /** Bulk action on selected videos. Delete takes a backup first (spec 11.4). */
  async function bulk(ids, action, opts) {
    opts = opts || {};
    const t0 = Date.now();
    ids = ids.filter((id) => U.isValidId(id));
    if (action === 'delete' && ids.length) await backup('before_bulk_delete');
    let n = 0;
    const undo = [];
    for (const id of ids) {
      if (action === 'delete') { if (await store.remove(id)) { n++; await log.record({ type: 'video_removed', videoId: id, surface: opts.surface, data: { source: 'bulk' } }); } }
      else if (action === 'tag' || action === 'untag') {
        const cur = await store.get(id); if (!cur) continue;
        const t = new Set(cur.tags || []);
        for (const x of model.normaliseTags(opts.tags)) action === 'tag' ? t.add(x) : t.delete(x);
        await setTags(id, [...t], opts.surface, 'bulk'); n++;
      } else if (['complete', 'archive', 'restore', 'uncomplete', 'reset'].includes(action)) {
        const r = await setStatus(id, action, 'bulk', opts.surface);
        if (r.record) { n++; undo.push({ id, before: r.before }); }
      }
    }
    await log.record({ type: 'bulk_action', surface: opts.surface, data: { action, selected: ids.length, changed: n, tags: opts.tags ? opts.tags.length : 0, ms: Date.now() - t0 } });
    return { changed: n, undo };
  }

  /** Progress report from a watch page. Returns { record, transition }. */
  async function progress(id, p, tabId) {
    const settings = await store.getSettings();
    let transition = null, before = null;
    const rec = await store.update(id, (cur) => {
      if (!cur) return null;
      const out = model.applyProgress(cur, p, settings);
      transition = out.transition;
      // Undo of an automatic completion keeps the place I'd reached
      if (transition) before = model.undoState(Object.assign({}, out.record, { status: transition.from, completedAt: cur.completedAt, archivedAt: cur.archivedAt }));
      return out.record;
    });
    if (transition) {
      await log.record({ type: 'status_changed', videoId: id, tabId, surface: 'watch', data: Object.assign({ source: 'progress' }, transition) });
    }
    return { record: rec, transition, before };
  }

  /** Automatic archiving (spec 8): queued / in-progress videos untouched past their cutoff. Startup + daily. */
  async function autoArchive() {
    const settings = await store.getSettings();
    if (!settings.archiveQueuedDays && !settings.archiveInProgressDays) return 0;
    const now = Date.now();
    let n = 0;
    for (const r of await store.all()) {
      if (!model.archiveDue(r, settings, now)) continue;
      let from = null, idle = 0;
      const rec = await store.update(r.id, (cur) => {
        idle = cur ? model.archiveDue(cur, settings, now) : 0; // re-check under the lock
        if (!idle) return null;
        from = cur.status;
        return Object.assign({}, cur, { status: 'archived', archivedAt: now, updatedAt: now });
      });
      if (rec && from) {
        n++;
        await log.record({ type: 'status_changed', videoId: r.id, data: { from, to: 'archived', reason: 'auto_archive', idleDays: idle, source: 'daily_check' } });
      }
    }
    return n;
  }

  /** Automatic JSON backup (library + settings) to IndexedDB, keeping the last 5. */
  async function backup(reason) {
    const snap = await store.snapshot();
    const id = await db.addBackup({ ts: Date.now(), reason, count: snap.records.length, data: snap });
    await db.pruneBackups(5);
    await log.record({ type: 'backup_created', data: { reason, count: snap.records.length } });
    return id;
  }

  async function restoreBackup(backupId) {
    const b = await db.getBackup(backupId);
    if (!b) throw new Error('backup not found');
    await backup('before_restore');
    await store.replaceAll(b.data);
    await log.record({ type: 'backup_restored', data: { backupId, reason: b.reason, count: b.count } });
    return b.count;
  }

  /** Open a video in the reusable player tab (or a new one). */
  async function open(id, opts) {
    opts = opts || {};
    const settings = await store.getSettings();
    const rec = await store.get(id);
    let start = opts.startSec;
    if (start == null) start = model.resumeAt(rec, settings);
    const target = U.watchUrlAt(id, start || 0);
    let tab = null;
    const { playerTabId } = await browser.storage.session.get('playerTabId');
    // an evening run names its own tab: it always plays there, whatever the reuse setting says
    let reuseId = opts.tabId != null ? opts.tabId : settings.reusePlayerTab && !opts.newTab ? playerTabId : null;
    // opened from the sidebar or popup while looking at YouTube's home page, or at a video I've
    // completed: play it right there (anything else, e.g. a video still in progress, is left alone)
    if (opts.tabId == null && !opts.newTab) {
      const [active] = await browser.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
      const surface = active ? root.WL.format.surfaceFromUrl(active.url || '') : null;
      if (surface === 'home') reuseId = active.id;
      else if (surface === 'watch') {
        const cur = U.videoIdFrom(active.url);
        const curRec = cur && cur !== id ? await store.get(cur) : null;
        if (cur === id || (curRec && curRec.status === 'completed')) reuseId = active.id;
        else if (reuseId === active.id) reuseId = null; // never replace a video I haven't finished
      }
    }
    if (reuseId != null) {
      try {
        const t = await browser.tabs.get(reuseId);
        if (t && /^https:\/\/(www\.|m\.)?youtube\.com\//.test(t.url || '')) {
          tab = await browser.tabs.update(reuseId, { url: target, active: true });
          await browser.windows.update(tab.windowId, { focused: true });
        }
      } catch (e) { tab = null; }
    }
    const reused = !!tab;
    if (!tab) tab = await browser.tabs.create({ url: target, active: true });
    await browser.storage.session.set({ playerTabId: tab.id, ['opened:' + tab.id]: { id, ts: Date.now(), source: opts.source || 'library', surface: opts.surface } });
    await log.record({ type: 'video_opened', videoId: id, surface: opts.surface, data: { reused, startSec: start || 0, source: opts.source || 'library', status: rec && rec.status } });
    if (reused) await log.feature('player_tab_reuse', 'used', opts.surface);
    return { tabId: tab.id, reused };
  }

  root.WL.library = { add, remove, restore, setStatus, undoStatus, setTags, setNote, bulk, progress, autoArchive, backup, restoreBackup, open };
})(globalThis);
