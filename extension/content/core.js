/* Content-script core: messaging, batched logging, feature telemetry, toasts, library index cache. */
(function (root) {
  const { format } = root.WL;
  const FLUSH_MS = 5000;
  let queue = [];
  let flushTimer = null;
  const exposedOnce = new Set();
  let index = {};
  let settings = null;
  const indexListeners = new Set();

  // After an update or reload of the add-on, its new scripts start in pages that still show the old ones'
  // buttons, which no longer do anything: clear those away first.
  document.querySelectorAll('.wl-tb, .wl-hide-watched, .wl-wb, .wl-shelf, .wl-toast, .wl-menu, .wl-resume, .wl-countdown').forEach((n) => n.remove());

  function send(msg) { return browser.runtime.sendMessage(msg); }

  function surface() { return format.surfaceFromUrl(location.href); }

  function logEvent(type, data, extra) {
    queue.push(Object.assign({ type, ts: Date.now(), surface: surface(), data: data || {} }, extra || {}));
    if (!flushTimer) flushTimer = setTimeout(flush, FLUSH_MS);
  }

  function flush(force) {
    clearTimeout(flushTimer); flushTimer = null;
    if (!queue.length) return Promise.resolve();
    const events = queue; queue = [];
    return send({ type: 'log', events, flush: !!force }).catch(() => { /* extension reloaded or page unloading */ });
  }

  /** Feature telemetry. 'exposed' is sent at most once per page view per feature (with a count). */
  const exposedCounts = new Map();
  function feature(id, kind, data, surf) {
    if (kind === 'exposed') {
      exposedCounts.set(id, (exposedCounts.get(id) || 0) + 1);
      if (exposedOnce.has(id)) return;
      exposedOnce.add(id);
    }
    logEvent(kind === 'exposed' ? 'feature_exposed' : 'feature_used', Object.assign({ featureId: id }, data || {}), surf ? { surface: surf } : null);
  }
  /** New page view (SPA navigation): allow exposures to be logged again. */
  function newPageView() { exposedOnce.clear(); exposedCounts.clear(); }

  /** Wrap our own callbacks so errors are reported (YouTube's own errors are never captured). */
  function guard(where, fn) {
    return function () {
      try {
        const r = fn.apply(this, arguments);
        if (r && typeof r.catch === 'function') r.catch((e) => reportError(where, e));
        return r;
      } catch (e) { reportError(where, e); }
    };
  }
  function reportError(where, e) {
    console.warn('[Pocketwatch]', where, e);
    logEvent('error', { where, message: String((e && e.message) || e).slice(0, 500), stack: String((e && e.stack) || '').split('\n').slice(0, 12).join('\n') });
  }

  // ---------- toast ----------
  let toastEl = null, toastTimer = null;
  function toast(text, opts) {
    opts = opts || {};
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'wl-toast';
      toastEl.setAttribute('role', 'status');
      document.documentElement.appendChild(toastEl);
    }
    toastEl.textContent = '';
    const span = document.createElement('span');
    span.textContent = text;
    toastEl.appendChild(span);
    if (opts.undo) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = 'Undo';
      const shownAt = Date.now();
      b.addEventListener('click', guard('toast_undo', async (ev) => {
        ev.stopPropagation();
        hide();
        feature('undo_toast', 'used', { for: opts.featureId || null });
        if (Date.now() - shownAt < 10000) logEvent('friction', { kind: 'undo', featureId: opts.featureId || null, afterMs: Date.now() - shownAt });
        await opts.undo();
      }));
      toastEl.appendChild(b);
      feature('undo_toast', 'exposed');
    }
    toastEl.classList.add('wl-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hide, opts.ms || 6000);
    function hide() { toastEl.classList.remove('wl-show'); }
  }

  /** Undo a status change: put back what the change returned as `before`. */
  function undoStatus(id, before, surf) { return send({ type: 'undoStatus', items: [{ id, before }], surface: surf || surface() }); }

  // ---------- library index (videoId -> [statusCode, pct]) ----------
  async function loadIndex() {
    const r = await browser.storage.local.get(['index', 'settings']);
    index = r.index || {};
    settings = root.WL.settings ? root.WL.settings.withDefaults(r.settings) : (r.settings || {});
    indexListeners.forEach((fn) => fn());
  }
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.index) index = changes.index.newValue || {};
    if (changes.settings) settings = root.WL.settings.withDefaults(changes.settings.newValue);
    if (changes.index || changes.settings) indexListeners.forEach((fn) => fn());
  });
  const STATE = { q: 'queued', i: 'in_progress', c: 'completed', a: 'archived' };
  function stateOf(id) { const e = index[id]; return e ? { status: STATE[e[0]] || 'queued', pct: e[1], chapters: e[2] || null } : null; }
  /** "Chapters ■■□□□ 2/5" for tooltips, from the index's chapter string. */
  function chapterStrip(st) {
    if (!st || !st.chapters) return '';
    const s = st.chapters, done = (s.match(/1/g) || []).length;
    return ` · chapters ${s.replace(/1/g, '■').replace(/0/g, '□')} ${done}/${s.length}`;
  }
  function onIndex(fn) { indexListeners.add(fn); }
  function getSettings() { return settings || (root.WL.settings ? root.WL.settings.DEFAULTS : {}); }

  // ---------- floating menu (shared by thumbnails and watch page) ----------
  let menuEl = null, menuAnchor = null;
  function onMenuOutside(ev) { if (menuEl && !menuEl.contains(ev.target)) closeMenu(); }
  function onMenuKey(ev) { if (ev.key === 'Escape') closeMenu(); }
  function closeMenu() {
    if (!menuEl) return;
    menuEl.remove(); menuEl = null; menuAnchor = null;
    document.removeEventListener('click', onMenuOutside, true);
    document.removeEventListener('keydown', onMenuKey, true);
  }
  function openMenu(anchor, items, opts) {
    opts = opts || {};
    if (menuEl && menuAnchor === anchor && opts.toggle) { closeMenu(); return null; }
    closeMenu();
    const el = document.createElement('div');
    el.className = 'wl-menu';
    for (const [label, fn] of items) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.addEventListener('click', guard(opts.guardWhere || 'menu', (ev) => {
        ev.stopPropagation(); ev.preventDefault();
        closeMenu();
        return fn();
      }));
      el.appendChild(b);
    }
    const r = anchor.getBoundingClientRect();
    const maxTop = Math.max(8, window.innerHeight - (opts.heightHint || 160));
    const maxLeft = Math.max(8, window.innerWidth - (opts.widthHint || 210));
    el.style.top = Math.round(Math.min(maxTop, r.bottom + (opts.offsetY != null ? opts.offsetY : 4))) + 'px';
    el.style.left = Math.round(Math.max(8, Math.min(maxLeft, r.left))) + 'px';
    document.documentElement.appendChild(el);
    menuEl = el; menuAnchor = anchor;
    setTimeout(() => {
      if (menuEl !== el) return;
      document.addEventListener('click', onMenuOutside, true);
      document.addEventListener('keydown', onMenuKey, true);
    }, 0);
    return el;
  }
  window.addEventListener('scroll', closeMenu, { passive: true });
  document.addEventListener('yt-navigate-start', closeMenu);

  window.addEventListener('pagehide', () => flush(true));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(true); });

  // background -> page messages
  browser.runtime.onMessage.addListener((m) => {
    if (m && m.type === 'toast') { toast(m.text); return Promise.resolve(true); }
    return undefined;
  });

  loadIndex();
  root.WLC = { send, surface, logEvent, flush, feature, newPageView, exposedCounts, guard, reportError, toast, undoStatus, openMenu, closeMenu, stateOf, chapterStrip, onIndex, getSettings, loadIndex };
})(globalThis);
