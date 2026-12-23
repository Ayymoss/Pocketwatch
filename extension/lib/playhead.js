/* One watch session's idea of "where am I in this video", and when that is worth saving. Pure (no DOM):
 * the watch page feeds it readings of the player; it decides
 *   - whether the player is really showing this session's video. YouTube reuses one <video> element, so around
 *     a navigation the element, the player and the address can each be about a different video
 *   - whether this session may move the saved position backwards (authority)
 *   - whether there is anything new to save: an idle tab must never overwrite progress made elsewhere
 *
 * A reading: { pageId, playerId, durationSec, positionSec, playing, seeking, ad }.
 *   pageId = the video the page is about; playerId = the video the player says it has (null if it won't say). */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.WL = root.WL || {}; root.WL.playhead = api; }
})(globalThis, function () {
  const NEAR_SEC = 30;       // playing this close to the bookmark counts as resuming from it
  const SETTLE_READINGS = 12; // a different length must hold this long before it's believed

  function create(id) {
    let pos = null;            // last position seen in this video; null until the player is known to show it
    let durationSec = null;
    let expectedSec = null;    // length according to the page data for this id
    let live = false;
    let odd = { sec: null, n: 0 };
    let saved = 0;             // the stored bookmark, as far as this session knows
    let known = false;         // is there a library record at all?
    let authoritative = false;
    let dirty = false;         // moved since the last save
    let latest = null;         // the last report, if I haven't chosen a new spot since

    /** Is the player showing this session's video? */
    function owns(r) {
      if (r.pageId !== id) return false;
      if (r.playerId && r.playerId !== id) return false;
      if (!(r.durationSec > 0)) return false; // nothing loaded, or being torn down (NaN)
      if (live || !isFinite(r.durationSec)) return true; // a live stream: its length keeps growing
      const want = expectedSec || durationSec;
      return !want || Math.abs(r.durationSec - want) < 3;
    }

    /** What the page data says about this video. */
    function describe(meta) {
      if (!meta) return;
      live = !!meta.isLiveNow;
      expectedSec = !live && meta.durationSec > 0 ? meta.durationSec : null;
      // a length that doesn't fit was read off the previous video: so was the position
      if (expectedSec && durationSec && Math.abs(durationSec - expectedSec) >= 3) { durationSec = null; pos = null; dirty = false; }
    }

    /** A regular reading. Returns true when it was about this video. */
    function observe(r) {
      if (r.ad) return false;
      if (!owns(r)) {
        // The length we learnt first may have been the previous video's, and the page data's can be a little off
        // (a stream that just ended): believe the element's once it holds. Against the page data, only when the
        // player itself says it has this video.
        const sec = r.pageId === id && (r.playerId === id || (!r.playerId && !expectedSec)) && isFinite(r.durationSec) && r.durationSec > 0 ? r.durationSec : null;
        odd = { sec, n: sec != null && odd.sec === sec ? odd.n + 1 : 1 };
        if (sec == null || odd.n < SETTLE_READINGS) return false;
        durationSec = null; expectedSec = null; pos = null; dirty = false; // whatever was read before belonged to the other video
      }
      odd = { sec: null, n: 0 };
      if (isFinite(r.durationSec)) durationSec = r.durationSec;
      if (r.seeking) return true;
      pos = r.positionSec;
      if (r.playing) {
        dirty = true;
        if (known && !authoritative && Math.abs(pos - saved) < NEAR_SEC) authoritative = true;
      }
      return true;
    }

    /** The library record this session now belongs to (or null: not in the library). */
    function adopt(rec) {
      known = !!rec;
      saved = (rec && rec.positionSec) || 0;
      // no real bookmark yet: nothing to protect
      authoritative = known && saved < NEAR_SEC;
    }

    /** I picked this spot myself (a seek, or answering the resume prompt). */
    function choose(to) { authoritative = true; latest = null; if (to != null) { pos = to; dirty = true; } }
    /** The player moved by itself (a start time, YouTube's resume, SponsorBlock). */
    function moved(to) { pos = to; }

    /** What to save now, or null when nothing has changed since last time. */
    function report(opts) {
      if (pos == null || (!dirty && !(opts && opts.ended))) return null;
      dirty = false;
      const out = { positionSec: pos, basePositionSec: saved, authoritative, durationSec: live || !durationSec ? null : Math.round(durationSec), live };
      const p = Math.max(0, Math.round(pos));
      if (authoritative || p >= saved) saved = p; // what the bookmark will be once this arrives
      latest = out;
      return out;
    }

    /** The answer to a report. A bookmark other than ours means something newer moved it: stop claiming it. */
    function stored(rec, sent) {
      if (!rec) { adopt(null); return; }
      if (sent !== latest) return; // overtaken: a newer report or choice of mine is already on its way
      const now = rec.positionSec || 0;
      saved = now;
      if (now !== Math.max(0, Math.round(sent.positionSec))) authoritative = false;
    }
    /** The report never arrived: say it again next time. */
    function failed() { dirty = true; }

    return {
      id, owns, describe, observe, adopt, choose, moved, report, stored, failed,
      get positionSec() { return pos; }, get durationSec() { return durationSec || expectedSec; },
      get live() { return live; }, get authoritative() { return authoritative; },
    };
  }

  return { create };
});
