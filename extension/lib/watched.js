/* "Have I watched this before?" from the activity log, for videos that aren't in the library. Pure.
 * Same rule as the Completed view's watch history (lib/history.js), so a video listed there gets the tick:
 *  - any watch here of at least history.MIN_PLAYED_SEC (watch_summary)
 *  - any YouTube history entry (historical_watch: Google Takeout, or read from youtube.com/feed/history)
 *  - the video was marked complete at some point (status_changed → completed), e.g. before it was removed
 * YouTube Music plays never count. pct is how far, when known; partial = started but not finished
 * (history.verdict), which is not a tick.
 */
(function (root, factory) {
  const history = (typeof require === 'function') ? require('./history.js') : root.WL.history;
  const sources = (typeof require === 'function') ? require('./sources.js') : root.WL.sources;
  const api = factory(history, sources);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.WL = root.WL || {}; root.WL.watched = api; }
})(globalThis, function (history, sources) {
  const { WATCHED, WATCHED_FROM_HISTORY } = sources;
  const TYPES = ['watch_summary', 'historical_watch', 'status_changed'];

  /** One event → null or { ts, source, pct } (pct null when unknown). */
  function fromEvent(e) {
    const d = (e && e.data) || {};
    if (e.type === 'watch_summary') {
      if ((d.playedSec || 0) < history.MIN_PLAYED_SEC) return null;
      return { ts: e.ts, source: WATCHED.HERE, pct: history.pctOf(e) };
    }
    if (e.type === 'historical_watch') {
      if (d.product === 'music') return null;
      return { ts: e.ts, source: WATCHED_FROM_HISTORY[d.source] || null, pct: history.pctOf(e) };
    }
    if (e.type === 'status_changed' && d.to === 'completed') return { ts: e.ts, source: WATCHED.LIBRARY, pct: null };
    return null;
  }

  /** A video's events → { ts, source } of the latest watch with { partial, pct } over all of them, or null. */
  function fromEvents(events, settings) {
    let best = null;
    const counted = [];
    for (const e of events || []) {
      const w = fromEvent(e);
      if (w) counted.push(e);
      if (w && (!best || w.ts > best.ts)) best = w;
    }
    return best && Object.assign({}, best, history.verdict(counted, settings));
  }

  return { TYPES, fromEvent, fromEvents };
});
