/* Library page and sidebar: Continue watching / Library / Completed / Archive, search, sort, layouts, keyboard nav. */
(async function () {
  const { send, el, feature, log, thumbSrc, title, durationText, remainingText, contextLine, SURFACE } = UI;
  const { format, model } = WL;
  const isSidebar = SURFACE === 'extension_sidebar';
  if (isSidebar) document.body.classList.add('sidebar');

  const VIEWS = {
    continue: { status: 'in_progress', feature: 'view_continue', empty: 'Nothing in progress. Videos you start show up here.' },
    queued: { status: 'queued', feature: 'view_library', empty: 'Your library is empty. Use the + on any YouTube thumbnail, or Gather tabs.' },
    completed: { status: 'completed', feature: 'view_completed', empty: 'Everything you finish shows up here, newest first. What you watch on other devices arrives from your YouTube history automatically; a Google Takeout import (Settings → Data) adds older history.' },
    archived: { status: 'archived', feature: 'view_archive', empty: () => {
      const s = state.settings, q = s.archiveQueuedDays, p = s.archiveInProgressDays;
      const rule = q || p ? `Videos you haven't touched move here automatically (${[q ? `queued after ${q} days` : '', p ? `in progress after ${p} days` : ''].filter(Boolean).join(', ')}; Settings → Archiving).` : 'Automatic archiving is off (Settings → Archiving).';
      return `Nothing archived. ${rule} You can also archive one yourself with ⊟. Nothing here is ever deleted.`;
    } },
  };
  const PAGE = 200;

  const state = {
    view: 'continue', q: '', sort: 'recent', channel: '', group: localStorage.getItem('wl-group') === '1', layout: localStorage.getItem('wl-layout') || 'list',
    records: [], settings: await send({ type: 'settings' }), sel: -1, shown: PAGE, openDetails: new Set(),
    // Completed = one timeline: finished library videos + watch history (Takeout + this browser)
    histSrc: localStorage.getItem('wl-hist-src') || 'all',
    historyEvents: null, historyRows: [],
    len: '', tag: '', added: '', selecting: false, selected: new Set(), openSeries: new Set(), stackOf: new Map(), stackChild: new Set(), stackGroupById: new Map(), series: null, seriesOv: {},
    historyLoadedAt: 0, lastList: [], lastSelId: null, bulkPrompt: null,
  };
  const F = WL.filter;
  const isPage = () => state.view === 'settings' || state.view === 'insights' || state.view === 'usage';
  const curFilter = () => ({ q: state.q, channel: state.channel, len: state.len, tag: state.tag, added: state.added });
  const main = document.getElementById('main');
  const tabs = [...document.querySelectorAll('.tabs button')];

  feature(isSidebar ? 'sidebar' : 'library_page', 'exposed');

  // ---------- data ----------
  async function load() {
    const [recs, ov] = await Promise.all([send({ type: 'list' }), send({ type: 'seriesState' })]);
    state.records = recs; state.seriesOv = ov || {};
    state.series = WL.series.build(state.records, state.seriesOv);
    state.nextInSeries = WL.series.nextInSeriesFn(state.series, state.records);
    rebuildHistory();
  }

  // ---------- series stacks (spec 11.6) ----------
  /** One stack per series in Continue / Queued: the first part in series order leads, the rest fold under it. */
  function stackSeries(list) {
    const S = state.series;
    state.stackOf = new Map(); state.stackChild = new Set(); state.stackGroupById = new Map();
    if (!S || !S.groups.length) return list;
    const groups = new Map(S.groups.map((g) => [g.key, g]));
    const inList = new Map(list.map((r) => [r.id, r]));
    const out = [], placed = new Set();
    for (const r of list) {
      const k = S.byId.get(r.id);
      if (!k) { out.push(r); continue; }
      if (placed.has(k)) continue;
      placed.add(k);
      const g = groups.get(k);
      const members = g.ids.map((id) => inList.get(id)).filter(Boolean);
      if (members.length < 2) { out.push(r); continue; }
      state.stackOf.set(members[0].id, { g, members });
      for (const m of members) state.stackGroupById.set(m.id, g);
      out.push(members[0]);
      if (state.openSeries.has(k)) for (const m of members.slice(1)) { state.stackChild.add(m.id); out.push(m); }
    }
    return out;
  }
  function seriesHeader(info) {
    const { g, members } = info;
    const recById = new Map(state.records.map((r) => [r.id, r]));
    const p = WL.series.progress(g, recById);
    const open = state.openSeries.has(g.key);
    if (!state.seriesExposed) { state.seriesExposed = true; feature('series_stack', 'exposed'); }
    const edit = (op, fid, extra) => async () => { feature(fid, 'used', { op }); await send(Object.assign({ type: 'seriesEdit', op, key: g.key, surface: SURFACE }, extra || {})); await load(); render(); };
    const h = el('div', { class: 'series-h' + (g.confidence === 'suggested' ? ' suggested' : ''), title: 'Drop a video here to add it to this series' },
      el('span', { class: 'series-t', text: `${g.confidence === 'suggested' ? 'Looks like a series' : 'Series'} · ${g.title}` }),
      el('span', { class: 'small', text: `${p.done} of ${p.total} watched${g.channel ? ' · ' + g.channel : ''}` }),
      members.length > 1 ? el('button', { class: 'link', text: open ? 'Hide parts' : `Show ${members.length - 1} more part${members.length > 2 ? 's' : ''}`, 'aria-expanded': String(open),
        onclick: () => { if (open) state.openSeries.delete(g.key); else { state.openSeries.add(g.key); feature('series_stack', 'used'); } render(); } }) : null,
      g.confidence === 'suggested' ? el('button', { class: 'link', text: 'Yes, a series', onclick: edit('confirm', 'series_confirm') }) : null,
      el('button', { class: 'link', text: 'Not a series', onclick: edit('reject', 'series_reject') }),
      addRestButton(g));
    dropTarget(h, (id) => dropOnSeries(id, g, null));
    return h;
  }

  /** "Part 2 of 5" on the thumbnail of a video shown inside its series box. */
  function partBadge(node, g, id) {
    const thumb = node.querySelector('.thumb');
    const n = g.ids.indexOf(id);
    if (thumb && n >= 0) thumb.append(el('span', { class: 'part-n', text: `Part ${n + 1} of ${g.ids.length}` }));
  }

  /** "Add the rest of this series": parts linked from members' descriptions that aren't saved yet. */
  function addRestButton(g) {
    if (!g.missing || !g.missing.length) return null;
    feature('series_add_rest', 'exposed');
    const n = g.missing.length;
    const b = el('button', { class: 'link', text: `Add ${n} missing part${n > 1 ? 's' : ''}…`, title: 'Linked from the descriptions of this series' });
    b.addEventListener('click', () => {
      const host = b.closest('.series-h, dd');
      if (host.nextElementSibling && host.nextElementSibling.classList.contains('add-rest')) { host.nextElementSibling.remove(); return; }
      host.after(addRestPanel(g));
    });
    return b;
  }
  function addRestPanel(g) {
    const box = el('div', { class: 'add-rest' }, el('p', { class: 'small', text: 'Looking up titles…' }));
    send({ type: 'peekTitles', ids: g.missing.map((m) => m.id) }).then((info) => {
      const byId = new Map((info || []).map((x) => [x.id, x]));
      box.textContent = '';
      box.append(el('p', { class: 'small', text: `Linked from this series' descriptions. They'll be added to the library and to “${g.title}”.` }));
      const boxes = g.missing.map((m) => {
        const i = byId.get(m.id) || {};
        const cb = el('input', { type: 'checkbox' });
        cb.checked = !i.gone; cb.disabled = !!i.gone;
        box.append(el('label', { class: 'add-rest-row' }, cb, el('span', {},
          el('span', { class: 't', text: i.title || m.id }),
          el('span', { class: 'small', text: [m.label, i.channel, i.gone ? 'no longer available' : null].filter(Boolean).join(' · ') }))));
        return { m, cb };
      });
      const go = el('button', { class: 'btn primary', text: 'Add selected' });
      go.addEventListener('click', async () => {
        const pick = boxes.filter((x) => x.cb.checked).map((x) => x.m);
        if (!pick.length) return;
        go.disabled = true;
        feature('series_add_rest', 'used', { n: pick.length });
        for (const m of pick) {
          await send({ type: 'add', id: m.id, source: 'series', surface: SURFACE, context: { series: g.title } });
          await send({ type: 'seriesEdit', op: 'add', key: g.key, id: m.id, via: 'missing', surface: SURFACE });
        }
        await load(); render();
      });
      box.append(el('div', { class: 'row' }, go, el('button', { class: 'link', text: 'Cancel', onclick: () => box.remove() })));
    });
    return box;
  }

  // ---------- drag and drop: reorder a series, or drag a video into one ----------
  let dragId = null;
  function draggable(node, r) {
    if (state.selecting || isHist(r)) return;
    node.draggable = true;
    node.addEventListener('dragstart', (e) => { dragId = r.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', r.url || r.id); node.classList.add('dragging'); });
    node.addEventListener('dragend', () => { dragId = null; node.classList.remove('dragging'); main.querySelectorAll('.drop-on').forEach((x) => x.classList.remove('drop-on')); });
    const S = state.series, k = S && S.byId.get(r.id);
    if (k) dropTarget(node, (id) => dropOnSeries(id, S.groups.find((g) => g.key === k), r.id));
  }
  function dropTarget(node, onDrop) {
    node.addEventListener('dragover', (e) => { if (dragId) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; node.classList.add('drop-on'); } });
    node.addEventListener('dragleave', () => node.classList.remove('drop-on'));
    node.addEventListener('drop', (e) => { e.preventDefault(); node.classList.remove('drop-on'); const id = dragId; dragId = null; if (id) onDrop(id); });
  }
  /** Dropped `id` on series `g`: before `beforeId` (an item) or at the end (the header). */
  async function dropOnSeries(id, g, beforeId) {
    if (!g || id === beforeId) return;
    const ids = g.ids.filter((x) => x !== id);
    const at = beforeId ? ids.indexOf(beforeId) : ids.length;
    ids.splice(at < 0 ? ids.length : at, 0, id);
    if (g.ids.includes(id)) {
      feature('series_reorder', 'used', { via: 'drag' });
      await send({ type: 'seriesEdit', op: 'order', key: g.key, ids, surface: SURFACE });
    } else {
      feature('series_drag_in', 'used');
      await send({ type: 'seriesEdit', op: 'add', key: g.key, id, ids, via: 'drag', surface: SURFACE });
    }
    state.openSeries.add(g.key);
    await load(); render();
  }
  function seriesRow(r) {
    const S = state.series;
    const k = S && S.byId.get(r.id);
    if (!k) return null;
    const g = S.groups.find((x) => x.key === k);
    const i = g.ids.indexOf(r.id);
    const move = (d) => async () => {
      const ids = g.ids.slice(); const j = i + d;
      if (j < 0 || j >= ids.length) return;
      [ids[i], ids[j]] = [ids[j], ids[i]];
      feature('series_reorder', 'used');
      await send({ type: 'seriesEdit', op: 'order', key: k, ids, surface: SURFACE }); await load(); render();
    };
    return el('span', {}, `${g.title} · part ${i + 1} of ${g.ids.length}${g.confidence === 'suggested' ? ' (suggested)' : ''} `,
      el('button', { class: 'link', text: 'Earlier', disabled: i === 0, onclick: move(-1) }), ' ',
      el('button', { class: 'link', text: 'Later', disabled: i === g.ids.length - 1, onclick: move(1) }), ' ',
      el('button', { class: 'link', text: 'Not part of this series', onclick: async () => { feature('series_remove', 'used'); await send({ type: 'seriesEdit', op: 'remove', id: r.id, surface: SURFACE }); await load(); render(); } }),
      g.missing && g.missing.length ? ' ' : null, addRestButton(g));
  }

  /** Watch history straight from the log (read-only here; the library stays small). */
  async function loadHistory(force) {
    if (!force && state.historyEvents && Date.now() - state.historyLoadedAt < 30000) return;
    await send({ type: 'flushLog' });
    const [imported, local] = await Promise.all([WL.db.eventsByType('historical_watch'), WL.db.eventsByType('watch_summary')]);
    state.historyEvents = imported.concat(local);
    state.historyLoadedAt = Date.now();
    rebuildHistory();
  }
  function rebuildHistory() {
    if (!state.historyEvents) return;
    state.historyRows = WL.history.aggregate(state.historyEvents, { excludeIds: new Set(state.records.map((r) => r.id)) });
    for (const r of state.historyRows) if (!r.title) applyLookedUp(r);
  }

  // Titles for history rows that were logged without one (older builds missed it), looked up on display.
  const looked = new Map();   // id -> { title, channel, gone } once looked up
  const lookQueue = new Set();
  let lookTimer = null;
  function applyLookedUp(r) {
    const t = looked.get(r.id);
    if (!t) return false;
    if (t.title) r.title = t.title;
    if (t.channel && !r.channel) r.channel = t.channel;
    return true;
  }
  function queueTitle(id) {
    if (looked.has(id)) return;
    lookQueue.add(id);
    if (!lookTimer) lookTimer = setTimeout(lookUpTitles, 200);
  }
  async function lookUpTitles() {
    lookTimer = null;
    const ids = [...lookQueue].slice(0, 20);
    ids.forEach((id) => lookQueue.delete(id));
    let res = [];
    try { res = await send({ type: 'peekTitles', ids }); } catch (e) { res = []; }
    for (const x of res || []) {
      if (!x || (!x.title && !x.gone)) continue; // network error: try again next render
      looked.set(x.id, { title: x.title, channel: x.channel || null, gone: !!x.gone });
      for (const r of state.historyRows) if (r.id === x.id) applyLookedUp(r);
      for (const node of document.querySelectorAll(`.item.hist[data-id="${CSS.escape(x.id)}"]`)) {
        const t = node.querySelector('.t');
        if (t) t.textContent = x.title || 'Deleted or private video';
        const meta = node.querySelector('.meta');
        if (meta && x.channel && !meta.dataset.channel) { meta.textContent = x.channel + ' · ' + meta.textContent; meta.dataset.channel = '1'; }
      }
    }
    if (lookQueue.size) lookTimer = setTimeout(lookUpTitles, 200);
  }
  const isHist = (r) => r.kind === 'history';
  const doneTs = (r) => (isHist(r) ? r.lastTs : r.completedAt || r.lastWatchedAt || r.addedAt);

  function filtered() {
    const v = VIEWS[state.view];
    let list = state.records.filter((r) => r.status === v.status);
    if (state.view === 'completed') {
      if (state.histSrc === 'history') list = [];
      if (state.histSrc !== 'library') list = list.concat(state.historyRows.map((h) => Object.assign({ kind: 'history' }, h)));
    }
    const f = curFilter();
    if (F.isActive(f)) { const now = Date.now(); list = list.filter((r) => F.matches(r, f, now)); }
    const cats = state.settings.sbCategories;
    const rem = (r) => { const x = model.remaining(r, cats); return x == null ? Infinity : x; };
    const by = {
      recent: (a, b) => (b.lastWatchedAt || b.completedAt || b.addedAt) - (a.lastWatchedAt || a.completedAt || a.addedAt),
      added: (a, b) => b.addedAt - a.addedAt,
      oldest: (a, b) => a.addedAt - b.addedAt,
      length: (a, b) => (a.durationSec || Infinity) - (b.durationSec || Infinity),
      length_desc: (a, b) => (b.durationSec || 0) - (a.durationSec || 0),
      remaining: (a, b) => rem(a) - rem(b),
      channel: (a, b) => (a.channel || '~').localeCompare(b.channel || '~') || b.addedAt - a.addedAt,
      liked: (a, b) => ((b.ryd && b.ryd.ratio) || -1) - ((a.ryd && a.ryd.ratio) || -1) || ((b.ryd && b.ryd.likes) || 0) - ((a.ryd && a.ryd.likes) || 0),
    }[state.sort];
    if (state.view === 'completed') {
      const first = (r) => (isHist(r) ? r.firstTs : r.addedAt);
      const cmp = {
        recent: (a, b) => doneTs(b) - doneTs(a),
        added: (a, b) => first(b) - first(a),
        oldest: (a, b) => first(a) - first(b),
      }[state.sort] || by;
      list.sort(cmp);
    } else list.sort(by);
    if (state.group) {
      // keep the chosen order inside each channel; channels with the most videos first
      const n = {};
      for (const r of list) n[r.channel || ''] = (n[r.channel || ''] || 0) + 1;
      const pos = new Map(list.map((r, i) => [r, i]));
      list.sort((a, b) => (n[b.channel || ''] - n[a.channel || '']) || (a.channel || '~').localeCompare(b.channel || '~') || pos.get(a) - pos.get(b));
    }
    state.stackOf = new Map(); state.stackChild = new Set(); state.stackGroupById = new Map();
    if ((state.view === 'queued' || state.view === 'continue') && !state.q) list = stackSeries(list);
    return list;
  }

  // ---------- rendering ----------
  /** Channel filter options for the current view, most videos first. */
  function renderChannels() {
    const sel = document.getElementById('channel');
    const v = VIEWS[state.view];
    const n = {};
    for (const r of state.records) if (!v || r.status === v.status) if (r.channel) n[r.channel] = (n[r.channel] || 0) + 1;
    if (state.view === 'completed' && state.histSrc !== 'library') for (const h of state.historyRows) if (h.channel) n[h.channel] = (n[h.channel] || 0) + 1;
    const names = Object.keys(n).sort((a, b) => n[b] - n[a] || a.localeCompare(b));
    if (state.channel && !n[state.channel]) names.unshift(state.channel);
    sel.textContent = '';
    sel.append(el('option', { value: '', text: 'All channels' }), ...names.map((c) => el('option', { value: c, text: `${c} (${n[c] || 0})` })));
    sel.value = state.channel;
  }

  function renderCounts() {
    const c = { continue: 0, queued: 0, completed: 0, archived: 0 };
    for (const r of state.records) {
      if (r.status === 'in_progress') c.continue++; else if (c[r.status] != null) c[r.status]++;
    }
    if (state.histSrc !== 'library') c.completed += state.historyRows.length;
    for (const t of tabs) { const n = t.querySelector('.n'); if (n) n.textContent = c[t.dataset.view] ? String(c[t.dataset.view]) : ''; }
  }

  function renderStats() {
    const s = document.getElementById('stats');
    const queuedSec = state.records.filter((r) => r.status === 'queued' || r.status === 'in_progress').reduce((a, r) => a + (model.remaining(r, state.settings.sbCategories) || 0), 0);
    const weekAgo = Date.now() - 7 * 86400000;
    const doneWeek = state.records.filter((r) => r.completedAt && r.completedAt > weekAgo).length;
    const done = state.records.filter((r) => r.status === 'completed').length;
    s.textContent = '';
    s.append(el('div', { text: `${queuedSec ? format.human(queuedSec) : '0 min'} queued` }), el('div', { text: `${done} watched · ${doneWeek} this week` }));
  }

  function itemNode(r, i) {
    const pct = model.progressPct(r);
    const img = el('img', { alt: '', loading: 'lazy' });
    thumbSrc(r.id).then((s) => { img.src = s; });
    const unavailable = r.availability && r.availability.state === 'unavailable';
    const thumb = el('a', { class: 'thumb', href: r.url, title: 'Play', onclick: (e) => { e.preventDefault(); play(r); } },
      img, r.durationSec ? el('span', { class: 'dur', text: format.clock(r.durationSec) }) : null,
      pct > 0 && pct < 100 ? el('span', { class: 'prog' }, el('i', { style: `width:${pct}%` })) : null);
    const t = title(r, state.settings);
    const orig = r.originalTitle && r.originalTitle !== t ? 'Original title: ' + r.originalTitle : (r.originalTitle || '');
    const metaBits = [r.channel, durationText(r, state.settings), remainingText(r, state.settings)].filter(Boolean);
    if (r.status === 'completed' && r.completedAt) metaBits.push((r.completedElsewhere ? 'watched elsewhere, ' : 'finished ') + format.dateShort(r.completedAt));
    if (r.status === 'archived' && r.archivedAt) metaBits.push('archived ' + format.dateShort(r.archivedAt));
    if (unavailable) metaBits.push('unavailable (' + (r.availability.reason || 'unknown') + ')');
    const fade = model.fadingInDays(r, state.settings);
    if (fade) metaBits.push(`fading to archive in ${fade} day${fade > 1 ? 's' : ''}`);
    const body = el('div', {},
      el('div', { class: 't', title: orig, text: t, onclick: () => toggleDetails(r.id) }),
      el('div', { class: 'meta', text: metaBits.join(' · ') }),
      el('div', { class: 'ctx', text: contextLine(r) }));
    const acts = el('div', { class: 'acts' });
    const act = (label, glyph, fn) => acts.append(el('button', { class: 'icon-btn', title: label, 'aria-label': label, text: glyph, onclick: fn }));
    act('Play', '▶', () => play(r));
    if (r.status !== 'completed') act('Mark complete', '✓', () => setStatus(r, 'complete', 'item_complete'));
    else act('Mark not watched', '↩', () => setStatus(r, 'uncomplete', 'item_complete'));
    if (r.positionSec > 0 && r.status !== 'completed') act('Reset progress', '↺', () => setStatus(r, 'reset', 'item_reset'));
    if (r.status === 'queued' || r.status === 'in_progress') act('Archive', '⊟', () => setStatus(r, 'archive', 'item_archive'));
    if (r.status === 'archived') act('Restore', '⤴', () => setStatus(r, 'restore', 'item_archive'));
    act('Details', 'ⓘ', () => toggleDetails(r.id));
    act('Remove from library', '✕', () => removeItem(r));
    const node = el('div', { class: 'item' + (unavailable ? ' unavailable' : '') + (i === state.sel ? ' sel' : '') + (state.selected.has(r.id) ? ' picked' : ''), 'data-id': r.id }, thumb, body, acts);
    if (state.selecting) {
      const cb = el('input', { type: 'checkbox', class: 'sel-cb', 'aria-label': 'Select' });
      cb.checked = state.selected.has(r.id);
      cb.addEventListener('click', (e) => { toggleSel(r.id, cb.checked, e.shiftKey); });
      node.prepend(cb); node.classList.add('selecting');
    }
    if (state.openDetails.has(r.id)) node.append(detailsNode(r));
    return node;
  }

  function titleFor(h) {
    if (h.title) return h.title;
    const t = looked.get(h.id);
    if (t) return t.title || 'Deleted or private video';
    queueTitle(h.id);
    return 'Loading title…';
  }

  /** A watch-history row in Completed (not a library record). */
  function historyNode(h, i) {
    const img = el('img', { alt: '', loading: 'lazy' });
    thumbSrc(h.id).then((s) => { img.src = s; });
    const url = 'https://www.youtube.com/watch?v=' + h.id;
    const thumb = el('a', { class: 'thumb', href: url, title: 'Play', onclick: (e) => { e.preventDefault(); play(h); } },
      img, h.durationSec ? el('span', { class: 'dur', text: format.clock(h.durationSec) }) : null);
    const where = h.here && h.elsewhere ? 'here and on YouTube' : h.here ? 'in this browser' : 'YouTube history (any device)';
    const bits = [h.channel, `watched ${format.dateShort(h.lastTs)}${h.count > 1 ? ` · ${h.count}×` : ''}`, where];
    if (h.here && h.playedSec) bits.push(`played ${format.human(h.playedSec)}`);
    const addBtn = el('button', { class: 'icon-btn', title: 'Add to library (to watch again)', 'aria-label': 'Add to library', text: '+' });
    addBtn.addEventListener('click', async () => { addBtn.disabled = true; await addFromHistory(h); addBtn.textContent = '✓'; addBtn.title = 'Added to library'; });
    const acts = el('div', { class: 'acts' },
      el('button', { class: 'icon-btn', title: 'Play', 'aria-label': 'Play', text: '▶', onclick: () => play(h) }), addBtn);
    return el('div', { class: 'item hist' + (i === state.sel ? ' sel' : ''), 'data-id': h.id }, thumb,
      el('div', {},
        el('div', { class: 't', text: titleFor(h) }),
        el('div', { class: 'meta', text: bits.filter(Boolean).join(' · '), 'data-channel': h.channel ? '1' : '' })),
      acts);
  }

  function historyBar() {
    const chip = (v, label) => el('button', { class: 'chip', 'aria-pressed': String(state.histSrc === v), text: label, onclick: () => {
      state.histSrc = v; localStorage.setItem('wl-hist-src', v); state.shown = PAGE; state.sel = -1; feature('completed_history', 'used', { src: v }); render();
    } });
    const n = state.historyRows.length;
    return el('div', { class: 'row hist-bar small' }, chip('all', 'Everything'), chip('library', 'Finished in library'), chip('history', 'Watch history'),
      el('span', { text: n ? `${n.toLocaleString()} videos from watch history` : 'No watch history yet: import Google Takeout in Settings → Data' }));
  }

  async function addFromHistory(h) {
    feature('history_add', 'used');
    await send({ type: 'add', id: h.id, source: 'history', surface: SURFACE, page: { domTitle: h.title || null, domChannel: h.channel || null }, context: { fromHistory: true } });
  }

  function detailsNode(r) {
    const s = r.snapshot || {};
    const dl = el('dl', {});
    const row = (k, v) => { if (v != null && v !== '' && !(Array.isArray(v) && !v.length)) dl.append(el('dt', { text: k }), el('dd', {}, v)); };
    row('Saved', contextLine(r));
    row('Original title', r.originalTitle);
    if (r.dearrowTitle) row('DeArrow title', r.dearrowTitle);
    row('Channel', r.channelUrl ? el('a', { href: r.channelUrl, target: '_blank', rel: 'noreferrer', text: r.channel || r.channelUrl }) : r.channel);
    row('Uploaded', r.uploadDate ? String(r.uploadDate).slice(0, 10) : null);
    const we = r.watchedElsewhere;
    if (we && we.count) row('YouTube history', `${we.count} watch${we.count > 1 ? 'es' : ''} recorded by YouTube (any device) · first ${format.dateShort(we.firstTs)} · last ${format.dateShort(we.lastTs)}`);
    if (r.ryd && r.ryd.likes != null) row('Votes', `👍 ${r.ryd.likes.toLocaleString()} · 👎 ${r.ryd.dislikes.toLocaleString()}${r.ryd.ratio != null ? ` (${Math.round(r.ryd.ratio * 100)}% liked)` : ''} · Return YouTube Dislike, ${format.dateShort(r.ryd.fetchedAt)}`);
    if (r.availability && r.availability.checkedAt) row('Availability', r.availability.state === 'unavailable' ? `unavailable (${r.availability.reason || 'unknown'}) since ${format.dateShort(r.availability.since || r.availability.checkedAt)}` : `available, checked ${format.dateShort(r.availability.checkedAt)}`);
    row('Series', seriesRow(r));
    row('Position', r.positionSec ? `${format.clock(r.positionSec)} of ${format.clock(r.durationSec)} · watched ${format.human(r.watchedSec)}` : null);
    if (r.sponsor && r.sponsor.segments && r.sponsor.segments.length) {
      row('SponsorBlock', `${r.sponsor.segments.length} segment(s) · ${format.human(WL.sponsor.effectiveDuration(r.durationSec, r.sponsor.segments, state.settings.sbCategories))} without skipped categories`);
    }
    if (r.chapters && r.chapters.length) {
      const cp = model.chapterProgress(r, state.settings.sbCategories);
      const strip = el('div', { class: 'chapters', title: 'Chapters (filled = watched; click one to play from there)' });
      cp.forEach((c) => {
        const seg = el('button', { class: 'ch' + (c.watched || r.status === 'completed' ? ' w' : '') + (c.skippable ? ' skip' : ''), style: `flex:${Math.max(1, c.endSec - c.startSec)}`,
          title: `${format.clock(c.startSec)} ${c.title}${c.skippable ? ' (mostly skipped segments)' : ''} · ${Math.round(c.fraction * 100)}% watched`, 'aria-label': `Play chapter ${c.index + 1}: ${c.title}` });
        seg.addEventListener('click', () => { feature('chapter_play', 'used'); send({ type: 'open', id: r.id, startSec: c.startSec, surface: SURFACE }); });
        strip.append(seg);
      });
      const done = cp.filter((c) => c.watched).length;
      row('Chapters', el('div', {}, strip, el('div', { class: 'small', text: `${done} of ${cp.length} watched` })));
    }
    const tagSaved = el('span', { class: 'small save-ind' });
    const tagIn = el('input', { type: 'text', class: 'tags-in', value: (r.tags || []).join(', '), placeholder: 'comma-separated, e.g. talks, maths', 'aria-label': 'Tags' });
    let tagTimer = null, lastTagsVal = tagIn.value;
    const saveTags = async () => {
      clearTimeout(tagTimer); tagTimer = null;
      if (tagIn.value === lastTagsVal) return;
      lastTagsVal = tagIn.value;
      feature('item_tags', 'used');
      await send({ type: 'setTags', id: r.id, tags: F.parseTags(tagIn.value), surface: SURFACE });
      tagSaved.textContent = ' Saved';
      setTimeout(() => { if (tagSaved.textContent === ' Saved') tagSaved.textContent = ''; }, 1500);
    };
    tagIn.addEventListener('input', () => { clearTimeout(tagTimer); tagTimer = setTimeout(saveTags, 500); });
    tagIn.addEventListener('change', saveTags);
    dl.append(el('dt', { text: 'Tags' }), el('dd', {}, tagIn, tagSaved));
    const noteSaved = el('span', { class: 'small save-ind' });
    const note = el('textarea', { class: 'note-in', rows: '2', placeholder: 'Optional note (searchable)', 'aria-label': 'Note' });
    note.value = r.note || '';
    let noteTimer = null, lastNoteVal = note.value;
    const saveNote = async () => {
      clearTimeout(noteTimer); noteTimer = null;
      if (note.value === lastNoteVal) return;
      lastNoteVal = note.value;
      feature('item_note', 'used');
      await send({ type: 'setNote', id: r.id, note: note.value, surface: SURFACE });
      noteSaved.textContent = ' Saved';
      setTimeout(() => { if (noteSaved.textContent === ' Saved') noteSaved.textContent = ''; }, 1500);
    };
    note.addEventListener('input', () => { clearTimeout(noteTimer); noteTimer = setTimeout(saveNote, 500); });
    note.addEventListener('change', saveNote);
    dl.append(el('dt', { text: 'Note' }), el('dd', {}, note, noteSaved));
    if (s.viewCount != null) row('Views at save', Number(s.viewCount).toLocaleString());
    if (s.description) row('Description', el('div', { class: 'desc', text: s.description }));
    if (r.availability && r.availability.state === 'unavailable') {
      const q = encodeURIComponent([r.originalTitle || s.originalTitle || r.domTitle, r.channel].filter(Boolean).join(' '));
      row('Find it', el('span', {},
        el('a', { href: `https://web.archive.org/web/*/youtube.com/watch?v=${r.id}`, target: '_blank', rel: 'noreferrer', text: 'Wayback Machine' }), ' · ',
        el('a', { href: `https://www.youtube.com/results?search_query=${q}`, target: '_blank', rel: 'noreferrer', text: 'Search YouTube' }), ' · ',
        el('a', { href: `https://filmot.com/video/${r.id}`, target: '_blank', rel: 'noreferrer', text: 'Filmot' })));
    }
    if (r.remote && r.remote.pct != null) row('Other devices', `${r.remote.pct}% watched per YouTube` + (r.remote.day ? `, ${format.dateShort(r.remote.day)}` : '') + (r.remote.source === 'thumbnail' ? ' (progress bar)' : ''));
    row('Video ID', r.id);
    return el('div', { class: 'details' }, dl);
  }

  // ---------- YouTube history sync notices (bg/ytsync.js) ----------
  async function loadSync() { state.sync = await send({ type: 'ytSyncStatus' }).catch(() => null); }
  function syncBanner() {
    const st = state.sync;
    if (!st || !st.enabled) return null;
    const box = (cls, text, ...buttons) => el('div', { class: 'sync-note ' + cls }, el('span', { text }), ...buttons);
    const btn = (text, fn) => el('button', { class: 'btn small', text, onclick: fn });
    const res = st.result || {};
    const out = [];
    const recent = Date.now() - (res.at || 0) < 3 * 86400000;
    if (res.state === 'other_account') {
      out.push(box('warn', 'A different YouTube account is signed in than the one Pocketwatch syncs history from.',
        btn('Sync this account instead', async () => { await send({ type: 'ytSync', adoptAccount: true }); await loadSync(); await load(); render(); })));
    } else if (res.state === 'signed_out' && recent) out.push(box('warn', 'Couldn\'t sync from YouTube history: this Firefox isn\'t signed in to YouTube.'));
    else if (res.state === 'consent' && recent) out.push(box('warn', 'Couldn\'t sync from YouTube history: YouTube is asking about cookies. Open YouTube once and answer its prompt.'));
    else if (res.state === 'parse_failed' && recent) out.push(box('warn', 'Couldn\'t read your YouTube history page (YouTube may have changed it). Progress bars on thumbnails still sync.'));
    if (st.changes && Date.now() - (st.changesAt || 0) < 3 * 86400000) {
      feature('youtube_sync', 'exposed');
      out.push(box('', `From your YouTube history: ${st.changes} video${st.changes > 1 ? 's' : ''} updated from another device.`,
        btn('Undo', async () => { feature('youtube_sync_undo', 'used'); await send({ type: 'ytSyncUndo' }); await loadSync(); await load(); render(); }),
        btn('OK', async () => { await send({ type: 'ytSyncDismiss' }); await loadSync(); render(); })));
    }
    if (st.gapSince) {
      out.push(box('', `You watched more elsewhere than one page of YouTube history shows. Open your YouTube history and scroll back to ${format.dateShort(st.gapSince)}; Pocketwatch reads it as you scroll.`,
        btn('Open YouTube history', () => browser.tabs.create({ url: 'https://www.youtube.com/feed/history' }))));
    }
    if (!out.length) return null;
    return out.length === 1 ? out[0] : el('div', {}, ...out);
  }

  function render() {
    const t0 = performance.now();
    tabs.forEach((t) => t.setAttribute('aria-selected', String(t.dataset.view === state.view)));
    renderCounts();
    renderStats();
    renderChannels();
    renderFilters();
    renderPick();
    renderBulk();
    if (state.view === 'settings') { main.className = ''; SettingsView.render(main, state.settings, async () => { state.settings = await send({ type: 'settings' }); }); return; }
    if (state.view === 'insights' || state.view === 'usage') {
      main.className = '';
      if (main.dataset.drawn !== state.view) { main.dataset.drawn = state.view; (state.view === 'insights' ? InsightsView.renderInsights : InsightsView.renderUsage)(main); }
      return;
    }
    delete main.dataset.drawn;
    document.getElementById('layout').textContent = state.layout === 'grid' ? 'List' : 'Grid';
    main.className = state.layout === 'grid' && !isSidebar ? 'grid' : '';
    const list = filtered();
    state.lastList = list;
    main.textContent = '';
    const sb = syncBanner(); if (sb) main.append(sb);
    if (state.view === 'completed') { main.append(historyBar()); feature('completed_history', 'exposed'); }
    if (!list.length) {
      const e = VIEWS[state.view].empty;
      const filtering = F.isActive(curFilter());
      main.append(el('p', { class: 'empty', text: filtering ? 'No matches.' : (typeof e === 'function' ? e() : e) }));
      if (filtering) main.append(el('button', { class: 'btn', text: 'Clear filters', onclick: clearFilters }));
      if (state.q) log('friction', { kind: 'search_no_results', featureId: 'library_search', length: state.q.length });
      return;
    }
    if (state.sel >= list.length) state.sel = list.length - 1;
    const wrap = el('div', { class: 'items' });
    let lastCh = null;
    let box = null; // the open series box that following parts go into
    const counts = {};
    if (state.group) for (const r of list) counts[r.channel || ''] = (counts[r.channel || ''] || 0) + 1;
    list.slice(0, state.shown).forEach((r, i) => {
      if (state.group && (r.channel || '') !== lastCh) {
        lastCh = r.channel || '';
        const secs = list.filter((x) => (x.channel || '') === lastCh && !isHist(x)).reduce((a, x) => a + (model.remaining(x, state.settings.sbCategories) || 0), 0);
        box = null;
        wrap.append(el('h3', { class: 'group-h' }, lastCh || 'Unknown channel', el('span', { class: 'small', text: `${counts[lastCh]} · ${format.human(secs)}` })));
      }
      const node = isHist(r) ? historyNode(r, i) : itemNode(r, i);
      if (state.view !== 'completed') draggable(node, r);
      if (state.stackOf.has(r.id)) {
        // a series is one box: its header, then its parts (just the first while folded)
        const info = state.stackOf.get(r.id);
        const open = state.openSeries.has(info.g.key);
        box = el('div', { class: 'series-box' + (open ? ' open' : '') + (info.g.confidence === 'suggested' ? ' suggested' : '') });
        const parts = el('div', { class: 'series-parts' });
        box.append(seriesHeader(info), parts);
        node.classList.add('series-lead');
        partBadge(node, info.g, r.id);
        parts.append(node);
        wrap.append(box);
        return;
      }
      if (state.stackChild.has(r.id) && box) {
        node.classList.add('in-series');
        const g = state.stackGroupById.get(r.id);
        if (g) partBadge(node, g, r.id);
        box.lastElementChild.append(node);
        return;
      }
      box = null;
      wrap.append(node);
    });
    main.append(wrap);
    if (list.length > state.shown) main.append(el('button', { class: 'btn more', text: `Show more (${list.length - state.shown})`, onclick: () => { state.shown += PAGE; render(); } }));
    log('timing', { name: 'library_render', ms: Math.round(performance.now() - t0), n: Math.min(list.length, state.shown), total: state.records.length });
  }

  function renderFilters() {
    const lenSel = document.getElementById('len'), tagSel = document.getElementById('tag'), addSel = document.getElementById('added');
    if (lenSel.options.length === 1) {
      for (const k in F.LENGTHS) lenSel.append(el('option', { value: k, text: F.LENGTHS[k].label }));
      for (const k in F.ADDED) addSel.append(el('option', { value: k, text: F.ADDED[k].label }));
    }
    const tags = F.allTags(state.records);
    tagSel.hidden = !tags.length && !state.tag;
    tagSel.textContent = '';
    tagSel.append(el('option', { value: '', text: 'All tags' }), ...tags.map((t) => el('option', { value: t.tag, text: `${t.tag} (${t.count})` })));
    if (state.tag && !tags.some((t) => t.tag === state.tag)) tagSel.append(el('option', { value: state.tag, text: state.tag }));
    tagSel.value = state.tag; lenSel.value = state.len; addSel.value = state.added;
  }
  function clearFilters() {
    state.q = ''; q.value = ''; state.channel = ''; state.len = ''; state.tag = ''; state.added = ''; state.shown = PAGE;
    render();
  }

  // picking: time-fit and Surprise me over the active lists (current filter if any)
  const pickSlot = document.getElementById('pick-slot');
  let pickBuilt = false;
  function renderPick() {
    const show = state.view === 'continue' || state.view === 'queued';
    pickSlot.hidden = !show;
    if (show && !pickBuilt) {
      pickBuilt = true;
      UI.pickPanel(pickSlot, {
        getRecords: () => state.records, getSettings: () => state.settings, limit: isSidebar ? 3 : 5,
        nextInSeries: (r) => (state.nextInSeries ? state.nextInSeries(r) : true),
        getSeries: () => state.series,
        getFilter: () => { const f = curFilter(); return F.isActive(f) ? { fn: (r) => F.matches(r, f), desc: F.describe(f) } : null; },
      });
    }
  }

  // bulk selection
  const bulkBar = document.getElementById('bulk');
  function toggleSel(id, on, shift) {
    if (on == null) on = !state.selected.has(id);
    if (shift && state.lastSelId && state.lastSelId !== id) {
      const shown = state.lastList.slice(0, state.shown).filter((r) => !isHist(r));
      const a = shown.findIndex((r) => r.id === state.lastSelId);
      const b = shown.findIndex((r) => r.id === id);
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a];
        for (let i = lo; i <= hi; i++) {
          const rid = shown[i].id;
          if (on) state.selected.add(rid); else state.selected.delete(rid);
          const n = main.querySelector(`.item[data-id="${CSS.escape(rid)}"]`);
          if (n) { n.classList.toggle('picked', on); const cb = n.querySelector('.sel-cb'); if (cb) cb.checked = on; }
        }
        state.lastSelId = id;
        renderBulk();
        return;
      }
    }
    if (on) state.selected.add(id); else state.selected.delete(id);
    state.lastSelId = id;
    renderBulk();
    const n = main.querySelector(`.item[data-id="${CSS.escape(id)}"]`);
    if (n) { n.classList.toggle('picked', on); const cb = n.querySelector('.sel-cb'); if (cb) cb.checked = on; }
  }
  function openBulkPrompt(kind) {
    state.bulkPrompt = kind;
    renderBulk();
    const inp = bulkBar.querySelector('.bulk-prompt-in');
    if (inp) inp.focus();
  }
  function renderBulk() {
    const on = state.selecting && !isPage();
    bulkBar.hidden = !on;
    document.getElementById('select').setAttribute('aria-pressed', String(state.selecting));
    if (!on) { state.bulkPrompt = null; return; }
    const ids = [...state.selected];
    const go = (action, label, extra) => el('button', { class: 'btn', text: label, disabled: !ids.length, onclick: () => doBulk(action, extra) });
    bulkBar.textContent = '';
    if (state.bulkPrompt) {
      const cfg = {
        tag: { placeholder: `Add tags to ${ids.length} video(s), comma-separated`, btn: 'Add tags' },
        untag: { placeholder: `Remove tags from ${ids.length} video(s), comma-separated`, btn: 'Remove tags' },
        make: { placeholder: `Name this series of ${ids.length} videos`, btn: 'Create series' },
      }[state.bulkPrompt];
      const inp = el('input', { type: 'text', class: 'bulk-prompt-in', placeholder: cfg.placeholder, 'aria-label': cfg.placeholder });
      const submit = async () => {
        const val = inp.value.trim();
        const kind = state.bulkPrompt;
        if (!val) return;
        state.bulkPrompt = null;
        if (kind === 'make') {
          const recs = ids.map((id) => state.records.find((r) => r.id === id)).filter(Boolean)
            .sort((a, b) => String(a.uploadDate || '').localeCompare(String(b.uploadDate || '')) || a.addedAt - b.addedAt);
          feature('series_make', 'used', { n: recs.length });
          await send({ type: 'seriesEdit', op: 'make', ids: recs.map((r) => r.id), title: val, surface: SURFACE });
          state.selected.clear(); await load(); render();
        } else {
          const tags = F.parseTags(val);
          if (!tags.length) { renderBulk(); return; }
          await doBulk(kind, tags);
        }
      };
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); submit(); }
        else if (e.key === 'Escape') { e.preventDefault(); state.bulkPrompt = null; renderBulk(); }
      });
      bulkBar.append(inp,
        el('button', { class: 'btn primary', text: cfg.btn, onclick: submit }),
        el('button', { class: 'link', text: 'Cancel', onclick: () => { state.bulkPrompt = null; renderBulk(); } }));
      return;
    }
    bulkBar.append(el('strong', { text: `${ids.length} selected` }),
      el('button', { class: 'link', text: 'Select all shown', onclick: () => { state.lastList.slice(0, state.shown).filter((r) => !isHist(r)).forEach((r) => state.selected.add(r.id)); render(); } }),
      el('button', { class: 'link', text: 'Clear', onclick: () => { state.selected.clear(); state.lastSelId = null; render(); } }),
      state.view !== 'completed' ? go('complete', 'Mark complete') : go('uncomplete', 'Mark not watched'),
      state.view === 'archived' ? go('restore', 'Restore') : state.view !== 'completed' ? go('archive', 'Archive') : null,
      el('button', { class: 'btn', text: 'Tag…', disabled: !ids.length, onclick: () => openBulkPrompt('tag') }),
      el('button', { class: 'btn', text: 'Untag…', disabled: !ids.length, onclick: () => openBulkPrompt('untag') }),
      el('button', { class: 'btn', text: 'Make series…', disabled: ids.length < 2, onclick: () => openBulkPrompt('make') }),
      go('delete', 'Delete…'));
  }
  async function doBulk(action, tags) {
    const ids = [...state.selected];
    if (!ids.length) return;
    if ((action === 'tag' || action === 'untag') && (!tags || !tags.length)) return;
    if (action === 'delete' && !confirm(`Delete ${ids.length} video(s) from the library?\n\nTheir saved progress and context are removed. A backup is taken first (Settings → Data → Backups).`)) return;
    const fid = { complete: 'bulk_complete', uncomplete: 'bulk_complete', archive: 'bulk_archive', restore: 'bulk_restore', delete: 'bulk_delete', tag: 'bulk_tag', untag: 'bulk_tag' }[action];
    feature(fid, 'used', { n: ids.length, action });
    const res = await send({ type: 'bulk', ids, action, tags: tags || null, surface: SURFACE });
    if (action !== 'tag' && action !== 'untag') state.selected.clear();
    await load(); render();
    if (action === 'delete') UI.toast(`Deleted ${res.changed} video${res.changed === 1 ? '' : 's'} (backup saved).`);
    return res;
  }

  // ---------- actions ----------
  async function play(r) {
    feature('item_play', 'used', { status: r.status || 'history' });
    await send({ type: 'open', id: r.id, surface: SURFACE });
  }
  async function setStatus(r, action, fid) {
    feature(fid, 'used', { action });
    await send({ type: 'status', id: r.id, action, source: SURFACE, surface: SURFACE });
    if (action === 'complete') UI.toast('Marked complete', { featureId: fid, undo: () => send({ type: 'status', id: r.id, action: 'uncomplete', source: 'undo', surface: SURFACE }) });
    else if (action === 'archive') UI.toast('Archived', { featureId: fid, undo: () => send({ type: 'status', id: r.id, action: 'restore', source: 'undo', surface: SURFACE }) });
  }
  async function removeItem(r) {
    feature('item_remove', 'used');
    const rec = await send({ type: 'remove', id: r.id, source: SURFACE, surface: SURFACE });
    if (rec) UI.toast(`Removed “${title(r, state.settings)}”`, { featureId: 'item_remove', undo: () => send({ type: 'restore', record: rec, source: 'undo_remove', surface: SURFACE }) });
  }
  function toggleDetails(id) {
    const opening = !state.openDetails.has(id);
    if (opening) { state.openDetails.add(id); feature('item_details', 'used'); }
    else state.openDetails.delete(id);
    const node = main.querySelector(`.item[data-id="${CSS.escape(id)}"]`);
    if (node) {
      const existing = node.querySelector(':scope > .details');
      if (opening && !existing) {
        const r = state.records.find((x) => x.id === id);
        if (r) { node.append(detailsNode(r)); return; }
      } else if (!opening && existing) { existing.remove(); return; }
    }
    render();
  }

  // ---------- controls ----------
  function setView(v) {
    state.view = v; state.sel = -1; state.shown = PAGE; state.selected.clear(); state.lastSelId = null; state.bulkPrompt = null;
    if (v === 'completed') loadHistory().then(() => { if (state.view === 'completed') render(); });
    if (VIEWS[v] && VIEWS[v].feature) feature(VIEWS[v].feature, 'used');
    if (v === 'settings') feature('settings_page', 'used');
    delete main.dataset.drawn;
    history.replaceState(null, '', location.pathname + location.search + '#' + v);
    render();
  }
  tabs.forEach((t) => t.addEventListener('click', () => setView(t.dataset.view)));
  const q = document.getElementById('q');
  let qTimer = null, searchLogged = false;
  q.addEventListener('input', () => {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => {
      state.q = q.value; state.sel = -1; state.shown = PAGE;
      if (isPage()) state.view = 'queued';
      if (!searchLogged && state.q) { searchLogged = true; feature('library_search', 'used'); }
      render();
    }, 150);
  });
  const chSel = document.getElementById('channel');
  chSel.addEventListener('change', () => { state.channel = chSel.value; state.sel = -1; state.shown = PAGE; if (state.channel) feature('library_filter_channel', 'used'); render(); });
  for (const [id, key, fid] of [['len', 'len', 'library_filter_length'], ['tag', 'tag', 'library_filter_tag'], ['added', 'added', 'library_filter_added']]) {
    const s = document.getElementById(id);
    s.addEventListener('change', () => { state[key] = s.value; state.sel = -1; state.shown = PAGE; if (s.value) feature(fid, 'used', { value: id === 'tag' ? undefined : s.value }); render(); });
  }
  document.getElementById('select').addEventListener('click', () => {
    state.selecting = !state.selecting;
    if (!state.selecting) state.selected.clear(); else feature('bulk_select', 'used');
    render();
  });
  const grp = document.getElementById('group');
  grp.checked = state.group;
  grp.addEventListener('change', () => { state.group = grp.checked; localStorage.setItem('wl-group', state.group ? '1' : '0'); feature('group_by_channel', 'used', { on: state.group }); render(); });
  const sortSel = document.getElementById('sort');
  sortSel.value = state.sort;
  sortSel.addEventListener('change', () => { state.sort = sortSel.value; feature('library_sort', 'used', { sort: state.sort }); if (state.sort === 'liked') feature('sort_liked', 'used'); render(); });
  document.getElementById('layout').addEventListener('click', () => {
    state.layout = state.layout === 'grid' ? 'list' : 'grid';
    localStorage.setItem('wl-layout', state.layout);
    feature('library_layout', 'used', { layout: state.layout });
    render();
  });
  const gslot = document.getElementById('gather-slot');
  let gatherBuilt = false;
  document.getElementById('gather-toggle').addEventListener('click', () => {
    if (!gatherBuilt) { UI.gatherPanel(gslot, {}); gatherBuilt = true; }
    gslot.hidden = !gslot.hidden;
  });

  // keyboard: j/k move, Enter plays, / searches, c completes, a archives, x selects
  let kbLogged = false;
  function updateSelection(prev, next) {
    const nodes = main.querySelectorAll('.item');
    if (prev >= 0 && nodes[prev]) nodes[prev].classList.remove('sel');
    if (next >= 0 && nodes[next]) { nodes[next].classList.add('sel'); nodes[next].scrollIntoView({ block: 'nearest' }); }
  }
  document.addEventListener('keydown', (e) => {
    if ((e.target.matches && e.target.matches('input, select, textarea')) || e.ctrlKey || e.metaKey || e.altKey) {
      if (e.key === 'Escape' && e.target === q) q.blur();
      return;
    }
    if (isPage()) return;
    const list = state.lastList.slice(0, state.shown);
    const kb = () => { if (!kbLogged) { kbLogged = true; feature('keyboard_nav', 'used', { key: e.key }); } };
    if (e.key === '/') { e.preventDefault(); kb(); q.focus(); return; }
    if (e.key === 'j' || e.key === 'k') {
      if (!list.length) return;
      kb();
      const prev = state.sel;
      state.sel = Math.max(0, Math.min(list.length - 1, state.sel + (e.key === 'j' ? 1 : -1)));
      updateSelection(prev, state.sel);
    } else if (e.key === 'Enter' && list[state.sel]) { kb(); play(list[state.sel]); }
    else if (e.key === 'c' && list[state.sel] && !isHist(list[state.sel]) && list[state.sel].status !== 'completed') { kb(); setStatus(list[state.sel], 'complete', 'item_complete'); }
    else if (e.key === 'a' && list[state.sel] && !isHist(list[state.sel]) && (list[state.sel].status === 'queued' || list[state.sel].status === 'in_progress')) { kb(); setStatus(list[state.sel], 'archive', 'item_archive'); }
    else if (e.key === 'x' && list[state.sel] && !isHist(list[state.sel])) { kb(); if (!state.selecting) { state.selecting = true; render(); } toggleSel(list[state.sel].id); }
    else if (e.key === 'Escape') {
      if (state.selecting) { state.selecting = false; state.selected.clear(); state.lastSelId = null; state.bulkPrompt = null; render(); }
      else if (state.openDetails.size) { state.openDetails.clear(); main.querySelectorAll('.item > .details').forEach((d) => d.remove()); }
    }
  });

  // live updates (deferred while editing a note/tag field inside #main so typing isn't interrupted)
  let reloadTimer = null, reloadPending = false;
  const editingInMain = () => {
    const a = document.activeElement;
    return a && main.contains(a) && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA');
  };
  async function flushReload() {
    reloadPending = false;
    await load();
    render();
  }
  main.addEventListener('focusout', () => {
    if (reloadPending) setTimeout(() => { if (reloadPending && !editingInMain()) flushReload(); }, 100);
  });
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.settings) state.settings = WL.settings.withDefaults(changes.settings.newValue);
    if (changes.ytSync && !isPage()) loadSync().then(() => { if (VIEWS[state.view] && !editingInMain()) render(); });
    if (Object.keys(changes).some((k) => k.startsWith('v:')) && !isPage()) {
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        if (editingInMain()) { reloadPending = true; return; }
        flushReload();
      }, 300);
    }
  });

  // initial view: #focus=<id> opens that video's details; #<view> restores the tab
  await load();
  const hash = location.hash.slice(1);
  const focus = hash.startsWith('focus=') ? decodeURIComponent(hash.slice(6)) : null;
  if (focus) {
    const r = state.records.find((x) => x.id === focus);
    if (r) { state.view = { in_progress: 'continue', queued: 'queued', completed: 'completed', archived: 'archived' }[r.status]; state.openDetails.add(r.id); }
  } else if (VIEWS[hash] || ['settings', 'insights', 'usage'].includes(hash)) state.view = hash;
  else if (!state.records.some((r) => r.status === 'in_progress')) state.view = 'queued';
  if (state.view === 'completed') await loadHistory();
  await loadSync();
  render();
  send({ type: 'ytSync', trigger: 'ui' }).catch(() => {}); // results arrive through storage.onChanged
  if (!state.historyEvents) setTimeout(() => loadHistory().then(renderCounts), 500); // so the Completed count includes history
  if (focus) { const n = main.querySelector(`.item[data-id="${CSS.escape(focus)}"]`); if (n) n.scrollIntoView({ block: 'center' }); }
  feature('quiet_stats', 'exposed');
  if (VIEWS[state.view] && VIEWS[state.view].feature) feature(VIEWS[state.view].feature, 'exposed');
})();
