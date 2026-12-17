/* SponsorBlock maths: effective duration, auto-skip detection, "only outro left". Pure.
 * A segment is { category, start, end, actionType }. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.WL = root.WL || {}; root.WL.sponsor = api; }
})(globalThis, function () {
  /** Categories that only mean "nothing more to watch" when they are all that is left. */
  const TAIL_CATEGORIES = ['outro', 'interaction'];

  /** Normalise the API response ([{videoID, segments:[{category, segment:[s,e], actionType}]}]) for one video. */
  function segmentsFromApi(json, videoId) {
    if (!Array.isArray(json)) return [];
    const entry = json.find((e) => e && e.videoID === videoId);
    if (!entry || !Array.isArray(entry.segments)) return [];
    return entry.segments
      .filter((s) => Array.isArray(s.segment) && s.segment.length === 2 && (s.actionType || 'skip') === 'skip')
      .map((s) => ({ category: s.category, start: Number(s.segment[0]), end: Number(s.segment[1]), actionType: s.actionType || 'skip' }))
      .filter((s) => isFinite(s.start) && isFinite(s.end) && s.end > s.start)
      .sort((a, b) => a.start - b.start);
  }

  /** Merge [start,end] intervals. */
  function mergeIntervals(list) {
    const sorted = list.map((x) => [x[0], x[1]]).filter((x) => x[1] > x[0]).sort((a, b) => a[0] - b[0]);
    const out = [];
    for (const iv of sorted) {
      const last = out[out.length - 1];
      if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]);
      else out.push(iv);
    }
    return out;
  }

  /** Seconds covered by the given categories inside [from, to]. */
  function coveredSec(segments, categories, from, to) {
    const ivs = mergeIntervals((segments || [])
      .filter((s) => !categories || categories.includes(s.category))
      .map((s) => [Math.max(from, s.start), Math.min(to, s.end)]));
    return ivs.reduce((acc, iv) => acc + (iv[1] - iv[0]), 0);
  }

  /** Runtime minus the skipped categories. */
  function effectiveDuration(durationSec, segments, categories) {
    if (!durationSec) return durationSec || null;
    if (!segments || !segments.length) return durationSec;
    return Math.max(0, Math.round(durationSec - coveredSec(segments, categories, 0, durationSec)));
  }

  /** Effective seconds remaining from a position. */
  function effectiveRemaining(positionSec, durationSec, segments, categories) {
    if (!durationSec) return null;
    const pos = Math.min(Math.max(0, positionSec || 0), durationSec);
    const raw = durationSec - pos;
    if (!segments || !segments.length) return raw;
    return Math.max(0, Math.round(raw - coveredSec(segments, categories, pos, durationSec)));
  }

  /**
   * Was a seek SponsorBlock's automatic skip? True when it starts within `tol` seconds of a
   * segment's start (at or after it) and lands at that segment's end (within `tol`).
   * Returns the matched segment or null.
   */
  function classifySeek(from, to, segments, tol) {
    tol = tol == null ? 1 : tol;
    if (!segments || !segments.length || !(to > from)) return null;
    for (const s of segments) {
      if (from >= s.start - 0.25 && from <= s.start + tol && Math.abs(to - s.end) <= tol) return s;
    }
    return null;
  }

  /** True when everything after `positionSec` is covered by end-of-video categories (outro, endcards…). */
  function onlyTailRemains(positionSec, durationSec, segments, categories) {
    if (!durationSec || !segments || !segments.length) return false;
    if (positionSec < durationSec * 0.5) return false;
    const left = durationSec - positionSec;
    if (left <= 0) return true;
    const covered = coveredSec(segments, categories || TAIL_CATEGORIES, positionSec, durationSec);
    // must actually end in a tail segment, not just have unlabelled final seconds
    const endsInTail = segments.some((s) => (categories || TAIL_CATEGORIES).includes(s.category) && s.end >= durationSec - 3);
    return endsInTail && left - covered <= 3;
  }

  return { TAIL_CATEGORIES, segmentsFromApi, mergeIntervals, coveredSec, effectiveDuration, effectiveRemaining, classifySeek, onlyTailRemains };
});
