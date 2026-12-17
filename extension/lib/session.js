/* Watch-session tracker: turns periodic player samples into played time, visible time,
 * watched ranges and seek counts. Pure (no DOM): the content script feeds it samples. */
(function (root, factory) {
  const sponsor = (typeof require === 'function') ? require('./sponsor.js') : root.WL.sponsor;
  const api = factory(sponsor);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.WL = root.WL || {}; root.WL.session = api; }
})(globalThis, function (sponsor) {
  /**
   * createTracker({ startPos }) ->
   *   sample(nowMs, pos, { playing, visible, ad, rate })  call every timeupdate / tick
   *   seek(fromPos, toPos, auto)                          call on a completed seek
   *   reposition(pos)                                     jump that isn't a seek (start time applied)
   *   take()   -> { playedSec, ranges } since the last take (for incremental progress saves)
   *   summary() -> totals for the watch_summary event
   */
  function createTracker(opts) {
    opts = opts || {};
    let last = null; // { now, pos, playing, visible, ad }
    const s = {
      playedSec: 0, visibleSec: 0, backgroundSec: 0, adSec: 0,
      furthestSec: opts.startPos || 0, startPos: opts.startPos || 0,
      seeks: 0, seekForwardSec: 0, seekBackSec: 0, autoSkips: 0, autoSkippedSec: 0,
      ranges: [],
    };
    let pendingPlayed = 0;
    let pendingRanges = [];

    function sample(now, pos, st) {
      st = st || {};
      if (last && last.playing) {
        const dt = (now - last.now) / 1000;
        if (dt > 0 && dt < 30) {
          if (st.ad || last.ad) {
            s.adSec += dt;
          } else {
            const dPos = pos - last.pos;
            const rate = st.rate || 1;
            // natural playback: media advanced roughly in step with wall time
            if (dPos > 0 && dPos <= dt * Math.max(rate, 1) * 1.5 + 1) {
              s.playedSec += dt;
              pendingPlayed += dt;
              if (last.visible) s.visibleSec += dt; else s.backgroundSec += dt;
              s.ranges = sponsor.mergeIntervals([...s.ranges, [last.pos, pos]]);
              pendingRanges.push([last.pos, pos]);
              if (pos > s.furthestSec) s.furthestSec = pos;
            }
          }
        }
      }
      last = { now, pos, playing: !!st.playing, visible: st.visible !== false, ad: !!st.ad };
    }

    function seek(from, to, auto) {
      if (auto) { s.autoSkips++; s.autoSkippedSec += Math.max(0, to - from); }
      else {
        s.seeks++;
        if (to > from) s.seekForwardSec += to - from; else s.seekBackSec += from - to;
      }
      if (last) last.pos = to; // the jump itself is never counted as watched
    }

    /** Move to a position without counting a seek (e.g. YouTube applying a start time). */
    function reposition(pos) { if (last) last.pos = pos; if (s.playedSec < 1) s.startPos = pos; }

    function take() {
      const out = { playedSec: pendingPlayed, ranges: sponsor.mergeIntervals(pendingRanges) };
      pendingPlayed = 0; pendingRanges = [];
      return out;
    }

    function summary() {
      const r = (x) => Math.round(x * 10) / 10;
      return {
        playedSec: r(s.playedSec), visibleSec: r(s.visibleSec), backgroundSec: r(s.backgroundSec), adSec: r(s.adSec),
        furthestSec: Math.round(s.furthestSec), startPos: Math.round(s.startPos),
        seeks: s.seeks, seekForwardSec: Math.round(s.seekForwardSec), seekBackSec: Math.round(s.seekBackSec),
        autoSkips: s.autoSkips, autoSkippedSec: Math.round(s.autoSkippedSec),
        segments: s.ranges.length, ranges: s.ranges.map((iv) => [Math.round(iv[0]), Math.round(iv[1])]),
      };
    }

    return { sample, seek, reposition, take, summary };
  }

  return { createTracker };
});
