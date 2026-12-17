/* Picking something to watch: time-fit suggestions and "Surprise me". Pure (rng injectable). */
(function (root, factory) {
  const api = factory(root.WL || (typeof require === 'function' ? { model: require('./model.js'), sponsor: require('./sponsor.js') } : {}));
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.WL = root.WL || {}; root.WL.pick = api; }
})(globalThis, function (WL) {
  const model = WL.model;
  const BUDGETS = [15, 30, 60, 120]; // minutes; 120 means "2 hr+"

  const active = (r) => (r.status === 'queued' || r.status === 'in_progress') && !(r.availability && r.availability.state === 'unavailable');

  /** Effective seconds left, optionally at a playback speed. null when the length is unknown. */
  function left(r, settings, speed) {
    const s = model.remaining(r, settings && settings.sbCategories);
    return s == null ? null : s / (speed || 1);
  }

  /** Small quality nudge from Return YouTube Dislike (0..1, 0.5 when unknown). */
  function quality(r) {
    const y = r.ryd;
    if (!y || !(y.likes + y.dislikes)) return 0.5;
    return (y.likes + 1) / (y.likes + y.dislikes + 2);
  }

  /**
   * Videos whose remaining time fits `minutes`. In-progress first (finishing beats starting), then the ones
   * that use the time best. For 120 ("2 hr+") anything goes, longest first.
   * opts: { speed, limit, filter(r), nextInSeries(r) -> bool (false hides later parts of a series) }
   * Returns [{ rec, leftSec, reason, chapter? }].
   */
  function timeFit(records, minutes, settings, opts) {
    opts = opts || {};
    const budget = minutes * 60, open = minutes >= 120;
    const out = [];
    for (const r of records) {
      if (!active(r) || (opts.filter && !opts.filter(r))) continue;
      if (opts.nextInSeries && !opts.nextInSeries(r)) continue;
      const l = left(r, settings, opts.speed);
      if (l == null || l < 60) continue;
      if (!open && l > budget * 1.05) {
        // a long video can still fit as one chapter
        const ch = opts.chapters !== false ? chapterFit(r, budget, settings, opts.speed) : null;
        if (ch) out.push({ rec: r, leftSec: ch.lenSec, reason: 'chapter', chapter: ch, score: 0.6 + 0.4 * (ch.lenSec / budget) });
        continue;
      }
      const fill = open ? Math.min(1, l / (4 * 3600)) : l / budget;
      const score = (r.status === 'in_progress' ? 1 : 0) + fill * 0.8 + quality(r) * 0.2;
      out.push({ rec: r, leftSec: l, reason: r.status === 'in_progress' ? 'continue' : 'fits', score });
    }
    out.sort((a, b) => b.score - a.score || a.rec.addedAt - b.rec.addedAt);
    return out.slice(0, opts.limit || 8).map(({ score, ...x }) => x);
  }

  /** The first unwatched chapter of a long video that fits the budget (at least a third of it), else null. */
  function chapterFit(r, budget, settings, speed) {
    const ch = r.chapters;
    if (!ch || ch.length < 2 || !r.durationSec) return null;
    const ranges = (r.watchedRanges || []).map((x) => ({ start: x[0], end: x[1] }));
    for (let i = 0; i < ch.length; i++) {
      const start = ch[i].startSec, end = (ch[i + 1] && ch[i + 1].startSec) || r.durationSec;
      if (end <= (r.positionSec || 0)) continue; // already past it
      const len = (end - start) / (speed || 1);
      const seen = WL.sponsor ? WL.sponsor.coveredSec(ranges, null, start, end) : 0;
      if (seen / (end - start) > 0.9) continue;
      if (len <= budget * 1.05 && len >= Math.min(budget / 3, 600)) return { index: i, title: ch[i].title, startSec: start, endSec: end, lenSec: len, of: ch.length };
    }
    return null;
  }

  /**
   * One random active video from `pool` (already filtered by the caller), avoiding `recentIds`
   * (the last picks) unless nothing else is left. rng() in [0,1).
   */
  function surprise(pool, recentIds, rng, opts) {
    opts = opts || {};
    rng = rng || Math.random;
    let c = pool.filter((r) => active(r) && (!opts.nextInSeries || opts.nextInSeries(r)));
    if (!c.length) return null;
    const recent = new Set(recentIds || []);
    const fresh = c.filter((r) => !recent.has(r.id));
    if (fresh.length) c = fresh;
    // gentle weighting: slightly favour better-liked videos; everything stays possible
    const w = c.map((r) => 0.8 + 0.4 * quality(r));
    let x = rng() * w.reduce((a, b) => a + b, 0);
    for (let i = 0; i < c.length; i++) { x -= w[i]; if (x < 0) return c[i]; }
    return c[c.length - 1];
  }

  /** Remember a pick: newest first, at most n. */
  function pushRecent(list, id, n) { return [id].concat((list || []).filter((x) => x !== id)).slice(0, n || 20); }

  /** Median speed from recent speed_change events' `to` values weighted by nothing fancy; 1 if none. */
  function usualSpeed(speeds) {
    const s = (speeds || []).filter((x) => x > 0).sort((a, b) => a - b);
    if (!s.length) return 1;
    return s[Math.floor(s.length / 2)];
  }

  return { BUDGETS, timeFit, chapterFit, surprise, pushRecent, usualSpeed, left, active, quality };
});
