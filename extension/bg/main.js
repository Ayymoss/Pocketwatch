/* Background entry: message router, context menu, keyboard command, alarms, startup. */
(function (root) {
  const { store, log, library, gather, meta, db, url: U } = root.WL;
  const NAV_INTENT_MS = 2 * 60 * 1000;
  const navIntents = new Map(); // videoId -> { surface, button, ts, fromVideoId }

  // ---------- errors ----------
  self.addEventListener('error', (e) => log.error('bg_uncaught', e.error || e.message));
  self.addEventListener('unhandledrejection', (e) => log.error('bg_unhandled_rejection', e.reason));

  // ---------- startup ----------
  async function init() {
    await store.migrateIfNeeded((reason) => library.backup(reason));
    const { index } = await browser.storage.local.get('index');
    if (!index) await store.rebuildIndex();
    setupMenus();
    browser.alarms.create('tabs_snapshot', { periodInMinutes: 15, delayInMinutes: 1 });
    browser.alarms.create('meta_kick', { periodInMinutes: 2 });
    browser.alarms.create('daily', { periodInMinutes: 24 * 60, delayInMinutes: 5 });
    // weekly alarms: keep the existing schedule across browser restarts
    if (!(await browser.alarms.get('availability'))) browser.alarms.create('availability', { periodInMinutes: 7 * 24 * 60, delayInMinutes: 30 });
    if (!(await browser.alarms.get('weekly_backup'))) browser.alarms.create('weekly_backup', { periodInMinutes: 7 * 24 * 60, delayInMinutes: 10 });
    meta.kick();
    library.autoArchive().catch((e) => log.error('auto_archive', e));
    root.WL.tabs.init().catch((e) => log.error('tabs_init', e));
    downloadsBackup(false).catch((e) => log.error('downloads_backup', e));
    purgeMusic().catch((e) => log.error('purge_music', e));
    if (!(await browser.alarms.get('ytsync'))) browser.alarms.create('ytsync', { periodInMinutes: 30, delayInMinutes: 30 });
    setTimeout(() => root.WL.ytsyncBg.sync('startup'), 20000);
  }

  // 0.2.2 dropped YouTube Music: remove Music plays an earlier Takeout import put in the log (once).
  async function purgeMusic() {
    const { musicPurged } = await browser.storage.local.get('musicPurged');
    if (musicPurged) return;
    await log.flush();
    await db.deleteMusicHistory();
    await browser.storage.local.set({ musicPurged: true });
  }

  function setupMenus() {
    browser.menus.removeAll().then(() => {
      browser.menus.create({
        id: 'wl-add-link', title: 'Add to Watch Library', contexts: ['link'],
        targetUrlPatterns: ['*://*.youtube.com/watch*', '*://*.youtube.com/shorts/*', '*://*.youtube.com/live/*', '*://youtu.be/*', '*://*.youtube-nocookie.com/embed/*'],
      });
      browser.menus.create({
        id: 'wl-add-page', title: 'Add this video to Watch Library', contexts: ['page', 'video'],
        documentUrlPatterns: ['*://*.youtube.com/watch*', '*://*.youtube.com/live/*'],
      });
    });
  }

  browser.runtime.onInstalled.addListener(() => init().catch((e) => log.error('init', e)));
  browser.runtime.onStartup.addListener(() => init().catch((e) => log.error('init', e)));
  if (browser.runtime.onSuspend) browser.runtime.onSuspend.addListener(() => { log.flush(); });

  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings) store.onSettingsChanged(changes.settings.newValue);
  });

  // ---------- context menu ----------
  browser.menus.onClicked.addListener(async (info, tab) => {
    const target = info.menuItemId === 'wl-add-link' ? info.linkUrl : (info.pageUrl || (tab && tab.url));
    const parsed = !U.isMusicUrl(target) && U.parseVideoUrl(target);
    if (!parsed) return;
    let referrer = null;
    try { referrer = new URL(info.pageUrl || '').hostname || null; } catch (e) { /* ignore */ }
    const surface = root.WL.format.surfaceFromUrl(info.pageUrl || '');
    const { created } = await library.add({ id: parsed.id, positionSec: parsed.startSec, source: 'context_menu', surface, tabId: tab && tab.id, context: { referrer } });
    await log.feature('context_menu_add', 'used', surface, { created });
    if (tab && tab.id != null) {
      browser.tabs.sendMessage(tab.id, { type: 'toast', text: created ? 'Added to Watch Library' : 'Already in Watch Library' }).catch(() => {});
    }
  });

  // ---------- keyboard command ----------
  browser.commands.onCommand.addListener(async (name) => {
    if (name !== 'add-and-close') return;
    const [tab] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab || U.isMusicUrl(tab.url) || !U.parseVideoUrl(tab.url)) return;
    try {
      const res = await browser.tabs.sendMessage(tab.id, { type: 'cmdAddClose' });
      if (res && res.ok) return;
    } catch (e) { /* content script missing: fall back */ }
    try {
      const [r] = await browser.scripting.executeScript({ target: { tabId: tab.id }, func: gather.probe });
      const p = (r && r.result) || {};
      const parsed = U.parseVideoUrl(p.href || tab.url);
      await library.add({ id: parsed.id, positionSec: p.currentTime || parsed.startSec, source: 'shortcut_add_close', surface: 'watch', tabId: tab.id,
        pageMeta: p.pr ? root.WL.parse.playerResponseToMeta(p.pr, parsed.id) : null });
      await log.feature('shortcut_add_close', 'used', 'watch', { fallback: true });
      await log.flush();
      await browser.tabs.remove(tab.id);
    } catch (e) { log.error('cmd_add_close', e); }
  });

  /** Weekly JSON backup to Downloads/Pocketwatch (optional `downloads` permission; off by default). */
  async function downloadsBackup(force) {
    const settings = await store.getSettings();
    if (!force && !settings.backupToDownloads) return null;
    if (!(await browser.permissions.contains({ permissions: ['downloads'] }))) return null;
    const { lastDownloadsBackup } = await browser.storage.local.get('lastDownloadsBackup');
    if (!force && lastDownloadsBackup && Date.now() - lastDownloadsBackup < 7 * 86400000 - 3600000) return null;
    const snap = await store.snapshot();
    const blobUrl = URL.createObjectURL(new Blob([JSON.stringify(snap)], { type: 'application/json' }));
    try {
      await browser.downloads.download({ url: blobUrl, filename: `Pocketwatch/pocketwatch-backup-${new Date().toISOString().slice(0, 10)}.json`, saveAs: false, conflictAction: 'uniquify' });
    } finally { setTimeout(() => URL.revokeObjectURL(blobUrl), 60000); }
    await browser.storage.local.set({ lastDownloadsBackup: Date.now() });
    await log.record({ type: 'backup_created', data: { reason: force ? 'downloads_manual' : 'downloads_weekly', count: snap.records.length, target: 'downloads' } });
    return snap.records.length;
  }

  // ---------- alarms ----------
  browser.alarms.onAlarm.addListener(async (a) => {
    if (a.name === 'tabs_snapshot') {
      const c = await gather.countTabs();
      const wins = await browser.windows.getAll();
      await log.record({ type: 'tabs_snapshot', data: Object.assign({ windows: wins.length }, c) });
    } else if (a.name === 'meta_kick') meta.sweep().catch((e) => log.error('meta_sweep', e));
    else if (a.name === 'availability') { const s = await store.getSettings(); if (s.availabilityCheck) meta.checkAvailability().catch((e) => log.error('availability', e)); }
    else if (a.name === 'ytsync') root.WL.ytsyncBg.sync('alarm');
    else if (a.name === 'weekly_backup') downloadsBackup(false).catch((e) => log.error('downloads_backup', e));
    else if (a.name === 'daily') {
      meta.refreshIntegrations(100).then(() => meta.kick()).catch((e) => log.error('integrations_refresh', e)); await library.autoArchive().catch((e) => log.error('auto_archive', e)); await log.prune(); }
  });

  // ---------- popup "opened and closed without acting" ----------
  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== 'popup') return;
    let acted = false;
    const opened = Date.now();
    port.onMessage.addListener((m) => { if (m && m.acted) acted = true; });
    port.onDisconnect.addListener(() => {
      if (!acted) log.record({ type: 'friction', surface: 'extension_popup', data: { kind: 'popup_no_action', featureId: 'popup', openMs: Date.now() - opened } });
    });
  });

  // ---------- where did a watch session come from ----------
  async function originFor(tabId, videoId) {
    if (tabId != null) {
      const key = 'opened:' + tabId;
      const o = (await browser.storage.session.get(key))[key];
      if (o && o.id === videoId && Date.now() - o.ts < 5 * 60000) {
        await browser.storage.session.remove(key);
        return { source: 'library', surface: o.surface || 'library_page' };
      }
    }
    const n = navIntents.get(videoId);
    if (n && Date.now() - n.ts < NAV_INTENT_MS) {
      navIntents.delete(videoId);
      return { source: n.surface, surface: n.surface, button: n.button, fromVideoId: n.fromVideoId || null };
    }
    return null;
  }

  // ---------- messages ----------
  const handlers = {
    async add(m, sender) {
      const tabId = sender.tab && sender.tab.id;
      const res = await library.add({ id: m.id, positionSec: m.positionSec, source: m.source, surface: m.surface, context: m.context, page: m.page, pageMeta: m.pageMeta, tabId });
      if (m.closeTab && tabId != null) {
        await log.flush();
        setTimeout(() => browser.tabs.remove(tabId).catch(() => {}), 50);
      }
      return res;
    },
    async remove(m) { return library.remove(m.id, m.source, m.surface); },
    async restore(m) { return library.restore(m.record, m.source, m.surface); },
    async status(m) { return library.setStatus(m.id, m.action, m.source, m.surface); },
    async setTags(m) { return library.setTags(m.id, Array.isArray(m.tags) ? m.tags.map(String) : [], m.surface); },
    async eveningStart(m) { return root.WL.eveningRun.start(m); },
    async eveningStop(m) { return root.WL.eveningRun.stop(m.reason || 'user', m.surface); },
    async eveningState() { return root.WL.eveningRun.state(); },
    async eveningEnded(m, sender) { return root.WL.eveningRun.ended(m, sender); },
    async eveningAdvance(m) { return root.WL.eveningRun.advance(m); },
    /** Titles for videos not in the library (oEmbed), for confirming "Add the rest of this series". At most 20. */
    async peekTitles(m) {
      const ids = (Array.isArray(m.ids) ? m.ids : []).filter((id) => U.isValidId(id)).slice(0, 20);
      return Promise.all(ids.map(async (id) => {
        try {
          const res = await meta.timedFetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + id));
          if (!res.ok) return { id, title: null, gone: res.status === 404 || res.status === 400 || res.status === 401 };
          const j = await res.json();
          return { id, title: j.title || null, channel: j.author_name || null };
        } catch (e) { return { id, title: null }; }
      }));
    },
    /** Home-page shelf: continue watching first, then two random queued picks. */
    async shelf() {
      const s = await store.getSettings();
      if (!s.homeShelf) return [];
      const M = root.WL.model;
      const all = Object.values(await store.all()).filter((r) => !(r.availability && r.availability.state === 'unavailable'));
      const cont = all.filter((r) => r.status === 'in_progress').sort((a, b) => (b.lastWatchedAt || 0) - (a.lastWatchedAt || 0)).slice(0, 4);
      const queued = all.filter((r) => r.status === 'queued');
      const picks = [];
      while (picks.length < Math.min(2, queued.length)) picks.push(queued.splice(Math.floor(Math.random() * queued.length), 1)[0]);
      return cont.map((r) => ['continue', r]).concat(picks.map((r) => ['pick', r])).map(([why, r]) => ({
        id: r.id, why, title: (s.showDeArrowTitle && r.dearrowTitle) || r.originalTitle || r.domTitle || r.id, channel: r.channel || null,
        pct: M.progressPct(r), leftSec: M.remaining(r, s.sbCategories), positionSec: r.status === 'in_progress' ? Math.max(0, (r.positionSec || 0) - s.resumeRewindSec) : 0,
      }));
    },
    async seriesState() { const { seriesOverrides } = await browser.storage.local.get('seriesOverrides'); return seriesOverrides || {}; },
    /** Series corrections (spec 11.6), remembered: confirm | reject | remove (split one off) | order | make (merge a selection). */
    async seriesEdit(m) {
      const { seriesOverrides } = await browser.storage.local.get('seriesOverrides');
      const o = Object.assign({ rejected: [], removed: {}, accepted: [], order: {}, manual: {}, extra: {} }, seriesOverrides || {});
      const unpin = (id) => { for (const k in o.extra) o.extra[k] = o.extra[k].filter((x) => x !== id); for (const k in o.manual) o.manual[k].ids = o.manual[k].ids.filter((x) => x !== id); };
      const key = String(m.key || '');
      if (m.op === 'confirm' && key && !o.accepted.includes(key)) o.accepted.push(key);
      else if (m.op === 'reject' && key) { if (!o.rejected.includes(key)) o.rejected.push(key); o.accepted = o.accepted.filter((k) => k !== key); delete o.manual[key]; }
      else if (m.op === 'remove' && m.id) { o.removed[m.id] = true; unpin(m.id); }
      else if (m.op === 'add' && key && m.id) {
        // dragged into a series (or added as a missing part): it belongs there from now on
        unpin(m.id); delete o.removed[m.id];
        if (o.manual[key]) o.manual[key].ids.push(String(m.id));
        else { if (!o.extra[key]) o.extra[key] = []; o.extra[key].push(String(m.id)); }
        if (Array.isArray(m.ids)) o.order[key] = m.ids.map(String).slice(0, 500);
      }
      else if (m.op === 'order' && key && Array.isArray(m.ids)) o.order[key] = m.ids.map(String).slice(0, 500);
      else if (m.op === 'make' && Array.isArray(m.ids) && m.ids.length >= 2) {
        const k = 'manual|' + Date.now().toString(36);
        for (const id of m.ids) delete o.removed[id];
        for (const k2 in o.manual) o.manual[k2].ids = o.manual[k2].ids.filter((x) => !m.ids.includes(x));
        o.manual[k] = { title: String(m.title || 'Series').slice(0, 200), ids: m.ids.map(String) };
      } else return { ok: false };
      await browser.storage.local.set({ seriesOverrides: o });
      await log.record({ type: 'series_edited', surface: m.surface, data: { op: m.op, n: m.op === 'add' ? 1 : Array.isArray(m.ids) ? m.ids.length : 1, manual: m.op === 'make' || key.startsWith('manual|'), via: m.via || null } });
      return { ok: true };
    },
    async setNote(m) { return library.setNote(m.id, m.note, m.surface); },
    async bulk(m) { return library.bulk(Array.isArray(m.ids) ? m.ids : [], m.action, { surface: m.surface, tags: Array.isArray(m.tags) ? m.tags.map(String) : null }); },
    async progress(m, sender) {
      try { return await library.progress(m.id, m, sender.tab && sender.tab.id); }
      catch (e) { await log.record({ type: 'progress_save_failed', videoId: m.id, data: { message: String(e.message || e).slice(0, 300) } }); throw e; }
    },
    async get(m) { return store.get(m.id); },
    async watchInfo(m, sender) {
      const tabId = sender.tab && sender.tab.id;
      // Don't hold the record back for a SponsorBlock fetch: wait briefly, then answer with what is
      // cached and say segments are pending (the fetch carries on and is stored).
      let pending = false;
      const seg = meta.segmentsFor(m.id).catch(() => []);
      const [record, origin] = await Promise.all([store.get(m.id), originFor(tabId, m.id)]);
      const segments = await Promise.race([seg, new Promise((r) => setTimeout(() => { pending = true; r(null); }, 1500))]);
      return { record, segments: segments || (record && record.sponsor && record.sponsor.segments) || [], segmentsPending: pending, origin, settings: await store.getSettings() };
    },
    async log(m, sender) {
      const tabId = sender.tab ? sender.tab.id : null;
      for (const e of (m.events || [])) await log.record(Object.assign({}, e, { tabId: e.tabId != null ? e.tabId : tabId }));
      if (m.flush) await log.flush();
      return true;
    },
    async navIntent(m, sender) {
      navIntents.set(m.videoId, { surface: m.surface, button: m.button, ts: Date.now(), fromVideoId: m.fromVideoId });
      if (m.button === 'middle' || m.button === 'new_tab') {
        await log.record({ type: 'tab_opened', videoId: m.videoId, tabId: sender.tab && sender.tab.id, surface: m.surface, data: { button: m.button, inLibrary: !!m.inLibrary } });
      }
      return true;
    },
    async gather(m) { return gather.gather({ includeActive: m.includeActive, surface: m.surface }); },
    async closeGathered(m) { return gather.closeGathered(m.tabIds, m.surface); },
    async countTabs() { return gather.countTabs(); },
    async open(m) { return library.open(m.id, { surface: m.surface, startSec: m.startSec, newTab: m.newTab }); },
    async list() { return store.all(); },
    async openLibrary(m) {
      const url = browser.runtime.getURL('ui/library.html') + (m.focus ? '#focus=' + encodeURIComponent(m.focus) : '');
      let existing = [];
      try { existing = await browser.tabs.query({ url: browser.runtime.getURL('ui/library.html') + '*' }); } catch (e) { existing = []; }
      if (existing.length) {
        await browser.tabs.update(existing[0].id, { url, active: true });
        await browser.windows.update(existing[0].windowId, { focused: true });
      } else await browser.tabs.create({ url });
      return true;
    },
    async settings() { return store.getSettings(); },
    async setSetting(m) {
      const r = await store.setSetting(m.key, m.value);
      if (JSON.stringify(r.old) !== JSON.stringify(r.value)) {
        const def = root.WL.settings.DEFAULTS[m.key];
        await log.record({ type: 'setting_changed', surface: m.surface, data: { key: m.key, from: r.old, to: r.value, isDefault: JSON.stringify(r.value) === JSON.stringify(def) } });
      }
      return r.value;
    },
    async backup(m) { return library.backup(m.reason || 'manual'); },
    async listBackups() { return db.listBackups(); },
    async restoreBackup(m) { return library.restoreBackup(m.id); },
    async checkAvailability() { return meta.checkAvailability({ limit: 500 }); },
    async downloadsBackup() { return downloadsBackup(true); },
    async popupState() { const s = await browser.storage.session.get('badgeShown'); return { badgeShown: s.badgeShown || 0 }; },
    /** Add a list of videos (pasted URLs, a bookmarks folder). A &t= becomes the starting position. */
    async importUrls(m) {
      const items = (Array.isArray(m.items) ? m.items : []).filter((x) => x && U.isValidId(x.id)).slice(0, 5000);
      if (items.length > 20) await library.backup('before_import');
      let added = 0, already = 0;
      for (const it of items) {
        const r = await library.add({ id: it.id, positionSec: it.startSec || 0, source: m.source, surface: m.surface, page: it.title ? { domTitle: it.title } : null, context: m.context || {} });
        if (r.created) added++; else already++;
      }
      await log.record({ type: 'import_done', surface: m.surface, data: { kind: m.source, added, merged: already, skipped: 0 } });
      return { added, already };
    },
    async exportData(m) {
      const snap = await store.snapshot();
      await log.record({ type: 'export_done', surface: m.surface, data: { kind: 'json', count: snap.records.length } });
      return snap;
    },
    // Google Takeout import (the page parses; see bg/takeout-import.js)
    takeoutState() { return root.WL.takeoutImport.state(); },
    takeoutLoggedKeys() { return root.WL.takeoutImport.loggedKeys(); },
    takeoutLocalStarts(m) { return root.WL.takeoutImport.localStarts(m.ids); },
    takeoutApply(m) { return root.WL.takeoutImport.apply(m); },
    takeoutBackfill(m) { return root.WL.takeoutImport.backfill(m); },
    takeoutFinish(m) { return root.WL.takeoutImport.finish(m); },
    /** Thumbnails: which of these (non-library) videos the log says I've watched (lib/watched.js). */
    async watchedIn(m) {
      const ids = (Array.isArray(m.ids) ? m.ids : []).filter((x) => U.isValidId(x)).slice(0, 200);
      if (!ids.length) return {};
      const settings = await store.getSettings();
      await log.flush();
      const byId = await db.eventsForVideos(ids, root.WL.watched.TYPES);
      const out = {};
      for (const id of ids) out[id] = root.WL.watched.fromEvents(byId[id], settings);
      return out;
    },
    // YouTube history sync (bg/ytsync.js)
    ytSync(m) { return root.WL.ytsyncBg.sync(m.trigger === 'ui' || m.trigger === 'youtube' ? m.trigger : 'manual', { adoptAccount: !!m.adoptAccount }); },
    ytSyncStatus() { return root.WL.ytsyncBg.status(); },
    ytSyncUndo() { return root.WL.ytsyncBg.undo(); },
    ytSyncDismiss() { return root.WL.ytsyncBg.dismiss(); },
    historyList(m) {
      const sections = (Array.isArray(m.sections) ? m.sections : []).slice(0, 400).map((s) => ({
        label: typeof (s && s.label) === 'string' ? s.label.slice(0, 40) : '',
        ids: (Array.isArray(s && s.ids) ? s.ids : []).filter((id) => U.isValidId(id)).slice(0, 2000),
      }));
      return root.WL.ytsyncBg.historyList(sections, !!m.more);
    },
    ytItems(m) {
      const source = m.source === 'history_page' ? 'history_page' : 'thumbnail';
      const items = (Array.isArray(m.items) ? m.items : []).filter((x) => x && U.isValidId(x.id)).slice(0, 300)
        .map((x) => ({ id: x.id, pct: typeof x.pct === 'number' ? x.pct : null, dayLabel: source === 'history_page' && typeof x.dayLabel === 'string' ? x.dayLabel.slice(0, 40) : null,
          title: typeof x.title === 'string' ? x.title.slice(0, 300) : null, channel: typeof x.channel === 'string' ? x.channel.slice(0, 200) : null, durationSec: +x.durationSec > 0 ? Math.round(+x.durationSec) : null }));
      return root.WL.ytsyncBg.ingest(items, { source, surface: m.surface || 'other' }).then(async (r) => {
        if (source === 'history_page') await root.WL.ytsyncBg.historyScrolled(items);
        return r;
      });
    },
    /** Merge an exported library JSON into the current one (never replaces; keeps the furthest position). */
    async importData(m) {
      const data = m.data;
      if (!data || !Array.isArray(data.records)) throw new Error('Not a Pocketwatch export (no records)');
      if ((data.schemaVersion || 0) > root.WL.model.SCHEMA_VERSION) throw new Error('Export is from a newer version of Pocketwatch');
      await library.backup('before_import');
      const migrated = root.WL.model.migrate({ records: Object.fromEntries(data.records.filter((r) => r && U.isValidId(r.id)).map((r) => [r.id, r])) }, data.schemaVersion || 0);
      let added = 0, merged = 0;
      for (const r of Object.values(migrated.records)) {
        await store.update(r.id, (cur) => { if (cur) merged++; else added++; return root.WL.model.mergeRecords(cur, r); });
      }
      await store.rebuildIndex();
      await log.record({ type: 'import_done', surface: m.surface, data: { kind: 'json', added, merged, skipped: data.records.length - added - merged } });
      meta.sweep().catch(() => {});
      return { added, merged, skipped: data.records.length - added - merged };
    },
    async recentEvents(m) { await log.flush(); return db.recentEvents(m.limit || 100, m.eventType || null); },
    async flushLog() { await log.flush(); return true; },
    async logStats() {
      await log.flush();
      const [events, thumbs, impressions] = await Promise.all([db.countEvents(), db.countThumbs(), db.typeStats('feed_impressions')]);
      const est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : {};
      const { health } = await browser.storage.local.get('health');
      return { events, thumbs, impressions, usage: est.usage || null, health: health || {} };
    },
    async deleteLogs(m) {
      if (m.beforeTs) return db.deleteEventsBefore(m.beforeTs);
      await db.clearEvents(); return true;
    },
  };

  root.WL.handlers = handlers; // used by tests and other background modules
  browser.runtime.onMessage.addListener((m, sender) => {
    const h = m && typeof m.type === 'string' && Object.hasOwn(handlers, m.type) ? handlers[m.type] : null;
    if (!h) return undefined;
    return Promise.resolve().then(() => h(m, sender)).catch((e) => {
      log.error('msg_' + m.type, e);
      throw e;
    });
  });

  // A temporary add-on load fires onInstalled; a plain background restart (e.g. after suspension) fires neither.
  store.loadIndex().catch(() => {});
  meta.kick();
})(globalThis);
