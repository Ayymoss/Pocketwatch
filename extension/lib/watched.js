/* "Have I watched this before?" from the activity log, for videos that aren't in the library. Pure.
 * A video counts as watched when the log has any of:
 *  - a watch here that reached the completion point (watch_summary: ended, or furthest >= completePct / tail)
 *  - a Takeout-imported watch (Takeout doesn't say how far, so any entry counts)
 *  - a watch on another device read from YouTube history at completePct or more
 *  - the video was marked complete at some point (status_changed → completed), e.g. before it was removed
 */
(function (root, factory) {
  const model = (typeof require === 'function') ? require('./model.js') : root.WL.model;
  const api = factory(model);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.WL = root.WL || {}; root.WL.watched = api; }
})(globalThis, function (model) {
  const TYPES = ['watch_summary', 'historical_watch', 'status_changed'];

  /** One event → null or { ts, source, pct } (pct null when unknown). */
  function fromEvent(e, settings) {
    const d = (e && e.data) || {};
    const pctOf = (pos, dur) => (dur > 0 && pos != null ? Math.min(100, Math.round(100 * pos / dur)) : null);
    if (e.type === 'watch_summary') {
      const dur = d.durationSec || null;
      if (d.reason === 'ended' || model.isCompleteAt(d.furthestSec || 0, dur, null, settings)) {
        return { ts: e.ts, source: 'here', pct: d.reason === 'ended' ? 100 : pctOf(d.furthestSec, dur) };
      }
      return null;
    }
    if (e.type === 'historical_watch') {
      if (d.product === 'music') return null;
      if (d.source === 'youtube_history') {
        const min = settings && settings.completePct != null ? settings.completePct : 90;
        return d.pct != null && d.pct >= min ? { ts: e.ts, source: 'other_device', pct: d.pct } : null;
      }
      if (d.imported) return { ts: e.ts, source: 'takeout', pct: null };
      return null;
    }
    if (e.type === 'status_changed' && d.to === 'completed') return { ts: e.ts, source: 'library', pct: null };
    return null;
  }

  /** A video's events → the latest qualifying watch, or null. */
  function fromEvents(events, settings) {
    let best = null;
    for (const e of events || []) {
      const w = fromEvent(e, settings);
      if (w && (!best || w.ts > best.ts)) best = w;
    }
    return best;
  }

  return { TYPES, fromEvent, fromEvents };
});
