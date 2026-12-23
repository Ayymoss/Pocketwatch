/* Watch history for the Completed view: YouTube history imported from Takeout (historical_watch) plus my
 * own watch sessions in this browser (watch_summary), one row per video. Pure. */
(function (root, factory) {
  const model = (typeof require === 'function') ? require('./model.js') : root.WL.model;
  const api = factory(model);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.WL = root.WL || {}; root.WL.history = api; }
})(globalThis, function (model) {
  const MIN_PLAYED_SEC = 10; // a local session shorter than this isn't "watched"

  /** How far one event says I got: 0-100, or null when it doesn't say (Takeout never does). */
  function pctOf(e) {
    const d = e.data || {};
    if (e.type === 'status_changed') return d.to === 'completed' ? 100 : null;
    if (e.type === 'watch_summary') {
      if (d.reason === 'ended') return 100;
      return d.durationSec > 0 && d.furthestSec != null ? Math.min(100, Math.round(100 * d.furthestSec / d.durationSec)) : null;
    }
    return d.pct != null ? d.pct : null;
  }

  /** Did this event reach the end, by the library's own rule (model.isFinished)? */
  function finishedBy(e, settings) {
    const d = e.data || {};
    if (e.type === 'status_changed') return d.to === 'completed';
    if (e.type === 'watch_summary') return d.reason === 'ended' || model.isFinished({ positionSec: d.furthestSec, durationSec: d.durationSec }, settings);
    return model.isFinished({ pct: d.pct, durationSec: d.durationSec }, settings);
  }

  /**
   * One video's qualifying events → { partial, pct }. The one rule for "finished or only started", used by
   * the Completed view and the thumbnail badge. Finishing once is enough. An event that doesn't say how far
   * counts as finished, unless another event of the same day does say (it's the same watch).
   */
  function verdict(events, settings) {
    const dayOf = (ts) => new Date(ts).setHours(0, 0, 0, 0);
    let pct = null;
    const known = new Set(), unknown = [];
    for (const e of events) {
      const p = pctOf(e);
      if (p == null) unknown.push(dayOf(e.ts));
      else { known.add(dayOf(e.ts)); pct = Math.max(pct || 0, p); }
    }
    const partial = pct != null && !events.some((e) => finishedBy(e, settings)) && unknown.every((d) => known.has(d));
    return { partial, pct };
  }

  /**
   * events: historical_watch and watch_summary events (any order).
   *   status_changed → completed events make no row, but mark a row's video as finished.
   * opts: { excludeIds: Set of ids already shown from the library, settings }. YouTube Music plays are never included.
   * Returns rows newest first: { id, lastTs, firstTs, count, title, channel, channelId, durationSec,
   *   here (watched in this browser), elsewhere (YouTube history), playedSec, partial, pct }.
   */
  function aggregate(events, opts) {
    opts = opts || {};
    const exclude = opts.excludeIds || new Set();
    const by = new Map();
    const finished = new Map(); // id -> status_changed → completed events
    for (const e of events) {
      if (!e || !e.videoId || exclude.has(e.videoId)) continue;
      const d = e.data || {};
      let here = false;
      if (e.type === 'status_changed' && d.to === 'completed') { if (!finished.has(e.videoId)) finished.set(e.videoId, []); finished.get(e.videoId).push(e); continue; }
      if (e.type === 'historical_watch') { if (d.product === 'music') continue; }
      else if (e.type === 'watch_summary') { if ((d.playedSec || 0) < MIN_PLAYED_SEC) continue; here = true; }
      else continue;
      let r = by.get(e.videoId);
      if (!r) {
        r = { id: e.videoId, lastTs: e.ts, firstTs: e.ts, count: 0, title: null, titleTs: 0, channel: null, channelId: null, durationSec: null, here: false, elsewhere: false, playedSec: 0, events: [] };
        by.set(e.videoId, r);
      }
      r.count++; r.events.push(e);
      r.lastTs = Math.max(r.lastTs, e.ts); r.firstTs = Math.min(r.firstTs, e.ts);
      if (d.title && e.ts >= r.titleTs) { r.title = d.title; r.titleTs = e.ts; }
      r.channel = r.channel || d.channel || null; r.channelId = r.channelId || d.channelId || null;
      r.durationSec = r.durationSec || d.durationSec || null;
      if (here) { r.here = true; r.playedSec += d.playedSec || 0; } else r.elsewhere = true;
    }
    const out = [...by.values()];
    for (const r of out) {
      Object.assign(r, verdict(r.events.concat(finished.get(r.id) || []), opts.settings));
      delete r.titleTs; delete r.events;
    }
    return out.sort((a, b) => b.lastTs - a.lastTs);
  }

  function matches(row, q) {
    if (!q) return true;
    const hay = [row.title, row.channel, row.id].filter(Boolean).join(' ').toLowerCase();
    return q.toLowerCase().split(/\s+/).filter(Boolean).every((t) => hay.includes(t));
  }

  return { aggregate, matches, verdict, pctOf, MIN_PLAYED_SEC };
});
