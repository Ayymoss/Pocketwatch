/* Add-to-library icon on every thumbnail, navigation intents, page views, selector health. */
(function (root) {
  const { url: U, format } = root.WL;
  const { first, closest, all, SEL } = root.WLSel;
  const C = root.WLC;
  const processed = new WeakMap(); // host -> button
  const buttons = new Set();
  let scanQueued = false;
  let scanMs = 0, scans = 0, genericMatches = 0;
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

  /** Surface of a thumbnail, refined by where on the page it sits. */
  function surfaceOf(el) {
    if (closest(el, 'endScreen')) return 'end_screen';
    const s = C.surface();
    if (s === 'watch' && closest(el, 'sidebar')) return 'watch_sidebar';
    return s;
  }

  function cardInfo(anchor, host) {
    const card = closest(anchor, 'card') || host;
    const titleEl = first(card, 'cardTitle');
    const chEl = first(card, 'cardChannel');
    const durEl = first(card, 'duration') || first(anchor, 'duration');
    let durText = durEl && durEl.textContent;
    if (!durText) {
      // generic fallback: any short text that looks like a clock inside the thumbnail
      const cand = [...anchor.querySelectorAll('span,div,p')].find((n) => /^\s*\d{1,2}(:\d{2}){1,2}\s*$/.test(n.textContent || ''));
      durText = cand && cand.textContent;
    }
    return {
      domTitle: titleEl ? (titleEl.getAttribute('title') || titleEl.textContent || '').trim().slice(0, 300) : null,
      domChannel: chEl ? (chEl.textContent || '').trim().slice(0, 200) : null,
      domDurationSec: format.parseDurationText(durText),
    };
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
    btn.dataset.state = st ? st.status : 'none';
    btn.style.removeProperty('--wl-pct');
    let child;
    const h = !st && hist.get(id);
    if (h) {
      btn.dataset.state = 'watched';
      child = icon('done');
      const when = new Date(h.ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
      const how = root.WL.sources.WATCHED_LABEL[h.source] || '';
      btn.title = `Watched${how} · ${when}${h.pct != null && h.pct < 100 ? ` · ${h.pct}%` : ''} · not in library · click to add`;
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
  let menuEl = null;
  function closeMenu() { if (menuEl) { menuEl.remove(); menuEl = null; } }
  function openMenu(btn, id, surf) {
    closeMenu();
    C.feature('thumb_menu', 'exposed', null, surf);
    const st = C.stateOf(id);
    menuEl = document.createElement('div');
    menuEl.className = 'wl-menu';
    const items = [];
    if (st.status !== 'completed') items.push(['Mark complete', async () => {
      C.feature('item_complete', 'used', { via: 'thumb_menu' }, surf);
      await C.send({ type: 'status', id, action: 'complete', source: 'thumb_menu', surface: surf });
      C.toast('Marked complete', { featureId: 'item_complete', undo: () => C.send({ type: 'status', id, action: 'uncomplete', source: 'undo', surface: surf }) });
    }]);
    if (st.status === 'queued' || st.status === 'in_progress') items.push(['Archive', async () => {
      C.feature('item_archive', 'used', { via: 'thumb_menu', action: 'archive' }, surf);
      await C.send({ type: 'status', id, action: 'archive', source: 'thumb_menu', surface: surf });
      C.toast('Archived', { featureId: 'item_archive', undo: () => C.send({ type: 'status', id, action: 'restore', source: 'undo', surface: surf }) });
    }]);
    if (st.status === 'archived') items.push(['Restore', () => {
      C.feature('item_archive', 'used', { via: 'thumb_menu', action: 'restore' }, surf);
      return C.send({ type: 'status', id, action: 'restore', source: 'thumb_menu', surface: surf });
    }]);
    items.push(['Open in library', () => { C.send({ type: 'openLibrary', focus: id, surface: surf }); }]);
    items.push(['Remove from library', async () => {
      C.feature('item_remove', 'used', { via: 'thumb_menu' }, surf);
      const rec = await C.send({ type: 'remove', id, source: 'thumb_menu', surface: surf });
      C.toast('Removed from library', { featureId: 'item_remove', undo: () => C.send({ type: 'restore', record: rec, source: 'undo_remove', surface: surf }) });
    }]);
    for (const [label, fn] of items) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.addEventListener('click', C.guard('thumb_menu', (ev) => { ev.stopPropagation(); ev.preventDefault(); C.feature('thumb_menu', 'used', { item: label }, surf); closeMenu(); return fn(); }));
      menuEl.appendChild(b);
    }
    const r = btn.getBoundingClientRect();
    menuEl.style.top = Math.round(Math.min(window.innerHeight - 140, r.bottom + 4)) + 'px';
    menuEl.style.left = Math.round(Math.min(window.innerWidth - 200, r.left)) + 'px';
    document.documentElement.appendChild(menuEl);
    setTimeout(() => document.addEventListener('click', closeMenu, { once: true, capture: true }), 0);
  }
  window.addEventListener('scroll', closeMenu, { passive: true });

  // ---------- scanning ----------
  function hostFor(anchor) {
    if (anchor.matches('.ytp-videowall-still')) return anchor;
    return anchor.parentElement;
  }

  function scan() {
    scanQueued = false;
    const s = C.getSettings();
    if (s.thumbButton === false) { for (const b of buttons) b.remove(); buttons.clear(); return; }
    const t0 = performance.now();
    // only thumbnail-sized links: skips title links that share a class with the thumbnail, and
    // links not laid out yet (they are picked up by a later scan)
    const sized = (a, w, h) => { const r = a.getBoundingClientRect(); return r.width >= w && r.height >= h; };
    const specific = all(document, 'thumbAnchors').filter((a) => sized(a, 60, 45));
    const known = new Set(specific);
    const generic = all(document, 'thumbAnchorsGeneric').filter((a) => !known.has(a) && sized(a, 120, 60));
    genericMatches = generic.length;
    for (const a of specific.concat(generic)) {
      if (closest(a, 'thumbExclude')) continue;
      const id = U.videoIdFrom(a.getAttribute('href'), location.origin);
      const host = hostFor(a);
      if (!host) continue;
      let btn = processed.get(host);
      if (btn && !btn.isConnected) { processed.delete(host); btn = null; }
      // one icon per card: a second link in the same card (e.g. the title) doesn't get its own
      if (!btn) { const card = closest(a, 'card'); if (card && card !== host && card.querySelector('.wl-tb')) continue; }
      if (!id) { if (btn) btn.hidden = true; continue; }
      if (btn && btn.hidden) btn.hidden = false;
      harvest(a, host, id);
      if (!hist.has(id) && !C.stateOf(id)) queueHistory(id);
      if (!btn) { btn = makeButton(host, a, id); processed.set(host, btn); }
      else markHost(host);
      if (btn.dataset.vid !== id && (btn._anchor === a || !btn._anchor.isConnected || U.videoIdFrom(btn._anchor.getAttribute('href'), location.origin) !== btn.dataset.vid)) {
        // YouTube recycles cards: follow the new video
        btn.dataset.vid = id; btn._anchor = a; btn.hidden = false; render(btn);
      }
    }
    for (const b of buttons) if (!b.isConnected) buttons.delete(b);
    scanMs += performance.now() - t0; scans++;
  }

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

  // ---------- YouTube's own progress (any device) for sync: see bg/ytsync.js ----------
  const sentReading = new Map(); // id(@day) -> pct last sent
  const pendingReading = new Map();
  let readingTimer = null;
  function harvest(a, host, id) {
    const s = C.getSettings();
    if (s.ytHistorySync === false) return;
    const onHistory = C.surface() === 'history';
    const card = closest(a, 'card') || host;
    const bar = first(card, 'resumeBar');
    const w = bar && bar.style && bar.style.width;
    const pct = w && /%$/.test(w) ? Math.round(parseFloat(w)) : null;
    let key, item;
    if (onHistory) {
      // only entries of the history list itself, under a day heading. Anything else on the page (the home
      // feed or a watch page still on screen during navigation, a hidden page YouTube keeps) is not history.
      const page = closest(a, 'historyPage');
      if (!page || page.hidden) return;
      const sec = closest(a, 'historySection');
      const t = sec && page.contains(sec) && first(sec, 'historySectionTitle');
      const dayLabel = t ? (t.textContent || '').trim().slice(0, 40) : null;
      if (!dayLabel) return;
      key = id + '@' + dayLabel;
      if (sentReading.has(key) && sentReading.get(key) === pct) return;
      const info = cardInfo(a, host);
      item = { id, pct, dayLabel, title: info.domTitle, channel: info.domChannel, durationSec: info.domDurationSec };
    } else {
      // elsewhere only library videos that YouTube says are further along than I have them
      const st = C.stateOf(id);
      if (pct == null || !st || st.status === 'completed' || pct <= (st.pct || 0) + 1) return;
      key = id;
      if (sentReading.get(key) === pct) return;
      item = { id, pct };
    }
    pendingReading.set(key, item);
    if (!readingTimer) readingTimer = setTimeout(C.guard('send_readings', sendReadings), 3000);
  }
  function sendReadings() {
    readingTimer = null;
    if (!pendingReading.size) return;
    const items = [], keys = [];
    for (const [k, v] of pendingReading) { items.push(v); keys.push([k, v.pct]); }
    pendingReading.clear();
    const source = C.surface() === 'history' ? 'history_page' : 'thumbnail';
    for (const [k, p] of keys) sentReading.set(k, p);
    C.send({ type: 'ytItems', source, items, surface: C.surface() }).catch(() => {});
  }

  function queueScan() {
    if (scanQueued) return;
    scanQueued = true;
    if (typeof requestIdleCallback === 'function') requestIdleCallback(C.guard('scan', scan), { timeout: 400 });
    else setTimeout(C.guard('scan', scan), 50);
  }

  // ---------- history page: the list as shown, so false entries logged earlier can be dropped ----------
  let sectionsTimer = null, sectionsSent = '';
  function queueSections() {
    if (sectionsTimer || C.surface() !== 'history') return;
    sectionsTimer = setTimeout(C.guard('history_sections', sendSections), 3000);
  }
  /** The unfiltered list only: no search, and the first chip ("All") selected. null if unsure. */
  function unfilteredHistory(page) {
    const q = new URLSearchParams(location.search);
    for (const k of q.keys()) if (k !== 'hl') return false;
    const chips = page.querySelectorAll('yt-chip-cloud-chip-renderer, chip-view-model, yt-chip-cloud-chip-view-model');
    if (!chips.length) return false;
    const sel = (c) => c.hasAttribute('selected') || c.matches('[aria-selected="true"]') || !!c.querySelector('[aria-selected="true"], [aria-pressed="true"], .ytChipShapeActive, .selected');
    return sel(chips[0]) && ![...chips].slice(1).some(sel);
  }
  function sendSections() {
    sectionsTimer = null;
    if (C.surface() !== 'history' || C.getSettings().ytHistorySync === false) return;
    const page = first(document, 'historyPage');
    if (!page || page.hidden || !unfilteredHistory(page)) return;
    const sections = [];
    for (const sec of page.querySelectorAll('ytd-item-section-renderer')) {
      const t = first(sec, 'historySectionTitle');
      const label = t ? (t.textContent || '').trim().slice(0, 40) : '';
      if (!label) return; // a list we can't read: don't judge it
      const ids = new Set();
      for (const a of sec.querySelectorAll('a[href]')) { const id = U.videoIdFrom(a.getAttribute('href'), location.origin); if (id) ids.add(id); }
      sections.push({ label, ids: [...ids] });
    }
    if (!sections.length) return;
    const more = !!page.querySelector('ytd-continuation-item-renderer');
    const sig = JSON.stringify([sections, more]);
    if (sig === sectionsSent) return;
    sectionsSent = sig;
    C.send({ type: 'historyList', sections, more }).catch(() => {});
  }

  const mo = new MutationObserver(() => { queueScan(); queueSections(); });
  mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['href'] });
  C.onIndex(() => { for (const b of buttons) { b.dataset.corner = C.getSettings().thumbCorner || 'top-left'; render(b); } queueScan(); });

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
    const bySelector = SEL.thumbAnchors.map((sel) => { try { return document.querySelectorAll(sel).length; } catch (e) { return -1; } });
    bySelector.push(genericMatches); // last entry: thumbnail-sized generic fallback matches
    const thumbs = buttons.size;
    const data = {
      surface, thumbs, bySelector, scans, scanMs: Math.round(scanMs), sinceLoadMs: Date.now() - pageViewStart,
      expectThumbs: ['home', 'search', 'channel', 'playlist', 'subscriptions', 'watch'].includes(surface),
    };
    if (surface === 'watch') {
      data.actionBar = root.WLSel.whichIndex(document, 'actionBar');
      data.video = root.WLSel.whichIndex(document, 'video');
      data.player = root.WLSel.whichIndex(document, 'player');
    }
    C.logEvent('selector_health', data);
    C.logEvent('timing', { name: 'content_scan', ms: Math.round(scanMs), n: scans });
    const hovers = C.exposedCounts.get('thumb_add_button');
    if (hovers) C.logEvent('feature_exposed', { featureId: 'thumb_add_button', count: hovers, summary: true });
    scanMs = 0; scans = 0;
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
    closeMenu();
    for (const [k, v] of hist) if (!v) hist.delete(k); // a video finished since then is now watched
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
