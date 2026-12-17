/* Watch history for the Completed view: YouTube history imported from Takeout (historical_watch) plus my
 * own watch sessions in this browser (watch_summary), one row per video. Pure. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.WL = root.WL || {}; root.WL.history = api; }
})(globalThis, function () {
  const MIN_PLAYED_SEC = 10; // a local session shorter than this isn't "watched"

  /**
   * events: historical_watch and watch_summary events (any order).
   * opts: { excludeIds: Set of ids already shown from the library }. YouTube Music plays are never included.
   * Returns rows newest first: { id, lastTs, firstTs, count, title, channel, channelId, durationSec,
   *   here (watched in this browser), elsewhere (YouTube history), playedSec }.
   */
  function aggregate(events, opts) {
    opts = opts || {};
    const exclude = opts.excludeIds || new Set();
    const by = new Map();
    for (const e of events) {
      if (!e || !e.videoId || exclude.has(e.videoId)) continue;
      const d = e.data || {};
      let here = false;
      if (e.type === 'historical_watch') { if (d.product === 'music') continue; }
      else if (e.type === 'watch_summary') { if ((d.playedSec || 0) < MIN_PLAYED_SEC) continue; here = true; }
      else continue;
      let r = by.get(e.videoId);
      if (!r) {
        r = { id: e.videoId, lastTs: e.ts, firstTs: e.ts, count: 0, title: null, titleTs: 0, channel: null, channelId: null, durationSec: null, here: false, elsewhere: false, playedSec: 0 };
        by.set(e.videoId, r);
      }
      r.count++;
      r.lastTs = Math.max(r.lastTs, e.ts); r.firstTs = Math.min(r.firstTs, e.ts);
      if (d.title && e.ts >= r.titleTs) { r.title = d.title; r.titleTs = e.ts; }
      r.channel = r.channel || d.channel || null; r.channelId = r.channelId || d.channelId || null;
      r.durationSec = r.durationSec || d.durationSec || null;
      if (here) { r.here = true; r.playedSec += d.playedSec || 0; } else r.elsewhere = true;
    }
    const out = [...by.values()];
    for (const r of out) delete r.titleTs;
    return out.sort((a, b) => b.lastTs - a.lastTs);
  }

  function matches(row, q) {
    if (!q) return true;
    const hay = [row.title, row.channel, row.id].filter(Boolean).join(' ').toLowerCase();
    return q.toLowerCase().split(/\s+/).filter(Boolean).every((t) => hay.includes(t));
  }

  return { aggregate, matches, MIN_PLAYED_SEC };
});
