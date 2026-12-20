/* What YouTube shows me and what I do with it, beyond watching (spec 8):
 *  - feed impressions: thumbnails at least 50% visible for 1 s (IntersectionObserver), deduplicated per page view,
 *    batched into compact `feed_impressions` events
 *  - player toggles: captions, theatre mode, quality (with likelyAutomatic for changes right after load, e.g. Auto HD)
 *  - interactions: like / dislike / subscribe / save / share / not interested, from clicks on YouTube's own controls
 * Every piece is guarded: if YouTube's markup changes, this logs less, never breaks the page. */
(function (root) {
  const C = root.WLC, S = root.WLSel, U = root.WL.url, F = root.WL.format;
  const settings = () => C.getSettings();

  // ---------- feed impressions ----------
  const IMP_SURFACES = new Set(['home', 'search', 'watch', 'subscriptions', 'channel', 'playlist']);
  let seen = new Set(), pending = [], observed = new WeakSet(), timers = new Map(), order = 0, impTimer = null;

  function surfaceOf(card) {
    if (S.closest(card, 'endScreen')) return 'end_screen';
    const s = C.surface();
    if (s === 'watch') return S.closest(card, 'sidebar') ? 'watch_sidebar' : 'watch';
    return s;
  }
  function idOf(card) {
    const a = card.matches && card.matches('a[href]') ? card : card.querySelector('a[href*="/watch?v="], a[href*="/shorts/"]');
    const p = a && U.parseVideoUrl(a.getAttribute('href'), location.origin);
    return p ? p.id : null;
  }
  // innerText skips hidden nodes (DeArrow keeps the original title hidden next to its own)
  function textOf(card, key) { const e = S.first(card, key); return e ? (e.getAttribute('title') || e.innerText || e.textContent || '').trim().split('\n')[0].slice(0, 200) : null; }

  const io = 'IntersectionObserver' in root ? new IntersectionObserver(C.guard('impressions_io', (entries) => {
    for (const en of entries) {
      const card = en.target;
      if (en.isIntersecting && en.intersectionRatio >= 0.5) {
        if (!timers.has(card)) timers.set(card, setTimeout(() => { timers.delete(card); record(card); }, 1000));
      } else if (timers.has(card)) { clearTimeout(timers.get(card)); timers.delete(card); }
    }
  }), { threshold: [0, 0.5] }) : null;

  function record(card) {
    if (!settings().logImpressions || settings().logPaused) return;
    const id = idOf(card);
    if (!id || seen.has(id)) return;
    seen.add(id);
    const durTxt = textOf(card, 'duration');
    // t = the title as shown (may be DeArrow's), c = channel, d = seconds, p = order of appearance, s = surface
    pending.push({ v: id, p: order++, s: surfaceOf(card), t: textOf(card, 'cardTitle'), c: textOf(card, 'cardChannel'), d: durTxt ? F.parseDurationText(durTxt) : null });
    io.unobserve(card);
    if (pending.length >= 40) flushImpressions(); else if (!impTimer) impTimer = setTimeout(flushImpressions, 5000);
  }
  function flushImpressions() {
    clearTimeout(impTimer); impTimer = null;
    if (!pending.length) return;
    const items = pending; pending = [];
    C.logEvent('feed_impressions', { n: items.length, items });
  }
  function scanCards() {
    if (document.hidden || !io || !settings().logImpressions || settings().logPaused || !IMP_SURFACES.has(C.surface())) return;
    for (const card of S.all(document, 'card')) {
      if (observed.has(card)) continue;
      observed.add(card);
      io.observe(card);
    }
  }

  // ---------- player toggles ----------
  let loadAt = 0, lastSettingsClick = 0, lastQuality = null, lastCaptions = null, lastTheatre = null;
  function playerApi() { const mp = S.first(document, 'player'); return mp && mp.wrappedJSObject; }
  function pollPlayer() {
    if (document.hidden || C.surface() !== 'watch' || !settings().logWatching || settings().logPaused) return;
    const vid = (U.parseVideoUrl(location.href) || {}).id || null;
    try {
      const api = playerApi();
      const q = api && api.getPlaybackQuality ? String(api.getPlaybackQuality()) : null;
      if (q && q !== 'unknown' && lastQuality && q !== lastQuality) {
        const sinceLoad = Date.now() - loadAt;
        // no click in the player's settings menu just before = not me (Auto HD right after load, or YouTube adapting)
        C.logEvent('quality_change', { from: lastQuality, to: q, likelyAutomatic: Date.now() - lastSettingsClick > 15000, msSinceLoad: sinceLoad }, { videoId: vid });
      }
      if (q && q !== 'unknown') lastQuality = q;
    } catch (e) { /* player API not reachable: skip */ }
    const cc = S.first(document, 'captionsButton');
    const ccOn = cc ? cc.getAttribute('aria-pressed') === 'true' : null;
    if (ccOn != null && lastCaptions != null && ccOn !== lastCaptions) C.logEvent('player_toggle', { control: 'captions', on: ccOn }, { videoId: vid });
    if (ccOn != null) lastCaptions = ccOn;
    const flexy = S.first(document, 'watchFlexy');
    const th = flexy ? flexy.hasAttribute('theater') : null;
    if (th != null && lastTheatre != null && th !== lastTheatre) C.logEvent('player_toggle', { control: 'theatre', on: th }, { videoId: vid });
    if (th != null) lastTheatre = th;
  }

  // ---------- interactions on YouTube's own controls ----------
  const INTERACTIONS = [
    { key: 'likeButton', action: (on) => (on ? 'like' : 'unlike'), pressed: true },
    { key: 'dislikeButton', action: (on) => (on ? 'dislike' : 'undislike'), pressed: true },
    { key: 'subscribeButton', action: (on, before) => (before ? 'unsubscribe_click' : 'subscribe') },
    { key: 'shareButton', action: () => 'share' },
    { key: 'saveButton', action: () => 'save_to_playlist' },
  ];
  function onClick(ev) {
    if (!settings().logInteractions || settings().logPaused) return;
    const t = ev.target;
    if (!t || !t.closest) return;
    if (S.closest(t, 'settingsButton') || t.closest('.ytp-settings-menu')) lastSettingsClick = Date.now();
    const vid = C.surface() === 'watch' ? (U.parseVideoUrl(location.href) || {}).id : null;
    for (const it of INTERACTIONS) {
      const btn = S.closest(t, it.key);
      if (!btn) continue;
      const wasSubscribed = it.key === 'subscribeButton' ? /subscribed|unsubscribe/i.test(btn.textContent || btn.getAttribute('aria-label') || '') : null;
      // read the pressed state after YouTube has handled the click
      setTimeout(() => {
        const on = btn.getAttribute('aria-pressed') === 'true';
        C.logEvent('video_interaction', { action: it.action(on, wasSubscribed), surface: C.surface() }, { videoId: vid || null });
      }, it.pressed ? 400 : 0);
      return;
    }
    // menu items ("Not interested", "Don't recommend channel"): English labels only; elsewhere this stays silent
    const item = S.closest(t, 'menuItem');
    if (item) {
      const txt = (item.textContent || '').trim().toLowerCase();
      const action = /not interested/.test(txt) ? 'not_interested' : /don.t recommend channel/.test(txt) ? 'dont_recommend_channel' : /save to playlist|^save$/.test(txt) ? 'save_to_playlist' : /share/.test(txt) ? 'share' : null;
      if (action) C.logEvent('video_interaction', { action, surface: C.surface(), fromMenu: true }, { videoId: lastMenuVideo || vid || null });
    }
    // remember which card's ⋮ menu was opened, so "Not interested" knows its video
    const card = S.closest(t, 'card');
    if (card && t.closest('button, yt-icon-button, [aria-haspopup]')) lastMenuVideo = idOf(card);
  }
  let lastMenuVideo = null;

  // ---------- page lifecycle ----------
  function onNavigate() {
    flushImpressions();
    seen = new Set(); order = 0; observed = new WeakSet();
    for (const t of timers.values()) clearTimeout(t);
    timers.clear();
    if (io) io.disconnect();
    loadAt = Date.now(); lastQuality = null; lastCaptions = null; lastTheatre = null;
    setTimeout(scanCards, 800);
  }
  document.addEventListener('yt-navigate-finish', C.guard('observe_nav', onNavigate));
  document.addEventListener('click', C.guard('observe_click', onClick), true);
  const flushNow = () => { flushImpressions(); C.flush(true); };
  window.addEventListener('pagehide', flushNow);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushNow(); });
  loadAt = Date.now();
  setInterval(C.guard('observe_scan', scanCards), 2000);
  setInterval(C.guard('observe_player', pollPlayer), 1500);
  setTimeout(scanCards, 1500);
})(globalThis);
