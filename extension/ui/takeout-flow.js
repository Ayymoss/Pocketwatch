/* Google Takeout import flow: parse files in the page, plan, then hand compact results to the background.
 * `send` is injected so the same flow runs in the library page and in tests. */
(function (root) {
  const T = root.WL.takeout;
  const CHUNK = 5000;

  /** files: [{ name, text }] → analysis for the review screen. */
  async function analyse(files, send) {
    const t0 = Date.now();
    const counts = { watch_html: 0, watch_json: 0, playlist: 0, search: 0, subscriptions: 0, playlist_index: 0, unknown: 0 };
    let watches = []; const playlists = []; let zoneUnknown = 0; const skipped = { posts: 0, ads: 0, other: 0, badDate: 0 }; const errors = [];
    let source = null;
    for (const f of files) {
      const kind = T.detect(f.name, f.text.slice(0, 4000));
      counts[kind] = (counts[kind] || 0) + 1;
      try {
        let r = null;
        if (kind === 'watch_html') { r = T.parseWatchHistoryHtml(f.text); source = source || root.WL.sources.HISTORY.TAKEOUT_HTML; }
        else if (kind === 'watch_json') { r = T.parseWatchHistoryJson(JSON.parse(f.text)); source = source || root.WL.sources.HISTORY.TAKEOUT_JSON; }
        else if (kind === 'playlist') { const p = T.parsePlaylistCsv(f.text, f.name); if (p && p.items.length) playlists.push(p); }
        if (r) {
          watches = watches.concat(r.watches); zoneUnknown += r.zoneUnknown;
          for (const k in skipped) skipped[k] += r.skipped[k] || 0;
        }
      } catch (e) { errors.push(f.name + ': ' + (e && e.message || e)); }
    }
    watches = T.dedupe(watches); // newest first
    const musicSkipped = watches.filter((w) => w.product === 'music').length;
    watches = watches.filter((w) => w.product !== 'music'); // YouTube Music plays are not imported
    const state = await send({ type: 'takeoutState' });
    const records = await send({ type: 'list' });
    const inHistory = new Set(watches.map((w) => w.id));
    const ids = records.filter((r) => inHistory.has(r.id)).map((r) => r.id);
    const local = ids.length ? await send({ type: 'takeoutLocalStarts', ids }) : {};
    const plan = T.planHistory(records, watches, local);
    const facts = T.historyFacts(records, watches);
    const fresh = T.notLogged(watches, await send({ type: 'takeoutLoggedKeys' }));
    return {
      counts, errors, source, zoneUnknown, skipped, playlists, plan, facts, state,
      watches: watches.length, musicSkipped, uniqueVideos: new Set(watches.map((w) => w.id)).size,
      fresh,
      range: watches.length ? [watches[watches.length - 1].ts, watches[0].ts] : null,
      libraryMatches: ids.length,
      parseMs: Date.now() - t0,
    };
  }

  /** choices = { complete: [ids], playlists: bool } */
  async function run(a, choices, send, onProgress) {
    const t0 = Date.now();
    const progress = onProgress || (() => {});
    progress('Backing up and updating the library…');
    const applied = await send({
      type: 'takeoutApply', complete: choices.complete || [], facts: a.facts,
      playlists: choices.playlists === false ? [] : a.playlists,
    });
    const asc = a.fresh.slice().sort((x, y) => x.ts - y.ts);
    let backfilled = 0; let notLogged = false;
    for (let i = 0; i < asc.length; i += CHUNK) {
      progress(`Adding history to the log… ${Math.min(i + CHUNK, asc.length).toLocaleString()} / ${asc.length.toLocaleString()}`);
      const r = await send({ type: 'takeoutBackfill', watches: asc.slice(i, i + CHUNK), source: a.source });
      if (r.logging === false) { notLogged = true; break; }
      backfilled += r.written || 0;
    }
    const summary = {
      files: a.counts, watches: a.watches, musicSkipped: a.musicSkipped, newWatches: asc.length, backfilled, loggingOff: notLogged,
      planned: a.plan.length, completed: applied.completed,
      playlistAdded: applied.playlistAdded, playlistExisting: applied.playlistExisting, ms: Date.now() - t0,
    };
    await send({ type: 'takeoutFinish', summary });
    progress('');
    return Object.assign({}, applied, { backfilled, loggingOff: notLogged, summary });
  }

  root.TakeoutFlow = { analyse, run };
})(globalThis);
