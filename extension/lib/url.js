/* URL parsing and normalisation for every YouTube video URL form.
 * Pure module: loads as a classic script (sets WL.url) and under Node (module.exports). */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.WL = root.WL || {}; root.WL.url = api; }
})(globalThis, function () {
  const ID_RE = /^[A-Za-z0-9_-]{11}$/;
  const YT_HOSTS = new Set([
    'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com',
    'youtube-nocookie.com', 'www.youtube-nocookie.com',
  ]);
  const SHORT_HOSTS = new Set(['youtu.be', 'www.youtu.be']);
  const PATH_FORMS = ['shorts', 'live', 'embed', 'v', 'e'];

  function isValidId(id) { return typeof id === 'string' && ID_RE.test(id); }

  /** Parse a YouTube time parameter: "90", "90s", "1h2m3s", "2m", "1:02:03". Returns seconds or 0. */
  function parseTime(value) {
    if (value == null) return 0;
    const s = String(value).trim().toLowerCase();
    if (!s) return 0;
    if (/^\d+(\.\d+)?$/.test(s)) return Math.floor(Number(s));
    if (/^\d+(:\d{1,2}){1,2}$/.test(s)) {
      return s.split(':').reduce((acc, part) => acc * 60 + Number(part), 0);
    }
    const m = s.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
    if (!m || (!m[1] && !m[2] && !m[3])) return 0;
    return (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
  }

  function toUrl(input, base) {
    if (input == null) return null;
    let s = String(input).trim();
    if (!s) return null;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) {
      if (s.startsWith('//')) s = 'https:' + s;
      else if (s.startsWith('/') && base) { try { return new URL(s, base); } catch (e) { return null; } }
      else s = 'https://' + s;
    }
    try { return new URL(s); } catch (e) { return null; }
  }

  /**
   * Parse any YouTube video URL. Returns { id, startSec, kind } or null.
   * kind: 'watch' | 'short' | 'live' | 'embed' | 'youtu.be'
   */
  /** True for music.youtube.com pages (Pocketwatch leaves YouTube Music alone). */
  function isMusicUrl(input) {
    const u = toUrl(input);
    return !!u && u.hostname.toLowerCase() === 'music.youtube.com';
  }

  function parseVideoUrl(input, base) {
    const u = toUrl(input, base);
    if (!u || !/^https?:$/.test(u.protocol)) return null;
    const host = u.hostname.toLowerCase();
    let id = null;
    let kind = null;
    if (SHORT_HOSTS.has(host)) {
      id = u.pathname.split('/')[1] || null;
      kind = 'youtu.be';
    } else if (YT_HOSTS.has(host)) {
      const parts = u.pathname.split('/').filter(Boolean);
      if (parts[0] === 'watch' || u.pathname === '/watch') {
        id = u.searchParams.get('v');
        kind = 'watch';
      } else if (PATH_FORMS.includes(parts[0]) && parts[1]) {
        id = parts[1];
        kind = parts[0] === 'shorts' ? 'short' : parts[0] === 'live' ? 'live' : 'embed';
      } else if (parts[0] === 'attribution_link') {
        const inner = u.searchParams.get('u');
        return inner ? parseVideoUrl(inner, 'https://www.youtube.com') : null;
      }
    } else {
      return null;
    }
    if (!isValidId(id)) return null;
    let t = u.searchParams.get('t') || u.searchParams.get('start') || u.searchParams.get('time_continue');
    if (!t && u.hash) {
      const hm = u.hash.match(/[#&]t=([^&]+)/);
      if (hm) t = hm[1];
    }
    return { id, startSec: parseTime(t), kind };
  }

  function videoIdFrom(input, base) {
    const p = parseVideoUrl(input, base);
    return p ? p.id : null;
  }

  function canonicalUrl(id) { return 'https://www.youtube.com/watch?v=' + id; }
  /** YouTube's public title lookup (oEmbed). */
  function oembedUrl(id) { return 'https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(canonicalUrl(id)); }

  /** URL to open a video at a position (rewound slightly by the caller). */
  function watchUrlAt(id, sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    return canonicalUrl(id) + (s > 0 ? '&t=' + s + 's' : '');
  }

  /** Extract every YouTube video URL from free text (for paste-a-list import). Deduplicated, in order. */
  function extractVideoUrls(text) {
    const out = [];
    const seen = new Set();
    const re = /(?:https?:\/\/)?(?:[\w-]+\.)?(?:youtube(?:-nocookie)?\.com|youtu\.be)\/[^\s<>"')\]]+/gi;
    let m;
    while ((m = re.exec(String(text || '')))) {
      const p = parseVideoUrl(m[0].replace(/[.,;:!?]+$/, ''));
      if (p && !seen.has(p.id)) { seen.add(p.id); out.push(p); }
    }
    return out;
  }

  return { isValidId, parseTime, isMusicUrl, parseVideoUrl, videoIdFrom, canonicalUrl, oembedUrl, watchUrlAt, extractVideoUrls };
});
