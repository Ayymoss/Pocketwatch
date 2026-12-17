/* Library page tabs: Insights (charts from the behaviour log) and Feature usage (spec 9 report).
 * The aggregation lives in lib/insights.js and lib/usage.js; this file reads the log and draws. */
(function (root) {
  const { el, feature, send } = root.UI;
  const { insights: I, usage: U, format, db } = root.WL;
  const DAY = 86400000;
  const SVG = 'http://www.w3.org/2000/svg';
  const svg = (tag, attrs, ...kids) => { const e = document.createElementNS(SVG, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); for (const c of kids) if (c) e.append(c); return e; };
  const hrs = (s) => (s >= 3600 ? (s / 3600).toFixed(1) + ' h' : Math.round(s / 60) + ' min');
  const wk = (t) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

  /** Vertical bars over time: one series, one hue, rounded data ends on a baseline, hover = native tooltip. */
  function columns(points, fmt, opts) {
    opts = opts || {};
    const W = 640, H = 170, padL = 44, padB = 22, padT = 8;
    const max = Math.max(1, ...points.map((p) => p.v));
    const n = Math.max(1, points.length), slot = (W - padL) / n, bw = Math.max(2, Math.min(28, slot - 2));
    const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': opts.label || '' });
    for (const f of [0.5, 1]) { // recessive grid + y labels
      const y = padT + (H - padT - padB) * (1 - f);
      g.append(svg('line', { x1: padL, x2: W, y1: y, y2: y, class: 'grid' }), Object.assign(svg('text', { x: padL - 6, y: y + 4, class: 'axis', 'text-anchor': 'end' }), { textContent: fmt(max * f) }));
    }
    g.append(svg('line', { x1: padL, x2: W, y1: H - padB, y2: H - padB, class: 'base' }));
    points.forEach((p, i) => {
      const h = (H - padT - padB) * (p.v / max), x = padL + i * slot + (slot - bw) / 2, y = H - padB - h;
      const r = Math.min(4, bw / 2, h);
      // rounded top only, square on the baseline
      const d = h <= 0 ? '' : `M${x},${H - padB} V${y + r} Q${x},${y} ${x + r},${y} H${x + bw - r} Q${x + bw},${y} ${x + bw},${y + r} V${H - padB} Z`;
      const hit = svg('rect', { x: padL + i * slot, y: padT, width: slot, height: H - padT - padB, class: 'hit' }, Object.assign(svg('title', {}), { textContent: `${opts.xLabel ? opts.xLabel(p.t) : wk(p.t)}: ${fmt(p.v)}` }));
      if (d) g.append(svg('path', { d, class: 'bar' }));
      g.append(hit);
      if (points.length <= 16 ? i % 2 === 0 : i % Math.ceil(points.length / 8) === 0) g.append(Object.assign(svg('text', { x: x + bw / 2, y: H - 6, class: 'axis', 'text-anchor': 'middle' }), { textContent: opts.xLabel ? opts.xLabel(p.t) : wk(p.t) }));
    });
    return g;
  }

  /** Horizontal bars for a ranked list (labels left, values right). */
  function ranked(items, valueOf, fmt) {
    const max = Math.max(1, ...items.map(valueOf));
    return el('div', { class: 'hbars' }, items.map((it) => el('div', { class: 'hbar', title: `${it.label}: ${fmt(valueOf(it))}` },
      el('span', { class: 'l', text: it.label }),
      el('span', { class: 'track' }, el('i', { style: `width:${Math.max(1, 100 * valueOf(it) / max)}%` })),
      el('span', { class: 'v', text: fmt(valueOf(it)) }))));
  }

  /** A table view for every chart (accessibility; exact numbers). */
  function tableOf(rows, cols) {
    return el('details', { class: 'tableview' }, el('summary', { text: 'Table' }),
      el('table', { class: 'events' }, el('tr', {}, cols.map((c) => el('th', { text: c[0] }))), rows.map((r) => el('tr', {}, cols.map((c) => el('td', { text: c[1](r) }))))));
  }

  function card(title, note, ...body) { return el('section', { class: 'ins-card' }, el('h2', { text: title }), note ? el('p', { class: 'small', text: note }) : null, ...body); }

  async function renderInsights(main) {
    feature('insights_tab', 'used');
    main.textContent = '';
    main.append(el('p', { class: 'small', text: 'Loading…' }));
    const t0 = performance.now();
    await send({ type: 'flushLog' });
    const [sums, starts, snaps, hist, records] = await Promise.all([db.eventsByType('watch_summary'), db.eventsByType('watch_start'), db.eventsByType('tabs_snapshot'), db.eventsByType('historical_watch'), send({ type: 'list' })]);
    const now = Date.now();
    main.textContent = '';
    const wrap = el('div', { class: 'insights' });
    main.append(wrap);

    const wt = I.watchTimePerWeek(sums, { weeks: 12, now });
    const total = wt.reduce((a, p) => a + p.v, 0);
    wrap.append(card('Watch time per week', `Time actually playing in this browser, last 12 weeks: ${hrs(total)} in total.`,
      total ? columns(wt, hrs, { label: 'Watch time per week' }) : el('p', { class: 'small', text: 'No watch sessions recorded yet.' }),
      total ? tableOf(wt, [['Week of', (p) => wk(p.t)], ['Watched', (p) => hrs(p.v)]]) : null));

    if (hist.length) {
      const pw = I.playsPerWeek(hist, { weeks: 52, now });
      wrap.append(card('Videos watched per week (YouTube history)', 'From your imported Google Takeout history, every device, last 52 weeks. YouTube only records that a video was opened, not for how long, so this counts plays.',
        columns(pw, (v) => String(Math.round(v)), { label: 'Plays per week' }), tableOf(pw, [['Week of', (p) => wk(p.t)], ['Plays', (p) => p.v]])));
    }

    const arr = I.arrivals(starts);
    wrap.append(card('How I got to what I watched', `${starts.length} watch sessions in this browser, by what led there.`,
      arr.length ? ranked(arr, (x) => x.n, (v) => String(v)) : el('p', { class: 'small', text: 'No watch sessions yet.' }),
      arr.length ? tableOf(arr, [['Source', (x) => x.label], ['Sessions', (x) => x.n], ['Share', (x) => Math.round(x.share * 100) + '%']]) : null));

    const af = I.addToFinish(records);
    wrap.append(card('From saving to finishing', null,
      el('div', { class: 'hero' }, el('strong', { text: af.medianDays == null ? '–' : af.medianDays < 1 ? '< 1 day' : `${Math.round(af.medianDays)} days` }),
        el('span', { class: 'small', text: af.n ? ` median, over ${af.n} video${af.n > 1 ? 's' : ''} saved and then finished here` : ' no saved video finished yet' }))));

    const tabs = I.tabsOverTime(snaps, { days: 60, now });
    wrap.append(card('YouTube video tabs open', 'Highest count each day (sampled every 15 minutes), last 60 days. The goal is one.',
      tabs.length ? columns(tabs, (v) => String(Math.round(v)), { label: 'Video tabs open per day', xLabel: wk }) : el('p', { class: 'small', text: 'No snapshots yet.' }),
      tabs.length ? tableOf(tabs, [['Day', (p) => wk(p.t)], ['Max tabs', (p) => p.v]]) : null));

    const ch = I.topChannels(sums, records);
    wrap.append(card('Top channels by time watched', 'In this browser.',
      ch.length ? ranked(ch, (x) => x.sec, hrs) : el('p', { class: 'small', text: 'No watch sessions yet.' }),
      ch.length ? tableOf(ch, [['Channel', (x) => x.label], ['Watched', (x) => hrs(x.sec)], ['Sessions', (x) => x.sessions]]) : null));
    if (hist.length) {
      const hc = I.topHistoryChannels(hist, {});
      wrap.append(card('Top channels in YouTube history', 'By plays, from Takeout (every device).', ranked(hc, (x) => x.n, (v) => String(v)),
        tableOf(hc, [['Channel', (x) => x.label], ['Plays', (x) => x.n]])));
    }
    UI.log('timing', { name: 'insights_render', ms: Math.round(performance.now() - t0), n: sums.length + starts.length + snaps.length + hist.length });
  }

  async function usageData() {
    await send({ type: 'flushLog' });
    const types = ['feature_exposed', 'feature_used', 'friction', 'selector_health', 'error', 'timing', 'metadata_fetch', 'integration_fetch', 'progress_save_failed', 'session_start', 'extensions_detected', 'setting_changed', 'tabs_snapshot'];
    const lists = await Promise.all(types.map((t) => db.eventsByType(t)));
    const by = Object.fromEntries(types.map((t, i) => [t, lists[i]]));
    const all = [].concat(...lists);
    const installedAt = await db.firstLocalEventTs();
    return { by, all, installedAt };
  }

  async function renderUsage(main) {
    feature('feature_usage_tab', 'used');
    main.textContent = '';
    main.append(el('p', { class: 'small', text: 'Loading…' }));
    const [{ by, all, installedAt }, settings, records] = await Promise.all([usageData(), send({ type: 'settings' }), send({ type: 'list' })]);
    const now = Date.now();
    const rows = U.featureRows(WL.features.FEATURES, [].concat(by.feature_exposed, by.feature_used, by.friction), { now, installedAt });
    const h = U.health(all);
    main.textContent = '';
    const wrap = el('div', { class: 'usage' });
    main.append(wrap);

    const counts = { queued: 0, in_progress: 0, completed: 0, archived: 0 };
    for (const r of records) counts[r.status] = (counts[r.status] || 0) + 1;
    const snaps = by.tabs_snapshot.slice().sort((a, b) => a.ts - b.ts);
    const extra = {
      now, version: browser.runtime.getManifest().version, libraryCounts: counts,
      logDays: installedAt ? Math.round((now - installedAt) / DAY) : null,
      tabs: snaps.length ? { first: snaps[0].data.videoTabs, last: snaps[snaps.length - 1].data.videoTabs } : null,
      settings: U.settingsDrift(WL.settings.SCHEMA, settings, by.setting_changed, { now, installedAt }),
      paths: U.paths(by.feature_used),
    };
    const copy = el('button', { class: 'btn primary', text: 'Copy improvement report' });
    const copied = el('span', { class: 'small' });
    copy.addEventListener('click', async () => {
      feature('improvement_report', 'used');
      const md = U.improvementReport(rows, h, extra);
      try { await navigator.clipboard.writeText(md); copied.textContent = `Copied (${md.length.toLocaleString()} characters of Markdown). Paste it into Claude Code and ask what to change, cut or redesign.`; }
      catch (e) { copied.textContent = 'Could not copy; select the text below instead.'; wrap.append(el('textarea', { class: 'report', rows: '20', readonly: true }, md)); }
    });
    feature('improvement_report', 'exposed');
    wrap.append(el('div', { class: 'row' }, copy, copied),
      el('p', { class: 'small', text: 'Counts come from the local log. Shown = the control was visible; used = you acted on it. Nothing is ever hidden or removed automatically. The report contains only feature ids, counts, rates, errors and settings.' }));

    // flags summary
    const flagged = rows.filter((r) => r.flags.length);
    if (flagged.length) {
      const box = el('div', { class: 'flags' });
      for (const f of Object.keys(U.FLAG_TEXT)) {
        const xs = flagged.filter((r) => r.flags.includes(f));
        if (xs.length) box.append(el('p', {}, el('strong', { text: U.FLAG_TEXT[f] + ': ' }), xs.map((r) => r.name).join(', ')));
      }
      wrap.append(box);
    }

    // feature table, sortable by clicking a header
    const cols = [
      ['Feature', (r) => r.name, (r) => r.name], ['Shown', (r) => r.shown, (r) => r.shown], ['Used', (r) => r.used, (r) => r.used],
      ['Use rate', (r) => (r.useRate == null ? '–' : Math.round(r.useRate * 100) + '%'), (r) => (r.useRate == null ? -1 : r.useRate)],
      ['Last used', (r) => (r.lastUsed ? format.dateShort(r.lastUsed) : '–'), (r) => r.lastUsed || 0],
      ['7d', (r) => r.used7, (r) => r.used7], ['30d', (r) => r.used30, (r) => r.used30], ['90d', (r) => r.used90, (r) => r.used90],
      ['Flags', (r) => r.flags.join(', '), (r) => r.flags.length],
    ];
    let sortBy = 2, desc = true;
    const table = el('table', { class: 'events usage-table' });
    function draw() {
      table.textContent = '';
      table.append(el('tr', {}, cols.map((c, i) => el('th', { text: c[0] + (i === sortBy ? (desc ? ' ↓' : ' ↑') : ''), class: 'sortable', onclick: () => { desc = sortBy === i ? !desc : true; sortBy = i; draw(); } }))));
      const k = cols[sortBy][2];
      const sorted = rows.slice().sort((a, b) => { const x = k(a), y = k(b); return (x < y ? -1 : x > y ? 1 : 0) * (desc ? -1 : 1); });
      for (const r of sorted) table.append(el('tr', { title: r.id }, cols.map((c) => el('td', { text: String(c[1](r)) }))));
    }
    draw();
    wrap.append(el('h2', { text: `Features (${rows.length})` }), table);

    // health panel
    const hp = el('section', { class: 'health' }, el('h2', { text: 'Health' }));
    const trend = U.selectorTrend(h.selectors, now, 7);
    hp.append(el('h3', { class: 'sub', text: 'YouTube selector match rate (last 7 days vs the 7 before)' }));
    if (!trend.length) hp.append(el('p', { class: 'small', text: 'No data yet.' }));
    for (const t of trend) hp.append(el('div', { class: 'row small' + (t.before != null && t.recent != null && t.before - t.recent > 0.2 ? ' warn' : '') },
      `${t.surface}: ${t.recent == null ? '–' : Math.round(t.recent * 100) + '%'} (${t.views} views) · before ${t.before == null ? '–' : Math.round(t.before * 100) + '%'}`));
    const m = h.metadata, mt = m.ok + m.fail;
    hp.append(el('p', { class: 'small', text: `Metadata fetches: ${mt} · ${mt ? Math.round(100 * m.ok / mt) : 0}% ok. Failed progress saves: ${h.failedSaves}.` + Object.entries(h.integrations).map(([s, v]) => ` ${s}: ${v.ok + v.fail} fetches, ${Math.round(100 * v.ok / Math.max(1, v.ok + v.fail))}% ok.`).join('') }));
    hp.append(el('h3', { class: 'sub', text: 'Errors' }));
    if (!h.errors.length) hp.append(el('p', { class: 'small', text: 'None.' }));
    for (const e of h.errors.slice(0, 15)) hp.append(el('div', { class: 'small' }, `${e.n}× ${e.where}: ${e.message} (last ${format.dateShort(e.last)})`));
    hp.append(el('h3', { class: 'sub', text: 'Slowest timings' }));
    if (!h.timing.length) hp.append(el('p', { class: 'small', text: 'None recorded.' }));
    for (const t of h.timing.slice(0, 8)) hp.append(el('div', { class: 'small', text: `${t.name}: p50 ${t.p50} ms · p95 ${t.p95} ms · max ${t.max} ms (n=${t.n})` }));
    wrap.append(hp);
  }

  root.InsightsView = { renderInsights, renderUsage };
})(globalThis);
