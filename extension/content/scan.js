/* Finds the video thumbnails on the page, once, for everything that needs them (icons, history sync).
 * onScan({ enabled, each(a, host, id), done }): `each` gets every thumbnail link with its host element and video id
 * (null when the card is empty for now). Nothing is scanned while no subscriber is enabled. */
(function (root) {
  const { url: U, format } = root.WL;
  const { first, closest, all } = root.WLSel;
  const C = root.WLC;
  const subs = [];
  let queued = false;
  const stats = { ms: 0, n: 0, generic: 0 };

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

  function hostFor(anchor) {
    if (anchor.matches('.ytp-videowall-still')) return anchor;
    return anchor.parentElement;
  }

  function scan() {
    queued = false;
    const active = subs.filter((x) => x.enabled());
    if (!active.length) return;
    const t0 = performance.now();
    // only thumbnail-sized links: skips title links that share a class with the thumbnail, and
    // links not laid out yet (they are picked up by a later scan)
    const sized = (a, w, h) => { const r = a.getBoundingClientRect(); return r.width >= w && r.height >= h; };
    const specific = all(document, 'thumbAnchors').filter((a) => sized(a, 60, 45));
    const known = new Set(specific);
    const generic = all(document, 'thumbAnchorsGeneric').filter((a) => !known.has(a) && sized(a, 120, 60));
    stats.generic = generic.length;
    for (const a of specific.concat(generic)) {
      if (closest(a, 'thumbExclude')) continue;
      const host = hostFor(a);
      if (!host) continue;
      const id = U.videoIdFrom(a.getAttribute('href'), location.origin);
      for (const x of active) x.each(a, host, id);
    }
    for (const x of active) if (x.done) x.done();
    stats.ms += performance.now() - t0; stats.n++;
  }

  function queueScan() {
    if (queued) return;
    queued = true;
    if (typeof requestIdleCallback === 'function') requestIdleCallback(C.guard('scan', scan), { timeout: 400 });
    else setTimeout(C.guard('scan', scan), 50);
  }
  function onScan(sub) { subs.push(sub); queueScan(); }
  function takeStats() { const out = Object.assign({}, stats); stats.ms = 0; stats.n = 0; return out; }

  new MutationObserver(queueScan).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['href'] });

  root.WLScan = { onScan, queueScan, takeStats, surfaceOf, cardInfo };
})(globalThis);
