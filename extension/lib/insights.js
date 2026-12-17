/* Insights: small aggregations over the behaviour log, reusable by later features. Pure.
 * Imported Takeout history (historical_watch) has no duration, so it counts as plays, never as watch time. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.WL = root.WL || {}; root.WL.insights = api; }
})(globalThis, function () {
  const DAY = 86400000;

  /** Monday 00:00 local time of the week containing ts. */
  function weekStart(ts) {
    const d = new Date(ts); d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d.getTime();
  }
  function dayStart(ts) { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); }

  /** Fill every bucket between first and last (and up to `until`) so gaps show as zero. */
  function series(map, step, from, until) {
    const keys = Object.keys(map).map(Number);
    if (!keys.length) return [];
    const start = from != null ? from : Math.min(...keys);
    const end = until != null ? until : Math.max(...keys);
    const out = [];
    for (let t = start; t <= end; t = step === 'week' ? weekStart(t + 8 * DAY) : dayStart(t + 26 * 3600000)) out.push({ t, v: map[t] || 0 });
    return out;
  }

  /** Seconds actually played per week, from watch_summary events (this browser only). */
  function watchTimePerWeek(summaries, opts) {
    opts = opts || {};
    const m = {};
    for (const e of summaries) { if (!e.data || !(e.data.playedSec > 0)) continue; const w = weekStart(e.ts); m[w] = (m[w] || 0) + e.data.playedSec; }
    const from = opts.weeks && opts.now ? weekStart(opts.now - (opts.weeks - 1) * 7 * DAY) : null;
    return series(m, 'week', from, opts.now ? weekStart(opts.now) : null).filter((x) => from == null || x.t >= from);
  }

  /** Plays per week from imported YouTube history (any device). */
  function playsPerWeek(historical, opts) {
    opts = opts || {};
    const m = {};
    for (const e of historical) { if (e.data && e.data.product === 'music') continue; const w = weekStart(e.ts); m[w] = (m[w] || 0) + 1; }
    const from = opts.weeks && opts.now ? weekStart(opts.now - (opts.weeks - 1) * 7 * DAY) : null;
    return series(m, 'week', from, opts.now ? weekStart(opts.now) : null).filter((x) => from == null || x.t >= from);
  }

  const ARRIVAL = {
    library: 'Library', home: 'Home feed', watch_sidebar: 'Recommendations', end_screen: 'Recommendations', autoplay: 'Autoplay',
    search: 'Search', subscriptions: 'Subscriptions', channel: 'Channel / playlist', playlist: 'Channel / playlist',
    external: 'Other sites', direct: 'Direct / typed', youtube_other: 'Other YouTube',
  };
  /** How I arrived at what I watched: watch_start sources, optionally only sessions I actually watched. */
  function arrivals(starts, opts) {
    opts = opts || {};
    const n = {};
    for (const e of starts) {
      const src = (e.data && e.data.source) || 'youtube_other';
      const k = ARRIVAL[src] || 'Other YouTube';
      n[k] = (n[k] || 0) + 1;
    }
    const total = Object.values(n).reduce((a, b) => a + b, 0);
    return Object.keys(n).map((k) => ({ label: k, n: n[k], share: total ? n[k] / total : 0 })).sort((a, b) => b.n - a.n).slice(0, opts.limit || 12);
  }

  function median(xs) {
    const s = xs.filter((x) => x != null && isFinite(x)).sort((a, b) => a - b);
    if (!s.length) return null;
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  /** Median days from adding a video to finishing it (finished here, not imported as watched elsewhere). */
  function addToFinish(records) {
    const d = records.filter((r) => r.completedAt && r.addedAt && !r.completedElsewhere && r.completedAt >= r.addedAt).map((r) => (r.completedAt - r.addedAt) / DAY);
    return { medianDays: median(d), n: d.length };
  }

  /** YouTube video tabs open over time: the daily maximum from tabs_snapshot events. */
  function tabsOverTime(snaps, opts) {
    opts = opts || {};
    const m = {};
    for (const e of snaps) { const d = dayStart(e.ts); const v = (e.data && e.data.videoTabs) || 0; m[d] = Math.max(m[d] || 0, v); }
    const from = opts.days && opts.now ? dayStart(opts.now - (opts.days - 1) * DAY) : null;
    return series(m, 'day', from, opts.now ? dayStart(opts.now) : null).filter((x) => from == null || x.t >= from);
  }

  /** Top channels by time actually played (watch_summary), falling back to the library record's channel. */
  function topChannels(summaries, records, opts) {
    opts = opts || {};
    const byId = new Map((records || []).map((r) => [r.id, r]));
    const t = {}, cnt = {};
    for (const e of summaries) {
      const sec = (e.data && e.data.playedSec) || 0;
      if (sec <= 0) continue;
      const ch = (e.data && e.data.channel) || (byId.get(e.videoId) || {}).channel;
      if (!ch) continue;
      t[ch] = (t[ch] || 0) + sec; cnt[ch] = (cnt[ch] || 0) + 1;
    }
    return Object.keys(t).map((c) => ({ label: c, sec: t[c], sessions: cnt[c] })).sort((a, b) => b.sec - a.sec).slice(0, opts.limit || 10);
  }

  /** Top channels in imported history by play count. */
  function topHistoryChannels(historical, opts) {
    opts = opts || {};
    const n = {};
    for (const e of historical) { if (e.data && e.data.product === 'music') continue; const c = e.data && e.data.channel; if (c) n[c] = (n[c] || 0) + 1; }
    return Object.keys(n).map((c) => ({ label: c, n: n[c] })).sort((a, b) => b.n - a.n).slice(0, opts.limit || 10);
  }

  return { weekStart, dayStart, watchTimePerWeek, playsPerWeek, arrivals, addToFinish, tabsOverTime, topChannels, topHistoryChannels, median, ARRIVAL };
});
