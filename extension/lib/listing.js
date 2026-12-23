/* What the library page lists: which videos a view shows, in what order, and which are folded into a series. Pure. */
(function (root, factory) {
  const req = (name) => ((typeof require === 'function') ? require('./' + name + '.js') : root.WL[name]);
  const api = factory(req('model'), req('filter'));
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.WL = root.WL || {}; root.WL.listing = api; }
})(globalThis, function (model, filter) {
  const isHist = (r) => r.kind === 'history';

  /** Watch-history rows for a Completed chip ('all' | 'library' | 'history'). Partly watched videos aren't
   * completed, so only the "Watch history" chip lists them. */
  function historyFor(rows, histSrc) {
    if (histSrc === 'library') return [];
    return histSrc === 'history' ? rows : rows.filter((h) => !h.partial);
  }

  function comparator(view, sort, settings) {
    const left = (r) => { const x = model.remaining(r, settings && settings.sbCategories); return x == null ? Infinity : x; };
    const done = (r) => (isHist(r) ? r.lastTs : r.completedAt || r.lastWatchedAt || r.addedAt);
    const first = (r) => (isHist(r) ? r.firstTs : r.addedAt);
    const watched = (r) => r.lastWatchedAt || r.completedAt || r.addedAt;
    const ryd = (r, k) => (r.ryd && r.ryd[k]);
    const by = {
      recent: view === 'completed' ? (a, b) => done(b) - done(a) : (a, b) => watched(b) - watched(a),
      added: (a, b) => first(b) - first(a),
      oldest: (a, b) => first(a) - first(b),
      length: (a, b) => (a.durationSec || Infinity) - (b.durationSec || Infinity),
      length_desc: (a, b) => (b.durationSec || 0) - (a.durationSec || 0),
      remaining: (a, b) => left(a) - left(b),
      channel: (a, b) => (a.channel || '~').localeCompare(b.channel || '~') || first(b) - first(a),
      liked: (a, b) => (ryd(b, 'ratio') || -1) - (ryd(a, 'ratio') || -1) || (ryd(b, 'likes') || 0) - (ryd(a, 'likes') || 0),
    };
    // Infinity - Infinity is NaN, which would leave the order undefined
    const f = by[sort] || by.recent;
    return (a, b) => f(a, b) || 0;
  }

  /** Channels with the most videos first, keeping the given order inside each. */
  function groupByChannel(list) {
    const n = {};
    for (const r of list) n[r.channel || ''] = (n[r.channel || ''] || 0) + 1;
    const pos = new Map(list.map((r, i) => [r, i]));
    return list.slice().sort((a, b) => (n[b.channel || ''] - n[a.channel || '']) || (a.channel || '~').localeCompare(b.channel || '~') || pos.get(a) - pos.get(b));
  }

  /** One stack per series: the first part in series order leads, the rest fold under it (listed only while open). */
  function stack(list, series, open) {
    const stackOf = new Map(), childOf = new Map();
    if (!series || !series.groups.length) return { list, stackOf, childOf };
    const groups = new Map(series.groups.map((g) => [g.key, g]));
    const inList = new Map(list.map((r) => [r.id, r]));
    const out = [], placed = new Set();
    for (const r of list) {
      const g = groups.get(series.byId.get(r.id));
      if (!g) { out.push(r); continue; }
      if (placed.has(g.key)) continue;
      placed.add(g.key);
      const members = g.ids.map((id) => inList.get(id)).filter(Boolean);
      if (members.length < 2) { out.push(r); continue; }
      stackOf.set(members[0].id, { g, members });
      out.push(members[0]);
      if (open && open.has(g.key)) for (const m of members.slice(1)) { childOf.set(m.id, g); out.push(m); }
    }
    return { list: out, stackOf, childOf };
  }

  /**
   * o: { records, historyRows, view, status, histSrc, filter, sort, group, series, openSeries, settings, now }.
   * Returns { list, stackOf: Map(lead id → { g, members }), childOf: Map(id → g) }.
   */
  function build(o) {
    let list = o.view === 'completed' && o.histSrc === 'history' ? [] : o.records.filter((r) => r.status === o.status);
    if (o.view === 'completed') list = list.concat(historyFor(o.historyRows, o.histSrc).map((h) => Object.assign({ kind: 'history' }, h)));
    if (filter.isActive(o.filter)) list = list.filter((r) => filter.matches(r, o.filter, o.now));
    list.sort(comparator(o.view, o.sort, o.settings));
    if (o.group) list = groupByChannel(list);
    const stacks = (o.view === 'queued' || o.view === 'continue') && !(o.filter && o.filter.q);
    return stack(list, stacks ? o.series : null, o.openSeries);
  }

  /** Numbers on the tabs. */
  function counts(records, historyRows, histSrc) {
    const n = (status) => records.filter((r) => r.status === status).length;
    return { continue: n('in_progress'), queued: n('queued'), archived: n('archived'),
      completed: n('completed') + historyFor(historyRows, histSrc).filter((h) => !h.partial).length };
  }

  /** Ids from one listed video to another, both included (shift-click); null when either isn't listed. */
  function range(list, fromId, toId) {
    const ids = list.filter((r) => !isHist(r)).map((r) => r.id);
    const a = ids.indexOf(fromId), b = ids.indexOf(toId);
    return a < 0 || b < 0 ? null : ids.slice(Math.min(a, b), Math.max(a, b) + 1);
  }

  return { isHist, historyFor, build, counts, range };
});
