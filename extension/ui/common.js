/* Shared helpers for the popup, library page and sidebar. */
(function (root) {
  const { format, model } = root.WL;
  const params = new URLSearchParams(location.search);
  const SURFACE = location.pathname.endsWith('popup.html') ? 'extension_popup' : params.get('sidebar') ? 'extension_sidebar' : 'library_page';

  function send(msg) { return browser.runtime.sendMessage(msg); }
  function log(type, data, videoId) { return send({ type: 'log', events: [{ type, ts: Date.now(), surface: SURFACE, data: data || {}, videoId }] }).catch(() => {}); }
  function feature(id, kind, data) {
    if (!root.WL.features.isRegistered(id)) console.warn('unregistered feature', id);
    return log(kind === 'exposed' ? 'feature_exposed' : 'feature_used', Object.assign({ featureId: id }, data || {}));
  }

  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const k in (attrs || {})) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'style') e.setAttribute('style', v);
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid.nodeType ? kid : String(kid));
    return e;
  }

  const thumbUrls = new Map();
  async function thumbSrc(id) {
    if (thumbUrls.has(id)) return thumbUrls.get(id);
    let src = null;
    try { const blob = await root.WL.db.getThumb(id); if (blob) src = URL.createObjectURL(blob); } catch (e) { /* fall back */ }
    if (!src) src = 'https://i.ytimg.com/vi/' + id + '/mqdefault.jpg';
    thumbUrls.set(id, src);
    return src;
  }

  function title(rec, settings) { return model.displayTitle(rec, settings ? settings.showDeArrowTitle : true); }

  /** "1:12:00 · 58 min without sponsors" */
  function durationText(rec, settings) {
    if (!rec.durationSec) return '';
    let t = format.clock(rec.durationSec);
    const segs = rec.sponsor && rec.sponsor.segments;
    if (segs && segs.length) {
      const eff = root.WL.sponsor.effectiveDuration(rec.durationSec, segs, settings && settings.sbCategories);
      if (eff && rec.durationSec - eff >= 60) t += ` · ${format.human(eff)} without sponsors`;
    }
    return t;
  }

  function remainingText(rec, settings) {
    if (rec.status === 'completed' || !rec.durationSec) return '';
    const left = model.remaining(rec, settings && settings.sbCategories);
    return left != null ? `${format.human(left)} left` : '';
  }

  /** One line of saved context: "Saved Mar 3 from the sidebar while watching X". */
  function contextLine(rec) {
    const c = rec.addedContext || {};
    const where = {
      home: 'from the home feed', search: c.query ? `from a search for “${c.query}”` : 'from search results', watch: 'from a watch page',
      watch_sidebar: 'from the sidebar', channel: 'from a channel page', playlist: 'from a playlist', subscriptions: 'from subscriptions',
      end_screen: 'from an end screen', other_site: c.referrer ? `from ${c.referrer.replace(/^www\./, '')}` : 'from another site',
    }[c.surface] || '';
    const how = { gather_tabs: 'gathered from an open tab', context_menu: '', auto_track: 'tracked automatically', watch_add_close: 'with Add & close', shortcut_add_close: 'with the shortcut',
      history: 'from your watch history', series: c.series ? `to complete the series “${c.series}”` : 'to complete a series', paste: 'from a pasted list', bookmarks: c.bookmarkFolder ? `from bookmarks (${c.bookmarkFolder})` : 'from bookmarks', takeout_playlist: c.playlist ? `from the playlist “${c.playlist}”` : 'from a Takeout playlist' }[c.source] || '';
    let s = 'Saved ' + format.dateShort(rec.addedAt);
    if (c.source === 'gather_tabs') s += ', ' + how;
    else {
      if (where) s += ' ' + where;
      if (c.fromVideoTitle) s += ` while watching “${c.fromVideoTitle}”`;
      if (how) s += ` (${how})`;
    }
    return s;
  }

  // ---------- Gather tabs flow (popup, library page, sidebar) ----------
  function gatherPanel(container, opts) {
    opts = opts || {};
    const box = el('div', { class: 'gather' });
    const includeCb = el('input', { type: 'checkbox', id: 'g-include' });
    const btn = el('button', { class: 'btn primary', text: 'Gather YouTube tabs', title: 'Save every open YouTube video tab to the library, then choose whether to close them' });
    const out = el('div', { class: 'gather-out', 'aria-live': 'polite' });
    box.append(btn, el('label', { class: 'small' }, includeCb, ' include the tab I’m on'), out);
    container.append(box);
    send({ type: 'settings' }).then((s) => { includeCb.checked = !!s.gatherIncludeActive; });
    feature('gather_tabs', 'exposed');
    btn.addEventListener('click', async () => {
      if (opts.onAct) opts.onAct();
      feature('gather_tabs', 'used', { includeActive: includeCb.checked });
      btn.disabled = true; btn.textContent = 'Saving tabs…';
      out.textContent = '';
      try {
        const r = await send({ type: 'gather', includeActive: includeCb.checked, surface: SURFACE });
        btn.textContent = 'Gather YouTube tabs'; btn.disabled = false;
        if (!r.targeted) { out.append(el('p', { text: r.found ? 'Only the tab you are on is open.' : 'No YouTube video tabs are open.' })); return; }
        const parts = [`Saved ${r.saved} video${r.saved === 1 ? '' : 's'}`];
        if (r.inProgress) parts.push(`${r.inProgress} in progress`);
        if (r.already) parts.push(`${r.already} already in library`);
        out.append(el('p', { class: 'summary', text: parts.join(' · ') }));
        if (r.failed) out.append(el('p', { class: 'warn', text: `${r.failed} tab${r.failed === 1 ? '' : 's'} could not be saved and will stay open.` }));
        if (r.closable.length) {
          const close = el('button', { class: 'btn danger', text: `Close ${r.closable.length} saved tab${r.closable.length === 1 ? '' : 's'}` });
          const keep = el('button', { class: 'btn', text: 'Keep them open' });
          feature('gather_close', 'exposed');
          close.addEventListener('click', async () => {
            feature('gather_close', 'used', { count: r.closable.length });
            close.disabled = keep.disabled = true;
            const n = await send({ type: 'closeGathered', tabIds: r.closable, surface: SURFACE });
            close.remove(); keep.remove();
            out.append(el('p', { class: 'small', text: `Closed ${n} tab${n === 1 ? '' : 's'}.` }));
            if (opts.onDone) opts.onDone();
          });
          keep.addEventListener('click', () => { close.remove(); keep.remove(); log('friction', { kind: 'gather_kept_open', featureId: 'gather_close' }); if (opts.onDone) opts.onDone(); });
          out.append(el('div', { class: 'row' }, close, keep));
        }
        if (opts.onDone) opts.onDone();
      } catch (e) {
        btn.textContent = 'Gather YouTube tabs'; btn.disabled = false;
        out.append(el('p', { class: 'warn', text: 'Gather failed: ' + (e.message || e) }));
      }
    });
    return box;
  }

  // ---------- toast (non-blocking feedback, optional Undo) ----------
  let toastEl = null, toastTimer = null;
  function toast(text, opts) {
    opts = opts || {};
    if (!toastEl) {
      toastEl = el('div', { class: 'wl-toast', role: 'status', 'aria-live': 'polite' });
      document.body.append(toastEl);
    }
    const hide = () => toastEl.classList.remove('show');
    toastEl.textContent = '';
    toastEl.append(el('span', { text }));
    if (opts.undo) {
      toastEl.append(el('button', { type: 'button', class: 'btn small', text: 'Undo', onclick: async () => {
        hide();
        if (opts.featureId) feature('undo_toast', 'used', { for: opts.featureId });
        await opts.undo();
      } }));
      feature('undo_toast', 'exposed');
    }
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hide, opts.ms || (opts.undo ? 6000 : 3500));
  }

  function download(name, data, type) {
    const blob = data instanceof Blob ? data : new Blob([data], { type });
    const url = URL.createObjectURL(blob);
    const a = el('a', { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  window.addEventListener('error', (e) => log('error', { where: SURFACE, message: String(e.message).slice(0, 500), stack: String(e.error && e.error.stack || '').split('\n').slice(0, 12).join('\n') }));
  window.addEventListener('unhandledrejection', (e) => log('error', { where: SURFACE + '_rejection', message: String(e.reason && e.reason.message || e.reason).slice(0, 500) }));

  root.UI = { SURFACE, send, log, feature, el, thumbSrc, title, durationText, remainingText, contextLine, gatherPanel, toast, download };
})(globalThis);
