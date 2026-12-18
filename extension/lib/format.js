/* Formatting helpers and page-surface classification. Pure. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.WL = root.WL || {}; root.WL.format = api; }
})(globalThis, function () {
  /** 4530 -> "1:15:30", 65 -> "1:05" */
  function clock(sec) {
    if (sec == null || !isFinite(sec)) return '–';
    sec = Math.max(0, Math.floor(sec));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }

  /** 4530 -> "1 h 15 min", 1500 -> "25 min", 40 -> "1 min" */
  function human(sec) {
    if (sec == null || !isFinite(sec)) return '–';
    const mins = Math.max(1, Math.round(sec / 60));
    if (mins < 60) return `${mins} min`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m ? `${h} h ${m} min` : `${h} h`;
  }

  /** Parse a duration overlay like "1:02:03", "12:05" or "LIVE". Returns seconds or null. */
  function parseDurationText(text) {
    if (!text) return null;
    const m = String(text).trim().match(/(\d+(?::\d{1,2}){1,2})/);
    if (!m) return null;
    return m[1].split(':').reduce((acc, p) => acc * 60 + Number(p), 0);
  }

  function dateShort(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const now = new Date();
    const opts = { day: 'numeric', month: 'short' };
    if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric';
    return d.toLocaleDateString(undefined, opts);
  }

  /**
   * Which YouTube surface a URL is. One of: home, search, watch, channel, playlist,
   * subscriptions, shorts, other_site, or 'other' (another YouTube page).
   */
  function surfaceFromUrl(input) {
    let u;
    try { u = new URL(input); } catch (e) { return 'other_site'; }
    const host = u.hostname.toLowerCase();
    if (!/(^|\.)youtube\.com$/.test(host)) return 'other_site';
    const p = u.pathname;
    if (p === '/' || p === '') return 'home';
    if (p.startsWith('/results')) return 'search';
    if (p.startsWith('/watch') || p.startsWith('/live/')) return 'watch';
    if (p.startsWith('/shorts')) return 'shorts';
    if (p.startsWith('/playlist')) return 'playlist';
    if (p.startsWith('/feed/subscriptions')) return 'subscriptions';
    if (p.startsWith('/feed/history')) return 'history';
    if (/^\/(@|channel\/|c\/|user\/)/.test(p)) return 'channel';
    return 'other';
  }

  return { clock, human, parseDurationText, dateShort, surfaceFromUrl };
});
