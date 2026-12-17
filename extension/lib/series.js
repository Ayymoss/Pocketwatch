/* Smart series grouping (spec 11.6): detect "Part 2", "Ep 4", "#5", "2/6", "Chapter III", "Day 3"… in BOTH the
 * original and the DeArrow title, within one channel. High-confidence groups are automatic, weaker ones are
 * suggestions; my corrections (reject, remove, accept, reorder) are remembered as overrides. Pure. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.WL = root.WL || {}; root.WL.series = api; }
})(globalThis, function () {
  const ROMAN = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10, xi: 11, xii: 12, xiii: 13, xiv: 14, xv: 15, xvi: 16, xvii: 17, xviii: 18, xix: 19, xx: 20 };
  const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, first: 1, second: 2, third: 3, final: null };
  const num = (s) => { s = String(s).toLowerCase(); if (/^\d+$/.test(s)) return Number(s); if (ROMAN[s]) return ROMAN[s]; return WORDS[s] != null ? WORDS[s] : null; };
  const N = '(\\d{1,3}|[ivx]{1,5}|one|two|three|four|five|six|seven|eight|nine|ten)';

  // order matters: the most specific first. Each returns { index, total? } and the matched span to cut out.
  const PATTERNS = [
    { re: new RegExp(`\\b(?:part|pt\\.?)\\s*${N}\\s*(?:of|/)\\s*(\\d{1,3})\\b`, 'i'), kind: 'part', total: 2 },
    { re: new RegExp(`\\(\\s*${N}\\s*(?:of|/)\\s*(\\d{1,3})\\s*\\)`, 'i'), kind: 'n_of_m', total: 2 },
    { re: /(?:^|[\s[(|:-])(\d{1,3})\s*\/\s*(\d{1,3})(?=$|[\s\])|:,-])/, kind: 'n_of_m', total: 2 },
    { re: new RegExp(`\\b(?:part|pt\\.?)\\s*${N}\\b`, 'i'), kind: 'part' },
    { re: /\bs(\d{1,2})\s*e(\d{1,3})\b/i, kind: 'season_episode', season: true },
    { re: new RegExp(`\\b(?:episode|ep\\.?)\\s*#?\\s*${N}\\b`, 'i'), kind: 'episode' },
    { re: new RegExp(`\\b(?:chapter|ch\\.)\\s*${N}\\b`, 'i'), kind: 'chapter' },
    { re: new RegExp(`\\b(?:lecture|lesson|session|class|module|unit)\\s*#?\\s*${N}\\b`, 'i'), kind: 'lecture' },
    { re: new RegExp(`\\bday\\s*#?\\s*${N}\\b`, 'i'), kind: 'day' },
    { re: /(?:^|\s)#(\d{1,3})\b/, kind: 'hash' },
    { re: /\b(?:vol\.?|volume)\s*(\d{1,3})\b/i, kind: 'volume' },
  ];

  function normalise(s) {
    return String(s || '').toLowerCase()
      .replace(/[‘’'`"“”]/g, '')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .replace(/\b(the|a|an|official|video|full|hd|4k)\b/g, ' ')
      .replace(/\s+/g, ' ').trim();
  }

  /** "Building a CPU - Part 3 of 6" → { base: 'building cpu', index: 3, total: 6, kind: 'part' }; null if no marker. */
  function parseTitle(title) {
    if (!title) return null;
    for (const p of PATTERNS) {
      const m = String(title).match(p.re);
      if (!m) continue;
      let index, total = null;
      if (p.season) index = Number(m[1]) * 1000 + Number(m[2]);
      else { index = num(m[1]); if (p.total) total = Number(m[p.total]); }
      if (index == null || index < 0 || index > 999999) continue;
      if (total != null && (total < index || total > 200)) continue;
      const base = normalise(String(title).replace(m[0], ' '));
      if (!base) continue;
      const display = String(title).replace(m[0], ' ').replace(/\s*[-–—:|,(\[]\s*$/, '').replace(/^\s*[-–—:|,)\]]\s*/, '').replace(/\s+/g, ' ').trim();
      return { base, index, total, kind: p.kind, display: display || base };
    }
    return null;
  }

  /** Parse both title sources; prefer the original, fall back to DeArrow's (it often restores "Part 3"). */
  function parseRecord(r) {
    const titles = [r.originalTitle, r.dearrowTitle, r.domTitle].filter(Boolean);
    const parsed = titles.map(parseTitle).filter(Boolean);
    return parsed.length ? parsed[0] : null;
  }

  function tokens(s) { return new Set(String(s).split(' ').filter((w) => w.length > 1)); }
  function similarity(a, b) {
    const A = tokens(a), B = tokens(b);
    if (!A.size || !B.size) return 0;
    let n = 0; for (const t of A) if (B.has(t)) n++;
    return n / (A.size + B.size - n);
  }

  // ---------- description links ("Part 1: youtu.be/…", "Next episode → …") ----------
  const LINK_RE = /(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^\s"<>]*?&)?v=|shorts\/|live\/))([\w-]{11})(?![\w-])/g;
  const CUE_RE = /\b(?:part|pt\.?|episode|ep\.?|chapter|ch\.|lecture|lesson|day|vol\.?|volume|previous|prev|next|last (?:video|episode|part)|first (?:video|episode|part)|series|#\d)/i;
  /** Links on description lines that read like series navigation. Each: { id, label, n (part number if given), cue }. */
  function linksIn(description) {
    const out = [];
    for (const raw of String(description || '').split(/\r?\n/)) {
      const ids = [...raw.matchAll(LINK_RE)].map((m) => m[1]);
      if (!ids.length) continue;
      // one link per line: lines listing many links (playlists, socials) are too vague to trust
      if (ids.length > 1 && !/\b(?:part|pt|ep|episode)\b/i.test(raw)) continue;
      const text = raw.replace(/https?:\/\/\S+/g, ' ').replace(LINK_RE, ' ').replace(/\s+/g, ' ').replace(/[\s:–—|-]+$/, '').trim();
      if (!CUE_RE.test(text)) continue;
      const p = parseTitle(text + ' x');
      const cue = /\b(?:previous|prev|last)\b/i.test(text) ? 'prev' : /\bnext\b/i.test(text) ? 'next' : 'part';
      for (const id of ids) out.push({ id, label: text.slice(0, 100), n: p && p.index < 1000 ? p.index : null, cue });
    }
    return out;
  }

  /**
   * Build series from library records. overrides: { rejected: [key], removed: { id: true }, accepted: [key],
   * order: { key: [id…] }, manual: { key: { title, ids: [id…] } }, extra: { key: [id…] } (videos I dragged into a series) }.
   * Signals: part markers in either title (same channel), and description links between videos (same channel).
   * Returns { groups: [{ key, title, channel, ids (ordered), confidence: 'high'|'suggested', total, missing: [{ id, label, n }] }],
   * byId: Map(id → key) }. `missing` are parts linked from a member's description that aren't in the library.
   */
  function build(records, overrides) {
    const o = Object.assign({ rejected: [], removed: {}, accepted: [], order: {}, manual: {}, extra: {} }, overrides || {});
    const rejected = new Set(o.rejected), accepted = new Set(o.accepted);
    const recById = new Map(records.map((r) => [r.id, r]));
    const chOf = (r) => r.channelId || r.channel || '?';
    const byChannel = new Map();
    const pinned = new Set(); // in a manual series or dragged somewhere: automatic grouping leaves them alone
    for (const k in o.manual) for (const id of o.manual[k].ids || []) pinned.add(id);
    for (const k in o.extra) for (const id of o.extra[k] || []) pinned.add(id);
    const parsed = new Map();
    for (const r of records) {
      if (o.removed[r.id] || pinned.has(r.id)) continue;
      const p = parseRecord(r);
      if (!p) continue;
      parsed.set(r.id, p);
      if (!byChannel.has(chOf(r))) byChannel.set(chOf(r), []);
      byChannel.get(chOf(r)).push({ r, p });
    }
    const groups = [];
    for (const [ch, items] of byChannel) {
      // exact base → one group; then near-identical bases (≥ 0.6 token overlap) join as a suggestion
      const exact = new Map();
      for (const it of items) { if (!exact.has(it.p.base)) exact.set(it.p.base, []); exact.get(it.p.base).push(it); }
      const bases = [...exact.keys()];
      const used = new Set();
      for (const b of bases) {
        if (used.has(b)) continue;
        used.add(b);
        let members = exact.get(b).slice();
        let confidence = 'high';
        for (const b2 of bases) {
          if (used.has(b2)) continue;
          if (similarity(b, b2) >= 0.6) { used.add(b2); members = members.concat(exact.get(b2)); confidence = 'suggested'; }
        }
        const distinct = new Set(members.map((m) => m.p.index));
        if (distinct.size < members.length) confidence = 'suggested'; // two "Part 2"s: not sure
        const totals = members.map((m) => m.p.total).filter(Boolean);
        groups.push({ key: ch + '|' + b, title: members[0].p.display || titleCase(b), channel: members[0].r.channel || null,
          ids: members.map((m) => m.r.id), confidence, total: totals.length ? Math.max(...totals) : null, missing: [] });
      }
    }

    // description links: join linked videos of the same channel; remember linked parts that aren't saved
    const memberOf = new Map();
    for (const g of groups) for (const id of g.ids) memberOf.set(id, g);
    const hint = new Map(); // id → part number from the linking line
    const missingFrom = new Map(); // id → [link]
    let linkGroup = 0;
    for (const r of records) {
      if (o.removed[r.id] || pinned.has(r.id)) continue;
      const desc = (r.snapshot && r.snapshot.description) || r.description;
      for (const l of linksIn(desc)) {
        if (l.id === r.id) continue;
        const t = recById.get(l.id);
        if (!t) { if (!missingFrom.has(r.id)) missingFrom.set(r.id, []); missingFrom.get(r.id).push(l); continue; }
        if (o.removed[t.id] || pinned.has(t.id) || chOf(t) !== chOf(r)) continue;
        if (l.n != null && !hint.has(t.id)) hint.set(t.id, l.n);
        const ga = memberOf.get(r.id), gb = memberOf.get(t.id);
        if (ga && gb) continue; // two different series never merge on their own
        if (ga || gb) { const g = ga || gb, add = ga ? t : r; g.ids.push(add.id); memberOf.set(add.id, g); continue; }
        const g = { key: chOf(r) + '|links|' + [r.id, t.id].sort()[0], title: null, channel: r.channel || null, ids: [r.id, t.id], confidence: 'high', total: null, missing: [], links: true, n: linkGroup++ };
        groups.push(g); memberOf.set(r.id, g); memberOf.set(t.id, g);
      }
    }

    // my drag-and-drop additions
    for (const k in o.extra) {
      const g = groups.find((x) => x.key === k);
      if (!g) continue;
      for (const id of o.extra[k]) if (recById.has(id) && !o.removed[id] && !g.ids.includes(id)) g.ids.push(id);
    }

    const out = [];
    for (const g of groups) {
      if (g.ids.length < 2 || rejected.has(g.key)) continue;
      if (accepted.has(g.key)) g.confidence = 'high';
      // order: part number from the title, else from a linking line, else upload date
      const idx = (id) => { const p = parsed.get(id); return p ? p.index : hint.has(id) ? hint.get(id) : null; };
      const extras = new Set(o.extra[g.key] || []);
      const auto = g.ids.filter((id) => !extras.has(id)), dragged = g.ids.filter((id) => extras.has(id));
      auto.sort((a, b) => {
        const ia = idx(a), ib = idx(b);
        if (ia != null && ib != null && ia !== ib) return ia - ib;
        const ra = recById.get(a), rb = recById.get(b);
        return String(ra.uploadDate || '').localeCompare(String(rb.uploadDate || '')) || (ra.addedAt || 0) - (rb.addedAt || 0);
      });
      g.ids = auto.concat(dragged);
      if (o.order[g.key]) g.ids = applyOrder(g.ids, o.order[g.key]);
      if (!g.title) { const first = recById.get(g.ids[0]); g.title = ((first && (first.originalTitle || first.domTitle)) || g.ids[0]).slice(0, 80); }
      const seen = new Set();
      for (const id of g.ids) for (const l of missingFrom.get(id) || []) {
        if (seen.has(l.id) || recById.has(l.id)) continue;
        seen.add(l.id); g.missing.push(l);
      }
      out.push(g);
    }
    for (const k in o.manual) {
      const m = o.manual[k];
      const ids = (m.ids || []).filter((id) => recById.has(id) && !o.removed[id]);
      if (ids.length >= 2) out.push({ key: k, title: m.title || 'Series', channel: m.channel || null, ids: o.order[k] ? applyOrder(ids, o.order[k]) : ids, confidence: 'high', total: null, manual: true, missing: [] });
    }
    const byId = new Map();
    for (const g of out) for (const id of g.ids) byId.set(id, g.key);
    return { groups: out, byId };
  }

  function applyOrder(ids, order) {
    const set = new Set(ids);
    const head = order.filter((id) => set.has(id));
    return head.concat(ids.filter((id) => !head.includes(id)));
  }
  function titleCase(s) { return s.replace(/\b\p{L}/gu, (c) => c.toUpperCase()); }

  const watchable = (r) => (r.status === 'queued' || r.status === 'in_progress') && !(r.availability && r.availability.state === 'unavailable');
  /** The part to watch next: the first part still to watch (in progress counts). Archived or vanished parts are skipped,
   * so one missing part never blocks the rest. `skip` (Set of ids) lets a run builder step through the parts. */
  function nextPart(group, recById, skip) {
    for (const id of group.ids) { const r = recById.get(id); if (r && watchable(r) && !(skip && skip.has(id))) return r; }
    return null;
  }

  /** For picking: only high-confidence groups gate; a video outside any series always passes. */
  function nextInSeriesFn(built, records) {
    const recById = new Map(records.map((r) => [r.id, r]));
    const next = new Map();
    for (const g of built.groups) if (g.confidence === 'high') { const n = nextPart(g, recById); if (n) next.set(g.key, n.id); }
    // a part I've already started is never hidden (half-watched tabs often arrive out of order)
    return (r) => { const k = built.byId.get(r.id); if (!k || !next.has(k) || r.status === 'in_progress') return true; return next.get(k) === r.id; };
  }

  function progress(group, recById) {
    const done = group.ids.filter((id) => (recById.get(id) || {}).status === 'completed').length;
    return { done, count: group.ids.length, total: Math.max(group.total || 0, group.ids.length) };
  }

  return { linksIn, parseTitle, parseRecord, normalise, similarity, build, nextPart, nextInSeriesFn, progress, applyOrder };
});
