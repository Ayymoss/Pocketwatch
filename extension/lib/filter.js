/* Library browsing filters: search, channel, length bucket, tag, date added. Pure. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.WL = root.WL || {}; root.WL.filter = api; }
})(globalThis, function () {
  // by full length (durationSec); minutes
  const LENGTHS = {
    lt10: { label: 'Under 10 min', min: 0, max: 10 },
    '10_30': { label: '10–30 min', min: 10, max: 30 },
    '30_60': { label: '30–60 min', min: 30, max: 60 },
    '1_2h': { label: '1–2 hr', min: 60, max: 120 },
    '2h': { label: '2 hr+', min: 120, max: Infinity },
  };
  const ADDED = {
    '7d': { label: 'Added this week', days: 7 },
    '30d': { label: 'Added this month', days: 30 },
    '90d': { label: 'Added in 3 months', days: 90 },
    '365d': { label: 'Added this year', days: 365 },
    old: { label: 'Added over a year ago', days: 365, older: true },
  };

  function haystack(r) {
    return [r.dearrowTitle, r.originalTitle, r.domTitle, r.title, r.channel, r.note, (r.tags || []).join(' ')].filter(Boolean).join(' ').toLowerCase();
  }

  /** f: { q, channel, len, tag, added } (empty = no constraint). now for date tests. */
  function matches(r, f, now) {
    if (!f) return true;
    now = now || Date.now();
    if (f.channel && (r.channel || '') !== f.channel) return false;
    if (f.len) {
      const b = LENGTHS[f.len];
      if (b) { if (!r.durationSec) return false; const m = r.durationSec / 60; if (m < b.min || m >= b.max) return false; }
    }
    if (f.tag && !(r.tags || []).includes(f.tag)) return false;
    if (f.added) {
      const a = ADDED[f.added];
      const at = r.addedAt || r.firstTs || 0;
      if (a) { const cut = now - a.days * 86400000; if (a.older ? at >= cut : at < cut) return false; }
    }
    const q = (f.q || '').trim().toLowerCase();
    if (q) { const hay = haystack(r); if (!q.split(/\s+/).every((t) => hay.includes(t))) return false; }
    return true;
  }

  function isActive(f) { return !!(f && (f.channel || f.len || f.tag || f.added || (f.q || '').trim())); }

  /** Human description of the active filter, for picking logs and headings (no search text: it can be personal). */
  function describe(f) {
    if (!isActive(f)) return '';
    const bits = [];
    if (f.channel) bits.push('channel');
    if (f.len && LENGTHS[f.len]) bits.push(LENGTHS[f.len].label.toLowerCase());
    if (f.tag) bits.push('tag');
    if (f.added && ADDED[f.added]) bits.push(ADDED[f.added].label.toLowerCase());
    if ((f.q || '').trim()) bits.push('search');
    return 'filtered: ' + bits.join(', ');
  }

  /** Tags in use, most used first. */
  function allTags(records) {
    const n = {};
    for (const r of records) for (const t of r.tags || []) n[t] = (n[t] || 0) + 1;
    return Object.keys(n).sort((a, b) => n[b] - n[a] || a.localeCompare(b)).map((t) => ({ tag: t, count: n[t] }));
  }

  /** Normalise user-typed tags: "a, b ,,c" -> ['a','b','c'] (trimmed, lower-case, unique, max 40 chars each). */
  function parseTags(text) {
    const out = [];
    for (const t of String(text || '').split(',')) { const x = t.trim().toLowerCase().slice(0, 40); if (x && !out.includes(x)) out.push(x); }
    return out;
  }

  return { LENGTHS, ADDED, matches, isActive, describe, allTags, parseTags, haystack };
});
