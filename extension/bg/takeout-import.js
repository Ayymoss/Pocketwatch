/* Google Takeout import, background side (spec 11.2). The library page parses the files (lib/takeout.js)
 * and sends compact results here:
 *   localStarts(ids)  → my own watch sessions per video, so the plan can tell "here" from "elsewhere"
 *   apply({complete, facts, playlists}) → backup, mark watched-elsewhere, store facts, add playlist videos
 *   loggedKeys()      → which history entries are already in the log ("videoId@second")
 *   backfill(chunk)   → historical_watch events, skipping any already logged (idempotent: re-imports,
 *                       importing after deleting logs all just work). YouTube Music plays are never sent
 *   finish(summary)   → one takeout_import event
 * Matching always uses the whole file. */
(function (root) {
  const { store, log, library, db, model, settings: S, events: EV } = root.WL;

  async function state() {
    const { takeoutState } = await browser.storage.local.get('takeoutState');
    return takeoutState || { imports: 0, lastImportAt: null };
  }

  async function loggedKeys() { return db.historicalKeys(); }

  async function localStarts(ids) {
    const out = {};
    for (const id of ids || []) {
      const t = await db.videoEventTimes(id, 'watch_start');
      if (t.length) out[id] = t;
    }
    return out;
  }

  async function apply(m) {
    await library.backup('before_takeout');
    const cfg = await store.getSettings();
    let completed = 0, factsStored = 0, playlistAdded = 0, playlistExisting = 0;
    for (const id of m.complete || []) {
      let from = null;
      const rec = await store.update(id, (cur) => {
        if (!cur || cur.status === 'completed') return null;
        from = cur.status;
        const r = model.manual(cur, 'complete', cfg);
        r.completedElsewhere = true;
        return r;
      });
      if (rec && from) {
        completed++;
        await log.record({ type: 'status_changed', videoId: id, surface: 'library_page', data: { from, to: 'completed', reason: 'takeout_watched_elsewhere', source: 'takeout_import' } });
      }
    }
    for (const [id, f] of Object.entries(m.facts || {})) {
      const rec = await store.update(id, (cur) => {
        if (!cur) return null;
        const old = cur.watchedElsewhere || {};
        return Object.assign({}, cur, { watchedElsewhere: {
          count: Math.max(old.count || 0, f.count || 0),
          firstTs: Math.min(old.firstTs || Infinity, f.firstTs || Infinity),
          lastTs: Math.max(old.lastTs || 0, f.lastTs || 0),
          importedAt: Date.now(),
        } });
      });
      if (rec) factsStored++;
    }
    for (const pl of m.playlists || []) {
      for (const it of pl.items || []) {
        const { created } = await library.add({
          id: it.id, source: 'takeout_playlist', surface: 'library_page',
          context: { playlist: pl.name, playlistAddedTs: it.addedTs || null },
        });
        if (created) playlistAdded++; else playlistExisting++;
        await store.update(it.id, (cur) => {
          if (!cur) return null;
          const tags = model.normaliseTags([...(cur.tags || []), pl.name]);
          return tags.length === (cur.tags || []).length ? null : Object.assign({}, cur, { tags });
        });
      }
    }
    await store.rebuildIndex();
    return { completed, factsStored, playlistAdded, playlistExisting };
  }

  /** chunk: watches to log. Entries already in the log are skipped, so this can run any number of times. */
  async function backfill(m) {
    const cfg = await store.getSettings();
    const info = EV.info('historical_watch');
    const groupKey = S.GROUP_SETTING[info.group];
    const chunk = (m.watches || []).filter((w) => w.product !== 'music'); // YouTube Music is never imported
    const logging = !cfg.logPaused && (!groupKey || cfg[groupKey] !== false);
    if (!chunk.length || !logging) return { written: 0, logging };
    const have = new Set(await db.historicalKeys());
    // a watch YouTube history sync already logged (same video, same day) isn't logged twice
    const synced = new Set((await db.eventsByType('historical_watch')).filter((e) => e.data && e.data.source === root.WL.sources.HISTORY.YOUTUBE_HISTORY)
      .map((e) => e.videoId + '@' + root.WL.ytsync.midnight(e.ts)));
    const toWrite = chunk.filter((w) => !have.has(root.WL.takeout.watchKey(w)) && !synced.has(w.id + '@' + root.WL.ytsync.midnight(w.ts)));
    if (toWrite.length) {
      await db.addEvents(toWrite.map((w) => ({
        ts: w.ts, type: 'historical_watch', schemaVersion: info.v, group: info.group,
        sessionId: null, tabId: null, surface: 'takeout', videoId: w.id,
        data: { imported: true, source: m.source || root.WL.sources.HISTORY.TAKEOUT, product: w.product, title: w.title || null, channel: w.channel || null, channelId: w.channelId || null },
      })));
    }
    return { written: toWrite.length, skipped: chunk.length - toWrite.length, logging };
  }

  async function finish(m) {
    const prev = await state();
    await browser.storage.local.set({ takeoutState: Object.assign({}, prev, { imports: (prev.imports || 0) + 1, lastImportAt: Date.now() }) });
    await log.record({ type: 'takeout_import', surface: 'library_page', data: m.summary || {} });
    await log.feature('takeout_import', 'used', 'library_page');
    return true;
  }

  root.WL.takeoutImport = { state, loggedKeys, localStarts, apply, backfill, finish };
})(globalThis);
