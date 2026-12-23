/* Add-to-library icon on every thumbnail, navigation intents, page views, selector health. */
(function (root) {
  const { url: U } = root.WL;
  const { first, closest, SEL } = root.WLSel;
  const C = root.WLC;
  const { onScan, queueScan, takeStats, surfaceOf, cardInfo } = root.WLScan;
  const processed = new WeakMap(); // host -> button
  const buttons = new Set();
  let pageViewStart = Date.now();
  // videos not in the library that the activity log says I've watched: id -> { ts, source, pct } or null
  const hist = new Map();
  const histPending = new Set();
  let histTimer = null;
  let healthTimer = null;

  // icon path data (stroke width, d); built with DOM APIs, no innerHTML
  const ICONS = {
    add: [2.6, 'M12 5v14M5 12h14'],
    saved: [2.6, 'M5 12.5l4.5 4.5L19 7.5'],
    done: [2.3, 'M2.5 12.5l4.5 4.5L16.5 7.5M10 15.5l1.5 1.5L21 7.5'],
    archived: [2, 'M4 7h16v3H4zM6 10v8h12v-8M10 13h4'],
  };
  const NS = 'http://www.w3.org/2000/svg';
  function icon(name) {
    const [w, d] = ICONS[name];
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(NS, 'path');
    for (const [k, v] of [['d', d], ['stroke', 'currentColor'], ['stroke-width', String(w)], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round'], ['fill', 'none']]) path.setAttribute(k, v);
    svg.appendChild(path);
    return svg;
  }

  function currentWatchId() { return C.surface() === 'watch' ? U.videoIdFrom(location.href) : null; }

  function contextFor(el) {
    const ctx = {};
    const wid = currentWatchId();
    if (wid) {
      ctx.fromVideoId = wid;
      const t = root.WLWatch && root.WLWatch.currentTitle();
      if (t) ctx.fromVideoTitle = t;
    }
    if (C.surface() === 'search') {
      ctx.searched = true;
      if (C.getSettings().logSearches) ctx.query = new URL(location.href).searchParams.get('search_query');
    }
    return ctx;
  }

  function render(btn) {
    const id = btn.dataset.vid;
    const st = C.stateOf(id);
    const shows = JSON.stringify([id, st, st ? null : hist.get(id)]);
    if (btn._shows === shows) return; // nothing to redraw (YouTube's page has many of these)
    btn._shows = shows;
    btn.dataset.state = st ? st.status : 'none';
    btn.style.removeProperty('--wl-pct');
    let child;
    const h = !st && hist.get(id);
    if (h) {
      btn.dataset.state = h.partial ? 'partial' : 'watched';
      if (h.partial) {
        child = document.createElement('span'); child.className = 'wl-ring';
        btn.style.setProperty('--wl-pct', String(h.pct));
      } else child = icon('done');
      const when = new Date(h.ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
      const how = root.WL.sources.WATCHED_LABEL[h.source] || '';
      btn.title = `${h.partial ? 'Partly watched' : 'Watched'}${how} · ${when}${h.pct != null && h.pct < 100 ? ` · ${h.pct}%` : ''} · not in library · click to add`;
    } else if (!st) { child = icon('add'); btn.title = 'Add to Watch Library'; }
    else if (st.status === 'completed') { child = icon('done'); btn.title = 'Watched · click for options'; }
    else if (st.status === 'archived') { child = icon('archived'); btn.title = 'Archived · click for options'; }
    else if (st.status === 'in_progress') {
      child = document.createElement('span'); child.className = 'wl-ring';
      btn.style.setProperty('--wl-pct', String(st.pct || 0));
      btn.title = `In progress · ${st.pct || 0}%${C.chapterStrip(st)} · click for options`;
    } else { child = icon('saved'); btn.title = 'In Watch Library · click for options'; }
    btn.replaceChildren(child);
    btn.setAttribute('aria-label', btn.title);
  }

  function swallow(ev) { ev.stopPropagation(); ev.stopImmediatePropagation(); if (ev.type !== 'pointerdown') ev.preventDefault(); }

  // YouTube sometimes rewrites a card's class attribute, dropping these; scan() puts them back
  function markHost(host) {
    if (host.classList.contains('wl-host')) return;
    if (getComputedStyle(host).position === 'static') host.classList.add('wl-host-rel');
    host.classList.add('wl-host');
  }

  function makeButton(host, anchor, id) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'wl-tb';
    btn.dataset.vid = id;
    btn.dataset.corner = C.getSettings().thumbCorner || 'top-left';
    for (const t of ['pointerdown', 'mousedown', 'mouseup', 'auxclick', 'dblclick', 'touchstart', 'contextmenu']) {
      btn.addEventListener(t, swallow, true);
    }
    btn.addEventListener('click', C.guard('thumb_click', async (ev) => {
      swallow(ev);
      const vid = btn.dataset.vid;
      const a = btn._anchor;
      const st = C.stateOf(vid);
      const surf = surfaceOf(btn);
      if (st) { openMenu(btn, vid, surf); return; }
      C.feature('thumb_add_button', 'used', null, surf);
      const res = await C.send({ type: 'add', id: vid, positionSec: (U.parseVideoUrl(a.href) || {}).startSec || 0,
        source: 'thumb_button', surface: surf, page: cardInfo(a, host), context: contextFor(btn) });
      C.toast(res.created ? 'Added to library' : 'Already in library', res.created ? {
        featureId: 'thumb_add_button',
        undo: () => C.send({ type: 'remove', id: vid, source: 'undo_add', surface: surf }),
      } : {});
    }), true);
    host.addEventListener('mouseenter', () => C.feature('thumb_add_button', 'exposed'), { passive: true });
    btn._anchor = anchor;
    markHost(host);
    host.appendChild(btn);
    buttons.add(btn);
    render(btn);
    return btn;
  }

  // ---------- menu for saved videos ----------
  function openMenu(btn, id, surf) {
    C.feature('thumb_menu', 'exposed', null, surf);
    const st = C.stateOf(id);
    const wrapItem = (label, fn) => [label, () => {
      C.feature('thumb_menu', 'used', { item: label }, surf);
      return fn();
    }];
    const items = [];
    if (st.status !== 'completed') items.push(wrapItem('Mark complete', async () => {
      C.feature('item_complete', 'used', { via: 'thumb_menu' }, surf);
      const res = await C.send({ type: 'status', id, action: 'complete', source: 'thumb_menu', surface: surf });
      C.toast('Marked complete', { featureId: 'item_complete', undo: () => C.undoStatus(id, res.before, surf) });
    }));
    if (st.status === 'queued' || st.status === 'in_progress') items.push(wrapItem('Archive', async () => {
      C.feature('item_archive', 'used', { via: 'thumb_menu', action: 'archive' }, surf);
      const res = await C.send({ type: 'status', id, action: 'archive', source: 'thumb_menu', surface: surf });
      C.toast('Archived', { featureId: 'item_archive', undo: () => C.undoStatus(id, res.before, surf) });
    }));
    if (st.status === 'archived') items.push(wrapItem('Restore', () => {
      C.feature('item_archive', 'used', { via: 'thumb_menu', action: 'restore' }, surf);
      return C.send({ type: 'status', id, action: 'restore', source: 'thumb_menu', surface: surf });
    }));
    items.push(wrapItem('Open in library', () => { C.send({ type: 'openLibrary', focus: id, surface: surf }); }));
    items.push(wrapItem('Remove from library', async () => {
      C.feature('item_remove', 'used', { via: 'thumb_menu' }, surf);
      const rec = await C.send({ type: 'remove', id, source: 'thumb_menu', surface: surf });
      C.toast('Removed from library', { featureId: 'item_remove', undo: () => C.send({ type: 'restore', record: rec, source: 'undo_remove', surface: surf }) });
    }));
    C.openMenu(btn, items, { guardWhere: 'thumb_menu', offsetY: 4, heightHint: 140, widthHint: 200 });
  }

  // ---------- one icon per thumbnail ----------
  function place(a, host, id) {
    let btn = processed.get(host);
    if (btn && !btn.isConnected) { processed.delete(host); btn = null; }
    // one icon per card: a second link in the same card (e.g. the title) doesn't get its own
    if (!btn) { const card = closest(a, 'card'); if (card && card !== host && card.querySelector('.wl-tb')) return; }
    if (!id) { if (btn) btn.hidden = true; return; }
    if (btn && btn.hidden) btn.hidden = false;
    if (!hist.has(id) && !C.stateOf(id)) queueHistory(id);
    if (!btn) { btn = makeButton(host, a, id); processed.set(host, btn); }
    else markHost(host);
    if (btn.dataset.vid !== id && (btn._anchor === a || !btn._anchor.isConnected || U.videoIdFrom(btn._anchor.getAttribute('href'), location.origin) !== btn.dataset.vid)) {
      // YouTube recycles cards: follow the new video
      btn.dataset.vid = id; btn._anchor = a; btn.hidden = false; render(btn);
    }
  }
  onScan({ enabled: () => C.getSettings().thumbButton !== false, each: place, done: () => { for (const b of buttons) if (!b.isConnected) buttons.delete(b); } });

  // Library or settings changed: redraw what differs, and only in a tab I can see.
  let stale = false;
  function refresh() {
    if (document.hidden) { stale = true; return; }
    stale = false;
    const s = C.getSettings();
    if (s.thumbButton === false) { for (const b of buttons) b.remove(); buttons.clear(); return; }
    for (const b of buttons) { b.dataset.corner = s.thumbCorner || 'top-left'; render(b); }
    queueScan();
  }
  C.onIndex(refresh);
  document.addEventListener('visibilitychange', C.guard('thumbs_visible', () => { if (stale && !document.hidden) refresh(); }));

  // ---------- watched before (not in the library): ask the background about new ids in batches ----------
  function queueHistory(id) {
    if (histPending.has(id)) return;
    histPending.add(id);
    if (!histTimer) histTimer = setTimeout(C.guard('watched_lookup', lookupHistory), 250);
  }
  async function lookupHistory() {
    histTimer = null;
    const ids = [...histPending].slice(0, 200);
    for (const id of ids) histPending.delete(id);
    if (histPending.size) histTimer = setTimeout(C.guard('watched_lookup', lookupHistory), 250);
    const res = await C.send({ type: 'watchedIn', ids }).catch(() => null);
    if (!res) { for (const id of ids) hist.set(id, null); return; }
    if (hist.size > 5000) hist.clear();
    for (const id of ids) hist.set(id, res[id] || null);
    for (const b of buttons) if (res[b.dataset.vid]) render(b);
  }

  // ---------- navigation intents (what led me to a video) ----------
  function onLinkClick(ev) {
    const a = ev.target.closest && ev.target.closest('a[href]');
    if (!a || ev.target.closest('.wl-tb')) return;
    const id = U.videoIdFrom(a.getAttribute('href'), location.origin);
    if (!id) return;
    let button = 'left';
    if (ev.type === 'auxclick') { if (ev.button !== 1) return; button = 'middle'; }
    else if (ev.button !== 0) return;
    else if (ev.ctrlKey || ev.metaKey || ev.shiftKey) button = 'new_tab';
    C.send({ type: 'navIntent', videoId: id, surface: surfaceOf(a), button, fromVideoId: currentWatchId(), inLibrary: !!C.stateOf(id) }).catch(() => {});
  }
  document.addEventListener('click', onLinkClick, { capture: true, passive: true });
  document.addEventListener('auxclick', onLinkClick, { capture: true, passive: true });

  // ---------- page views ----------
  function reportHealth() {
    const surface = C.surface();
    const seen = takeStats();
    const bySelector = SEL.thumbAnchors.map((sel) => { try { return document.querySelectorAll(sel).length; } catch (e) { return -1; } });
    bySelector.push(seen.generic); // last entry: thumbnail-sized generic fallback matches
    const thumbs = buttons.size;
    const data = {
      surface, thumbs, bySelector, scans: seen.n, scanMs: Math.round(seen.ms), sinceLoadMs: Date.now() - pageViewStart,
      expectThumbs: ['home', 'search', 'channel', 'playlist', 'subscriptions', 'watch'].includes(surface),
    };
    if (surface === 'watch') {
      data.actionBar = root.WLSel.whichIndex(document, 'actionBar');
      data.video = root.WLSel.whichIndex(document, 'video');
      data.player = root.WLSel.whichIndex(document, 'player');
    }
    C.logEvent('selector_health', data);
    C.logEvent('timing', { name: 'content_scan', ms: Math.round(seen.ms), n: seen.n });
    const hovers = C.exposedCounts.get('thumb_add_button');
    if (hovers) C.logEvent('feature_exposed', { featureId: 'thumb_add_button', count: hovers, summary: true });
  }

  let extReported = false;
  function reportExtensions() {
    if (extReported) return;
    extReported = true;
    const has = (k) => !!first(document, k);
    C.logEvent('extensions_detected', { sponsorblock: has('extSponsorBlock'), dearrow: has('extDeArrow'), ryd: has('extRYD') });
  }

  let lastHref = null;
  function onNavigate() {
    if (location.href === lastHref) return; // initial load fires yt-navigate-finish too
    lastHref = location.href;
    if (healthTimer) { clearTimeout(healthTimer); reportHealth(); }
    C.newPageView();
    pageViewStart = Date.now();
    C.closeMenu();
    for (const [k, v] of hist) if (!v || v.partial) hist.delete(k); // may have been watched (further) since then
    queueScan();
    const s = C.surface();
    if (s === 'search') {
      const q = new URL(location.href).searchParams.get('search_query');
      C.logEvent('search_performed', { query: q || null, length: q ? q.length : 0 });
    }
    if (s === 'home' || s === 'subscriptions' || s === 'history') C.send({ type: 'ytSync', trigger: 'youtube' }).catch(() => {});
    healthTimer = setTimeout(C.guard('health', () => { healthTimer = null; reportHealth(); reportExtensions(); }), 8000);
  }
  document.addEventListener('yt-navigate-finish', C.guard('navigate', onNavigate));
  window.addEventListener('pagehide', () => { if (healthTimer) { clearTimeout(healthTimer); healthTimer = null; reportHealth(); } });
  onNavigate();
})(globalThis);
