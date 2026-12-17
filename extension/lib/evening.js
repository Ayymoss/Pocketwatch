/* "Fill my evening" (spec 11.7): build a short run for a time budget from effective durations. Continue-watching
 * first, then next parts of series I've started, then picks that mix lengths. Pure (rng injectable). */
(function (root, factory) {
  const api = factory(root.WL || (typeof require === 'function'
    ? { model: require('./model.js'), pick: require('./pick.js'), series: require('./series.js') } : {}));
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.WL = root.WL || {}; root.WL.evening = api; }
})(globalThis, function (WL) {
  const pick = WL.pick;
  const SLACK = 1.05;      // a run may run 5% over
  const MIN_LEFT = 180;    // stop filling when less than 3 minutes remain
  const MOODS = {
    any: { label: 'Anything', ok: () => true },
    long: { label: 'Long-form only', ok: (sec) => sec >= 20 * 60 },
    light: { label: 'Lighter stuff', ok: (sec) => sec <= 15 * 60 },
  };

  /** Minutes until a local "HH:MM" today (or tomorrow if it has passed). */
  function untilBudgetMin(hhmm, now) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
    if (!m) return null;
    const d = new Date(now || Date.now());
    const t = new Date(d); t.setHours(Number(m[1]), Number(m[2]), 0, 0);
    if (t <= d) t.setDate(t.getDate() + 1);
    return Math.round((t - d) / 60000);
  }

  /**
   * opts: { budgetSec, speed, filter(r), mood, built (series.build result), rng, exclude: Set }
   * Returns { items: [{ id, leftSec, reason: 'continue'|'series'|'pick' }], totalSec, budgetSec }.
   */
  function build(records, settings, opts) {
    opts = opts || {};
    const budget = opts.budgetSec, rng = opts.rng || Math.random, speed = opts.speed || 1;
    const mood = MOODS[opts.mood] || MOODS.any;
    const exclude = opts.exclude || new Set();
    const recById = new Map(records.map((r) => [r.id, r]));
    const leftOf = (r) => pick.left(r, settings, speed);
    const ok = (r) => pick.active(r) && !exclude.has(r.id) && (!opts.filter || opts.filter(r)) && leftOf(r) != null && leftOf(r) >= 60 && mood.ok(leftOf(r));
    const items = [], used = new Set();
    let total = 0;
    const fits = (r) => total + leftOf(r) <= budget * SLACK;
    const add = (r, reason) => { items.push({ id: r.id, leftSec: Math.round(leftOf(r)), reason }); used.add(r.id); total += leftOf(r); };

    // series: only the next part of each confident group is eligible, and adding it moves the pointer on
    const S = opts.built || { groups: [], byId: new Map() };
    const groups = new Map(S.groups.filter((g) => g.confidence === 'high').map((g) => [g.key, g]));
    const nextOf = (key) => WL.series.nextPart(groups.get(key), recById, used);
    const eligible = (r) => { const k = S.byId.get(r.id); return !k || !groups.has(k) || r.status === 'in_progress' || (nextOf(k) || {}).id === r.id; };

    // 1. continue watching (most recent first)
    for (const r of records.filter((x) => x.status === 'in_progress' && ok(x)).sort((a, b) => (b.lastWatchedAt || 0) - (a.lastWatchedAt || 0))) {
      if (budget - total < MIN_LEFT) break;
      if (!used.has(r.id) && eligible(r) && fits(r)) add(r, 'continue');
    }
    // 2. next parts of series I've started (a part done or under way), following on while they fit
    for (const [key, g] of groups) {
      const started = g.ids.some((id) => { const r = recById.get(id); return r && (r.status === 'completed' || r.status === 'in_progress'); });
      if (!started) continue;
      for (;;) {
        const r = nextOf(key);
        if (!r || used.has(r.id) || !ok(r) || !fits(r) || budget - total < MIN_LEFT) break;
        add(r, 'series');
      }
    }
    // 3. picks, alternating longer and shorter ones; random among the best few so runs vary
    let wantLong = true;
    for (let guard = 0; guard < 50 && budget - total >= MIN_LEFT; guard++) {
      const room = budget * SLACK - total;
      const cands = records.filter((r) => !used.has(r.id) && ok(r) && eligible(r) && leftOf(r) <= room);
      if (!cands.length) break;
      cands.sort((a, b) => (wantLong ? leftOf(b) - leftOf(a) : leftOf(a) - leftOf(b)) || pick.quality(b) - pick.quality(a));
      const top = cands.slice(0, Math.min(3, cands.length));
      add(top[Math.floor(rng() * top.length)], 'pick');
      wantLong = !wantLong;
    }
    return { items, totalSec: Math.round(total), budgetSec: budget };
  }

  const sum = (items) => items.reduce((a, x) => a + x.leftSec, 0);

  /** Replace item `i` with something of a similar length that still fits; null when nothing else does. */
  function swap(run, i, records, settings, opts) {
    opts = opts || {};
    const old = run.items[i];
    if (!old) return null;
    const keep = run.items.filter((_, j) => j !== i);
    const exclude = new Set([...(opts.exclude || []), ...run.items.map((x) => x.id), ...(opts.rejected || [])]);
    const room = run.budgetSec * SLACK - sum(keep);
    const one = build(records, settings, Object.assign({}, opts, { budgetSec: room, exclude, rng: opts.rng }));
    const c = one.items.filter((x) => x.leftSec <= room).sort((a, b) => Math.abs(a.leftSec - old.leftSec) - Math.abs(b.leftSec - old.leftSec))[0];
    if (!c) return null;
    const items = run.items.slice();
    items[i] = Object.assign({}, c, { reason: c.reason === 'continue' ? 'continue' : 'swap' });
    return { items, totalSec: sum(items), budgetSec: run.budgetSec };
  }

  function remove(run, i) {
    const items = run.items.filter((_, j) => j !== i);
    return { items, totalSec: sum(items), budgetSec: run.budgetSec };
  }

  return { MOODS, SLACK, untilBudgetMin, build, swap, remove };
});
