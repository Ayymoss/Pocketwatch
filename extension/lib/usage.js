/* Feature usage report (spec 9): per-feature counts and flags, a health summary, and the Markdown
 * "improvement report". Inputs are log events; output has no titles or other personal content. Pure. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.WL = root.WL || {}; root.WL.usage = api; }
})(globalThis, function () {
  const DAY = 86400000;

  /**
   * features: registry entries; events: feature_exposed, feature_used and friction events.
   * opts: { now, installedAt } (installedAt: first event ever, so "never used after 30 days" has a clock).
   */
  function featureRows(features, events, opts) {
    opts = opts || {};
    const now = opts.now || Date.now();
    const rows = new Map(features.map((f) => [f.id, { id: f.id, name: f.name, surfaces: f.surfaces, added: f.added,
      shown: 0, used: 0, firstShown: null, lastShown: null, lastUsed: null, firstUsed: null, used7: 0, used30: 0, used90: 0, friction: 0, frictionKinds: {} }]));
    for (const e of events) {
      const id = e.data && e.data.featureId;
      const r = id && rows.get(id);
      if (!r) continue;
      if (e.type === 'feature_exposed') {
        r.shown += (e.data.count > 1 ? e.data.count : 1);
        r.firstShown = r.firstShown == null ? e.ts : Math.min(r.firstShown, e.ts);
        r.lastShown = Math.max(r.lastShown || 0, e.ts);
      } else if (e.type === 'feature_used') {
        r.used++;
        r.lastUsed = Math.max(r.lastUsed || 0, e.ts);
        r.firstUsed = r.firstUsed == null ? e.ts : Math.min(r.firstUsed, e.ts);
        const age = now - e.ts;
        if (age <= 7 * DAY) r.used7++;
        if (age <= 30 * DAY) r.used30++;
        if (age <= 90 * DAY) r.used90++;
      } else if (e.type === 'friction') {
        r.friction++;
        const k = e.data.kind || 'other';
        r.frictionKinds[k] = (r.frictionKinds[k] || 0) + 1;
      }
    }
    const out = [];
    for (const r of rows.values()) {
      r.useRate = r.shown ? r.used / r.shown : null;
      const since = Math.max(Date.parse(r.added) || 0, opts.installedAt || 0);
      const flags = [];
      if (!r.shown && !r.used) flags.push('never_seen');
      else if (!r.used && r.firstShown != null && now - Math.max(r.firstShown, since) >= 30 * DAY) flags.push('never_used');
      if (r.used && r.lastUsed && now - r.lastUsed >= 60 * DAY) flags.push('abandoned');
      if (r.friction >= 3 && r.friction >= 0.2 * Math.max(1, r.used)) flags.push('high_friction');
      r.flags = flags;
      out.push(r);
    }
    return out;
  }

  /** Health summary: selector match rate per surface per day, errors by place, slowest timings. */
  function health(events, opts) {
    opts = opts || {};
    const sel = {}, errors = {}, timings = {}, meta = { ok: 0, fail: 0 }, integ = {}, saves = 0, versions = {}, ext = {};
    for (const e of events) {
      const d = e.data || {};
      if (e.type === 'selector_health') {
        const s = d.surface || e.surface || 'other';
        const day = new Date(e.ts).toISOString().slice(0, 10);
        const k = s + '|' + day;
        sel[k] = sel[k] || { surface: s, day, views: 0, matched: 0 };
        sel[k].views++;
        const ok = s === 'watch' ? (d.actionBar >= 0 && d.video >= 0) : (d.thumbs > 0 || d.expectThumbs === false);
        if (ok) sel[k].matched++;
      } else if (e.type === 'error') {
        const k = String(d.where || 'unknown') + ': ' + String(d.message || '').slice(0, 120);
        errors[k] = errors[k] || { where: d.where || 'unknown', message: String(d.message || '').slice(0, 120), n: 0, last: 0 };
        errors[k].n++; errors[k].last = Math.max(errors[k].last, e.ts);
      } else if (e.type === 'timing') {
        (timings[d.name] = timings[d.name] || []).push(d.ms);
      } else if (e.type === 'metadata_fetch') { d.ok ? meta.ok++ : meta.fail++; }
      else if (e.type === 'integration_fetch') { const s = d.service || '?'; integ[s] = integ[s] || { ok: 0, fail: 0 }; d.ok ? integ[s].ok++ : integ[s].fail++; }
      else if (e.type === 'progress_save_failed') saves++;
      else if (e.type === 'session_start') { const v = `${d.extVersion || '?'} / ${d.browser || ''} ${d.browserVersion || ''}`.trim(); versions[v] = (versions[v] || 0) + 1; }
      else if (e.type === 'extensions_detected') { for (const k of ['sponsorblock', 'dearrow', 'ryd']) if (d[k]) ext[k] = true; }
    }
    const pct = (xs, p) => { const s = xs.slice().sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; };
    const timing = Object.keys(timings).map((name) => ({ name, n: timings[name].length, p50: pct(timings[name], 0.5), p95: pct(timings[name], 0.95), max: Math.max(...timings[name]) }))
      .sort((a, b) => (b.p95 || 0) - (a.p95 || 0));
    const selectors = Object.values(sel).map((x) => Object.assign(x, { rate: x.views ? x.matched / x.views : null })).sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : a.surface.localeCompare(b.surface));
    return { selectors, errors: Object.values(errors).sort((a, b) => b.n - a.n), timing, metadata: meta, integrations: integ, failedSaves: saves, versions, extensionsSeen: Object.keys(ext) };
  }

  /** Selector rate per surface over the last `days`, and the change vs the previous period (sudden drops). */
  function selectorTrend(selectors, now, days) {
    days = days || 7;
    const cut = new Date(now - days * DAY).toISOString().slice(0, 10), cut2 = new Date(now - 2 * days * DAY).toISOString().slice(0, 10);
    const agg = {};
    for (const s of selectors) {
      const a = agg[s.surface] = agg[s.surface] || { surface: s.surface, recent: [0, 0], before: [0, 0] };
      const b = s.day >= cut ? a.recent : s.day >= cut2 ? a.before : null;
      if (b) { b[0] += s.matched; b[1] += s.views; }
    }
    return Object.values(agg).map((a) => ({ surface: a.surface, recent: a.recent[1] ? a.recent[0] / a.recent[1] : null, before: a.before[1] ? a.before[0] / a.before[1] : null, views: a.recent[1] }));
  }

  const FLAG_TEXT = { never_used: 'never used (shown, no uses after 30 days)', never_seen: 'never seen (maybe hard to find)', abandoned: 'abandoned (no use in 60 days)', high_friction: 'high friction (frequent undo/reroll/decline)' };

  /**
   * Markdown for pasting into Claude Code. Only feature ids, counts, rates, errors, settings.
   * settings: { key: value } non-default only, with schema for defaults; extra: { version, libraryCounts }.
   */
  function improvementReport(rows, h, extra) {
    extra = extra || {};
    const now = extra.now || Date.now();
    const pct = (x) => (x == null ? '–' : Math.round(x * 100) + '%');
    const date = (t) => (t ? new Date(t).toISOString().slice(0, 10) : '–');
    const L = [];
    L.push('# Pocketwatch improvement report', '');
    L.push(`Generated ${new Date(now).toISOString().slice(0, 10)} · extension ${extra.version || '?'} · log covers ${extra.logDays != null ? extra.logDays + ' days' : 'unknown'}.`);
    L.push('', '## What this is', '',
      'Pocketwatch is a Firefox extension that keeps a local "watch library" of YouTube videos (queued, in progress, completed, archived) so the user can close YouTube tabs and pick something to watch later by length, channel or at random. It logs, locally, how each extension feature is used. This report contains only feature ids, counts, rates, errors and settings: no video titles, channels, searches or other personal content.',
      '', '- **shown** = times the control was visible (`feature_exposed`), **used** = times acted on (`feature_used`).',
      '- Flags: ' + Object.values(FLAG_TEXT).join('; ') + '.',
      '- The question for the reader: what should be changed, cut or redesigned? Nothing is removed automatically.');
    if (extra.libraryCounts) {
      const c = extra.libraryCounts;
      L.push('', '## Library size', '', `queued ${c.queued || 0} · in progress ${c.in_progress || 0} · completed ${c.completed || 0} · archived ${c.archived || 0}`);
      if (extra.tabs) L.push(`YouTube video tabs open: ${extra.tabs.first != null ? `${extra.tabs.first} at the start of the log → ` : ''}${extra.tabs.last != null ? extra.tabs.last + ' now' : 'unknown'} (the goal is one).`);
    }
    const flagged = rows.filter((r) => r.flags.length);
    L.push('', '## Flags', '');
    if (!flagged.length) L.push('No features flagged.');
    else for (const f of Object.keys(FLAG_TEXT)) {
      const xs = flagged.filter((r) => r.flags.includes(f));
      if (xs.length) L.push(`- **${FLAG_TEXT[f]}**: ${xs.map((r) => '`' + r.id + '`').join(', ')}`);
    }
    L.push('', '## All features', '', '| feature | name | shown | used | use rate | last used | 7d | 30d | 90d | friction | flags |', '|---|---|---|---|---|---|---|---|---|---|---|');
    for (const r of rows.slice().sort((a, b) => b.used - a.used || b.shown - a.shown || a.id.localeCompare(b.id))) {
      const fr = r.friction ? `${r.friction} (${Object.entries(r.frictionKinds).map(([k, v]) => k + ' ' + v).join(', ')})` : '0';
      L.push(`| \`${r.id}\` | ${r.name.replace(/\|/g, '/')} | ${r.shown} | ${r.used} | ${pct(r.useRate)} | ${date(r.lastUsed)} | ${r.used7} | ${r.used30} | ${r.used90} | ${fr} | ${r.flags.join(', ')} |`);
    }
    L.push('', '## Health', '');
    const trend = selectorTrend(h.selectors, now, 7);
    if (trend.length) {
      L.push('YouTube selector match rate (page views where Pocketwatch found what it needed), last 7 days vs the 7 before:', '');
      for (const t of trend) L.push(`- ${t.surface}: ${pct(t.recent)} (${t.views} views) · before ${pct(t.before)}${t.recent != null && t.before != null && t.before - t.recent > 0.2 ? ' **← dropped: YouTube may have changed its markup (content/selectors.js)**' : ''}`);
    } else L.push('No selector data yet.');
    const m = h.metadata, mt = m.ok + m.fail;
    L.push('', `Metadata fetches: ${mt} (${pct(mt ? m.ok / mt : null)} ok). Failed progress saves: ${h.failedSaves}.`);
    for (const [s, v] of Object.entries(h.integrations)) L.push(`${s}: ${v.ok + v.fail} fetches (${pct((v.ok + v.fail) ? v.ok / (v.ok + v.fail) : null)} ok).`);
    if (h.extensionsSeen.length) L.push(`Other extensions detected on YouTube: ${h.extensionsSeen.join(', ')}.`);
    L.push('', '### Errors', '');
    if (!h.errors.length) L.push('None.');
    else for (const e of h.errors.slice(0, 15)) L.push(`- ${e.n}× \`${e.where}\`: ${e.message.replace(/\n/g, ' ')} (last ${date(e.last)})`);
    L.push('', '### Slowest timings (ms)', '');
    if (!h.timing.length) L.push('None recorded.');
    else for (const t of h.timing.slice(0, 8)) L.push(`- ${t.name}: p50 ${t.p50}, p95 ${t.p95}, max ${t.max} (n=${t.n})`);
    if (Object.keys(h.versions).length) L.push('', 'Sessions by version: ' + Object.entries(h.versions).map(([v, n]) => `${v} (${n})`).join(', ') + '.');
    if (extra.settings) {
      L.push('', '## Settings changed from defaults', '');
      const ch = extra.settings.filter((s) => s.changed);
      if (!ch.length) L.push('All defaults.');
      else for (const s of ch) L.push(`- \`${s.key}\`: ${JSON.stringify(s.value)} (default ${JSON.stringify(s.default)})${s.nonDefaultDays != null ? ` for ${s.nonDefaultDays} days` : ''}${s.revertedQuickly ? ' · changed within a day of first use' : ''}`);
      const quick = extra.settings.filter((s) => s.revertedQuickly && !s.changed);
      if (quick.length) L.push('', 'Defaults changed within a day of first use and later set back: ' + quick.map((s) => '`' + s.key + '`').join(', '));
    }
    if (extra.paths && extra.paths.length) {
      L.push('', '## Common paths (feature sequences within one visit)', '');
      for (const p of extra.paths.slice(0, 10)) L.push(`- ${p.n}× ${p.path}`);
    }
    return L.join('\n') + '\n';
  }

  /**
   * Settings drift: which keys differ from default, how long they have, and which defaults I switched
   * away from within a day of first using the extension (that default is probably wrong).
   */
  function settingsDrift(schema, settings, changes, opts) {
    opts = opts || {};
    const now = opts.now || Date.now(), installedAt = opts.installedAt || 0;
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    return schema.map((s) => {
      const xs = changes.filter((e) => e.data && e.data.key === s.key).sort((a, b) => a.ts - b.ts);
      const leftDefault = xs.find((e) => same(e.data.from, s.default) && !same(e.data.to, s.default));
      const changed = !same(settings[s.key], s.default);
      // since when the current non-default value has stood
      let since = null;
      if (changed) { for (let i = xs.length - 1; i >= 0; i--) { if (same(xs[i].data.from, s.default)) { since = xs[i].ts; break; } } }
      return { key: s.key, value: settings[s.key], default: s.default, changed,
        nonDefaultDays: since ? Math.floor((now - since) / DAY) : null,
        revertedQuickly: !!(leftDefault && installedAt && leftDefault.ts - installedAt < DAY) };
    });
  }

  /** Short feature sequences per page visit (sessionId + surface), e.g. "surprise_me → reroll ×2 → item_play". */
  function paths(usedEvents, opts) {
    opts = opts || {};
    const gap = opts.gapMs || 5 * 60000;
    const seqs = [];
    let cur = null, lastTs = 0, lastKey = null;
    for (const e of usedEvents.slice().sort((a, b) => a.ts - b.ts)) {
      const key = (e.sessionId || '') + '|' + (e.surface || '');
      if (!cur || key !== lastKey || e.ts - lastTs > gap) { if (cur && cur.length > 1) seqs.push(cur); cur = []; }
      cur.push(e.data.featureId); lastTs = e.ts; lastKey = key;
    }
    if (cur && cur.length > 1) seqs.push(cur);
    const n = {};
    for (const s of seqs) {
      const steps = [];
      for (const id of s.slice(0, 8)) { const l = steps[steps.length - 1]; if (l && l.id === id) l.n++; else steps.push({ id, n: 1 }); }
      const p = steps.map((x) => x.id + (x.n > 1 ? ' ×' + x.n : '')).join(' → ');
      n[p] = (n[p] || 0) + 1;
    }
    return Object.keys(n).map((p) => ({ path: p, n: n[p] })).sort((a, b) => b.n - a.n);
  }

  return { featureRows, health, selectorTrend, improvementReport, settingsDrift, paths, FLAG_TEXT };
});
