/* Watch page: library button (Add / Add & close), progress tracking, resume prompt, watch-session log. */
(function (root) {
  const { url: U, format, sponsor, session: SESS, parse, model, playhead: PH } = root.WL;
  const { first } = root.WLSel;
  const C = root.WLC;

  let cur = null;          // current watch session
  let video = null;        // the <video> element (YouTube reuses it across SPA navigations)
  let tickTimer = null;
  let firstPageView = true;
  let lastEndReason = null;

  // ---------- page data ----------
  function playerResponse(id) {
    try {
      const mp = first(document, 'player');
      const w = mp && mp.wrappedJSObject;
      const raw = w && w.getPlayerResponse && w.getPlayerResponse();
      if (!raw) return null;
      const pr = JSON.parse(window.wrappedJSObject.JSON.stringify(raw));
      return parse.playerResponseToMeta(pr, id);
    } catch (e) { return null; }
  }
  function currentTitle() { const m = cur && playerResponse(cur.id); return m ? m.originalTitle : null; }
  function adShowing() { return !!first(document, 'adShowing'); }
  function isPlaying() { return video && !video.paused && !video.ended && video.readyState > 2; }
  function visible() { return document.visibilityState === 'visible'; }
  /** The video the player itself says it has, or null. */
  function playerId() {
    try {
      const mp = first(document, 'player');
      const w = mp && mp.wrappedJSObject;
      const d = w && w.getVideoData && w.getVideoData();
      return d && U.isValidId(d.video_id) ? String(d.video_id) : null;
    } catch (e) { return null; }
  }
  /** The video being watched: the watch page's, or the miniplayer's while I browse. */
  function currentId() {
    if (C.surface() === 'watch') return U.videoIdFrom(location.href);
    return first(document, 'miniplayer') ? playerId() : null;
  }
  /** One reading of the player, for lib/playhead.js. */
  function reading() {
    return { pageId: currentId(), playerId: playerId(), durationSec: video.duration, positionSec: video.currentTime, playing: isPlaying(), seeking: video.seeking, ad: adShowing() };
  }
  const owns = (s) => !!(s && video) && s.head.owns(reading());

  // ---------- sessions ----------
  async function startSession(id) {
    const s = {
      id, startedAt: Date.now(), tracker: SESS.createTracker(), head: PH.create(id),
      record: null, segments: [], settings: C.getSettings(), origin: null, pageMeta: null,
      seekFrom: null, lastSaveAt: Date.now(), wasAd: false, adChangedAt: 0,
      noAutoComplete: false, resumeChecked: false, infoLoaded: false,
    };
    cur = s;
    learn(s);
    let info = null;
    try { info = await C.send({ type: 'watchInfo', id }); } catch (e) { C.reportError('watchInfo', e); }
    if (cur !== s) return;
    if (info) {
      setRecord(s, info.record); s.segments = info.segments || []; s.settings = info.settings || s.settings; s.origin = info.origin;
      if (info.segmentsPending) setTimeout(() => {
        if (cur !== s) return;
        C.send({ type: 'watchInfo', id }).then((i2) => { if (cur === s && i2 && i2.segments) s.segments = i2.segments; }).catch(() => {});
      }, 5000);
    }
    s.infoLoaded = true;
    let origin = s.origin;
    if (!origin) {
      let ref = null;
      try { ref = document.referrer ? new URL(document.referrer).hostname : null; } catch (e) { /* ignore */ }
      if (firstPageView && ref && !/(^|\.)youtube\.com$/.test(ref)) origin = { source: 'external', referrer: ref };
      else if (!firstPageView && lastEndReason === 'ended') origin = { source: 'autoplay' };
      else if (firstPageView) origin = { source: 'direct' };
      else origin = { source: 'youtube_other' };
    }
    s.origin = origin;
    firstPageView = false;
    C.logEvent('watch_start', {
      source: origin.source, sourceSurface: origin.surface || null, button: origin.button || null, referrer: origin.referrer || null,
      fromVideoId: origin.fromVideoId || null, inLibrary: !!s.record, status: s.record ? s.record.status : null,
      savedPositionSec: s.record ? s.record.positionSec : null, durationSec: video && isFinite(video.duration) ? Math.round(video.duration) : null,
      urlStartSec: (U.parseVideoUrl(location.href) || {}).startSec || 0,
    }, { videoId: id });
    renderButton();
    adoptIfSaved(); // saved in the moment between asking and hearing back
  }

  function setRecord(s, rec) { s.removed = !!s.record && !rec; s.record = rec || null; s.head.adopt(s.record); }
  /** Saved from somewhere else while I watch (right-click, another tab, the library): track it from here on. */
  async function adoptIfSaved() {
    const s = cur;
    if (!s || !s.infoLoaded || s.record || s.adopting || !C.stateOf(s.id)) return;
    s.adopting = true;
    try {
      const rec = await C.send({ type: 'get', id: s.id });
      if (cur === s && rec && !s.record) { setRecord(s, rec); saveProgress(s); }
    } finally { s.adopting = false; }
  }

  async function endSession(reason, nextVideoId) {
    const s = cur;
    if (!s) return;
    cur = null;
    lastEndReason = reason;
    clearTimeout(s.seekTimer);
    if (video && !s.wasAd && owns(s)) { s.head.observe(reading()); s.tracker.sample(Date.now(), video.currentTime, sampleState()); }
    const sum = s.tracker.summary();
    C.logEvent('watch_end', { reason, nextVideoId: nextVideoId || null, positionSec: s.head.positionSec != null ? Math.round(s.head.positionSec) : null, durationMs: Date.now() - s.startedAt }, { videoId: s.id });
    // what it was, from page data (never the DOM: DeArrow rewrites titles there), for the History view
    const pm = s.pageMeta || playerResponse(s.id) || {};
    const dur = s.head.durationSec;
    C.logEvent('watch_summary', Object.assign({ reason, inLibrary: !!s.record, source: s.origin && s.origin.source,
      title: pm.originalTitle || null, channel: pm.channel || null, channelId: pm.channelId || null, durationSec: pm.durationSec || (dur ? Math.round(dur) : null), rate: video ? video.playbackRate : null }, sum), { videoId: s.id });
    if (s.record) await saveProgress(s, { final: true });
    else if (s.settings.trackAll && !s.removed && reason !== 'add_close') { // (never bring back what I just removed)
      const done = model.isFinished({ positionSec: sum.furthestSec, durationSec: dur, segments: s.segments }, s.settings);
      if (sum.playedSec > model.startedThreshold(dur, s.settings) && !done) {
        C.send({ type: 'add', id: s.id, positionSec: sum.furthestSec, source: 'auto_track', surface: 'watch', pageMeta: s.pageMeta }).catch(() => {});
      }
    }
    C.flush(true);
  }

  function sampleState() {
    return { playing: isPlaying(), visible: visible(), ad: adShowing(), rate: video ? video.playbackRate : 1 };
  }

  async function saveProgress(s, opts) {
    opts = opts || {};
    if (!s.record || !video || (adShowing() && !opts.final)) return; // not in the library: nothing to save to (yet)
    if (!opts.final) s.head.observe(reading());
    const at = s.head.report({ ended: opts.ended });
    if (!at) return; // nothing has moved since the last save
    const d = s.tracker.take();
    s.lastSaveAt = Date.now();
    try {
      const res = await C.send(Object.assign({ type: 'progress', id: s.id, watchedDelta: d.playedSec, ranges: d.ranges, ended: !!opts.ended, noAutoComplete: s.noAutoComplete }, at));
      if (!res || !res.record) { setRecord(s, null); return; } // removed from the library meanwhile
      s.record = res.record;
      s.head.stored(s.record, at);
      if (res && res.transition && res.transition.to === 'completed' && !opts.final) {
        C.feature('completion_toast_undo', 'exposed');
        C.toast('Marked complete', { featureId: 'completion_toast_undo', undo: async () => {
          C.feature('completion_toast_undo', 'used');
          s.noAutoComplete = true;
          await C.undoStatus(s.id, res.before, 'watch');
        } });
      }
    } catch (e) {
      s.head.failed();
      C.logEvent('progress_save_failed', { message: String(e && e.message || e).slice(0, 200) }, { videoId: s.id });
    }
  }

  /** Keep the page's data about the video while it's there: by endSession YouTube has often moved on to the next one. */
  function learn(s) {
    if (s.pageMeta) return;
    const m = playerResponse(s.id);
    if (m && m.originalTitle) { s.pageMeta = m; s.head.describe(m); }
  }

  // ---------- player events ----------
  function onTick() {
    const s = cur;
    if (!s || !video) return;
    const ad = adShowing();
    if (ad !== s.wasAd) {
      s.wasAd = ad; s.adChangedAt = Date.now();
      if (ad) C.logEvent('ad_shown', { positionSec: Math.round(s.head.positionSec || 0) }, { videoId: s.id });
    }
    learn(s);
    if (!s.head.observe(reading()) && !ad) return;
    if (!s.placed && !ad && s.head.positionSec != null) { s.placed = true; s.tracker.sample(Date.now(), s.head.positionSec, sampleState()); s.tracker.reposition(s.head.positionSec); }
    s.tracker.sample(Date.now(), video.currentTime, sampleState());
    const every = (s.settings.saveIntervalSec || 15) * 1000;
    if (isPlaying() && !ad && Date.now() - s.lastSaveAt >= every) saveProgress(s);
    if (!s.resumeChecked && s.infoLoaded && isPlaying() && !ad) maybeResumePrompt(s);
  }

  function finishSeek(s) {
    clearTimeout(s.seekTimer);
    if (s.seekFrom == null || cur !== s || !owns(s)) { s.seekFrom = null; return; }
    const from = s.seekFrom, to = s.seekTo;
    s.seekFrom = null;
    if (!isFinite(to) || Math.abs(to - from) < 1.5) return;
    // YouTube applying a &t= start (or its own resume) right after load is not my seek
    const urlStart = (U.parseVideoUrl(location.href) || {}).startSec || 0;
    if (from < 3 && Date.now() - s.startedAt < 20000 && (Math.abs(to - urlStart) < 3 || s.tracker.summary().playedSec < 3)) {
      s.head.moved(to); s.tracker.reposition(to); if (to > 10) s.ytRepositioned = true; return;
    }
    const seg = sponsor.classifySeek(from, to, s.segments, 1);
    if (seg) s.head.moved(to); else s.head.choose(to); // I chose where to watch from
    s.tracker.seek(from, to, !!seg);
    if (seg) C.logEvent('seek_auto_skip', { from: Math.round(from), to: Math.round(to), category: seg.category }, { videoId: s.id });
    else C.logEvent('seek', { from: Math.round(from), to: Math.round(to), delta: Math.round(to - from) }, { videoId: s.id });
    if (!seg) saveProgress(s);
  }

  function attachVideo(v) {
    if (video === v) return;
    video = v;
    const on = (t, fn) => v.addEventListener(t, C.guard('video_' + t, fn));
    on('timeupdate', () => { if (cur) cur.head.observe(reading()); });
    on('play', () => { if (cur && !adShowing()) C.logEvent('play', { positionSec: Math.round(v.currentTime) }, { videoId: cur.id }); });
    on('pause', () => {
      if (!cur || adShowing() || v.ended) return;
      C.logEvent('pause', { positionSec: Math.round(v.currentTime) }, { videoId: cur.id });
      saveProgress(cur);
    });
    // A seek is classified when it starts (currentTime is already the target during 'seeking'),
    // coalescing scrubs, and finalised on 'seeked' or after 1.2 s if 'seeked' never arrives.
    on('seeking', () => {
      const s = cur;
      if (!owns(s) || adShowing() || Date.now() - s.adChangedAt < 1500) return;
      if (s.seekFrom == null) {
        s.seekFrom = s.head.positionSec || 0;
        s.tracker.sample(Date.now(), s.seekFrom, sampleState());
      }
      s.seekTo = v.currentTime;
      clearTimeout(s.seekTimer);
      s.seekTimer = setTimeout(C.guard('seek_timeout', () => finishSeek(s)), 1200);
    });
    on('seeked', () => { if (cur && cur.seekFrom != null) { cur.seekTo = v.currentTime; finishSeek(cur); } });
    on('ratechange', () => { if (cur) C.logEvent('rate_change', { rate: v.playbackRate }, { videoId: cur.id }); });
    on('ended', () => {
      if (!owns(cur) || adShowing()) return;
      cur.tracker.sample(Date.now(), v.currentTime, sampleState());
      saveProgress(cur, { ended: true });
      eveningEnded(cur.id);
    });
  }

  // ---------- "Fill my evening": 10 s countdown to the next item ----------
  let countdown = null;
  let resumeCleanup = null;
  function clearResumePrompt() { if (resumeCleanup) { resumeCleanup(); resumeCleanup = null; } }
  function stopCountdown() { if (countdown) { clearInterval(countdown.timer); clearInterval(countdown.autonav); countdown.el.remove(); countdown = null; } }
  async function eveningEnded(id) {
    let r;
    try { r = await C.send({ type: 'eveningEnded', id }); } catch (e) { return; }
    if (!r || !r.run || r.done || !r.next) { if (r && r.done) C.toast('Evening run finished.'); return; }
    stopCountdown();
    // keep YouTube's own autoplay from taking over while ours counts down
    const cancelAutonav = () => { const b = first(document, 'autonavCancel'); if (b && b.offsetParent) b.click(); };
    cancelAutonav();
    let n = r.seconds || 10;
    const box = document.createElement('div');
    box.className = 'wl-countdown';
    box.setAttribute('role', 'alertdialog');
    box.setAttribute('aria-label', 'Next in your evening run');
    const line = document.createElement('div'); line.className = 'wl-cd-t';
    const title = document.createElement('div'); title.className = 'wl-cd-n'; title.textContent = r.next.title;
    const go = document.createElement('button'); go.type = 'button'; go.textContent = 'Play now';
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = 'Stop the run';
    const row = document.createElement('div'); row.className = 'wl-cd-b'; row.append(go, cancel);
    box.append(line, title, row);
    const draw = () => { line.textContent = `Next (${r.next.position} of ${r.next.n}) in ${n} s`; };
    draw();
    (first(document, 'player') || document.documentElement).appendChild(box);
    const advance = (via) => { stopCountdown(); C.send({ type: 'eveningAdvance', from: id, via }).catch(() => {}); };
    go.addEventListener('click', () => { C.feature('evening_countdown', 'used', { via: 'now' }); advance('now'); });
    cancel.addEventListener('click', () => { C.feature('evening_stop', 'used', { via: 'countdown' }); stopCountdown(); C.send({ type: 'eveningStop', reason: 'countdown_cancel', surface: 'watch' }).catch(() => {}); C.toast('Evening run stopped.'); });
    countdown = { el: box, timer: setInterval(() => { n--; if (n <= 0) advance('countdown'); else draw(); }, 1000), autonav: setInterval(cancelAutonav, 500) };
    C.feature('evening_countdown', 'exposed');
    go.focus();
  }
  // leaving the video (SPA navigation), replaying or seeking drops a countdown that no longer applies
  // (an ad after the video, or another <video> on the page, is neither)
  document.addEventListener('yt-navigate-start', () => { stopCountdown(); clearResumePrompt(); });
  for (const ev of ['seeking', 'play']) document.addEventListener(ev, (e) => { if (countdown && e.target === video && !adShowing()) stopCountdown(); }, true);

  document.addEventListener('visibilitychange', C.guard('visibility', () => {
    if (!cur) return;
    C.logEvent('visibility_change', { visible: visible(), playing: isPlaying() }, { videoId: cur.id });
    if (!visible()) saveProgress(cur);
  }));
  document.addEventListener('fullscreenchange', C.guard('fullscreen', () => {
    if (cur) C.logEvent('fullscreen_change', { fullscreen: !!document.fullscreenElement }, { videoId: cur.id });
  }));
  window.addEventListener('pagehide', () => { endSession('closed'); });
  window.addEventListener('pageshow', C.guard('pageshow', (e) => { if (e.persisted) onNavigate(); })); // back from the back/forward cache

  // ---------- resume prompt ----------
  function maybeResumePrompt(s) {
    s.resumeChecked = true;
    const r = s.record;
    if (!r || !s.settings.resumePrompt || r.status === 'completed') return;
    if (s.origin && s.origin.source === 'library') return;
    if ((r.positionSec || 0) < 30) return;
    if ((U.parseVideoUrl(location.href) || {}).startSec) return;
    setTimeout(C.guard('resume_prompt', () => {
      if (cur !== s || !video) return;
      if (Math.abs(video.currentTime - r.positionSec) < 15) { s.head.choose(); return; } // already there
      if (s.ytRepositioned) return; // YouTube resumed it somewhere else itself; the bookmark stays
      showResumePrompt(s, r.positionSec);
    }), 1500);
  }

  function showResumePrompt(s, pos) {
    clearResumePrompt();
    const player = first(document, 'player');
    if (!player) return;
    const target = model.resumeAt({ positionSec: pos }, s.settings);
    const box = document.createElement('div');
    box.className = 'wl-resume';
    const label = document.createElement('span');
    label.textContent = `Resume from ${format.clock(target)}?`;
    const yes = document.createElement('button'); yes.type = 'button'; yes.textContent = 'Resume';
    const no = document.createElement('button'); no.type = 'button'; no.className = 'wl-x'; no.textContent = '×'; no.title = 'No thanks';
    box.append(label, yes, no);
    player.appendChild(box);
    C.feature('resume_prompt', 'exposed');
    let done = false;
    const timer = setTimeout(() => close('ignored'), 12000);
    const close = (outcome) => {
      if (done) return; done = true; clearTimeout(timer); box.remove();
      if (resumeCleanup === cleanup) resumeCleanup = null;
      if (outcome !== 'ignored') s.head.choose(); // I chose: resume, or watch from here
      if (outcome === 'accepted') C.feature('resume_prompt', 'used', { outcome });
      else C.logEvent('friction', { kind: outcome === 'declined' ? 'resume_declined' : 'resume_ignored', featureId: 'resume_prompt' }, { videoId: s.id });
    };
    const cleanup = () => { if (done) return; done = true; clearTimeout(timer); box.remove(); };
    resumeCleanup = cleanup;
    for (const t of ['click', 'mousedown', 'pointerdown', 'dblclick']) box.addEventListener(t, (e) => e.stopPropagation());
    yes.addEventListener('click', () => { if (video) video.currentTime = target; close('accepted'); });
    no.addEventListener('click', () => close('declined'));
  }

  // ---------- library button next to Like/Share ----------
  let wrap = null;
  function renderButton() {
    if (C.surface() !== 'watch' || C.getSettings().watchButton === false) { if (wrap) { wrap.remove(); wrap = null; } return; }
    const id = U.videoIdFrom(location.href);
    if (!id) return;
    const bar = first(document, 'actionBar');
    if (!wrap) wrap = buildButton();
    if (bar && bar.parentElement) {
      if (wrap.previousElementSibling !== bar || wrap.classList.contains('wl-floating')) { wrap.classList.remove('wl-floating'); bar.insertAdjacentElement('afterend', wrap); }
    } else if (!wrap.isConnected) {
      wrap.classList.add('wl-floating');
      document.documentElement.appendChild(wrap);
    }
    const st = C.stateOf(id);
    const main = wrap.querySelector('.wl-wb-main');
    const label = st ? (st.status === 'completed' ? '✓ Watched' : st.status === 'in_progress' ? `✓ In library · ${st.pct}%` : '✓ In library') : '+ Library';
    // only touch the DOM when something changed (our MutationObserver would loop otherwise)
    if (main.textContent !== label) main.textContent = label;
    const title = st ? 'Options' + (C.chapterStrip(st) ? ' ' + C.chapterStrip(st).slice(3) : '') : 'Add to Watch Library';
    if (main.title !== title) main.title = title;
    if (wrap.dataset.saved !== (st ? '1' : '0')) wrap.dataset.saved = st ? '1' : '0';
    if (!wrap._exposedFor || wrap._exposedFor !== id) {
      wrap._exposedFor = id;
      C.feature('watch_add', 'exposed'); C.feature('watch_add_close', 'exposed');
    }
  }

  function buildButton() {
    const w = document.createElement('div');
    w.className = 'wl-wb';
    const main = document.createElement('button'); main.type = 'button'; main.className = 'wl-wb-main';
    const close = document.createElement('button'); close.type = 'button'; close.className = 'wl-wb-close';
    close.textContent = 'Add & close'; close.title = 'Save position and close this tab';
    w.append(main, close);
    for (const t of ['mousedown', 'pointerdown', 'dblclick']) w.addEventListener(t, (e) => e.stopPropagation());
    main.addEventListener('click', C.guard('watch_add', async (ev) => {
      ev.stopPropagation();
      const id = U.videoIdFrom(location.href);
      if (C.stateOf(id)) return openWatchMenu(main, id);
      C.feature('watch_add', 'used');
      const res = await addCurrent(false, 'watch_button');
      if (res) C.toast(res.created ? 'Added to library' : 'Already in library', res.created ? {
        featureId: 'watch_add', undo: () => C.send({ type: 'remove', id, source: 'undo_add', surface: 'watch' }),
      } : {});
    }));
    close.addEventListener('click', C.guard('watch_add_close', async (ev) => {
      ev.stopPropagation();
      C.feature('watch_add_close', 'used');
      await addCurrent(true, 'watch_add_close');
    }));
    return w;
  }

  function openWatchMenu(anchor, id) {
    const st = C.stateOf(id) || {};
    const items = [];
    const wrapItem = (label, fid, fn) => [label, () => {
      if (fid) C.feature(fid, 'used', { via: 'watch_menu' });
      return fn();
    }];
    if (st.status !== 'completed') items.push(wrapItem('Mark complete', 'item_complete', async () => {
      const res = await C.send({ type: 'status', id, action: 'complete', source: 'watch_menu', surface: 'watch' });
      if (cur && cur.id === id) cur.noAutoComplete = false;
      C.toast('Marked complete', { featureId: 'item_complete', undo: () => C.undoStatus(id, res.before, 'watch') });
    }));
    items.push(wrapItem('Reset progress', 'item_reset', async () => {
      const res = await C.send({ type: 'status', id, action: 'reset', source: 'watch_menu', surface: 'watch' });
      C.toast('Progress reset', { featureId: 'item_reset', undo: () => C.undoStatus(id, res.before, 'watch') });
    }));
    items.push(wrapItem('Open in library', null, () => C.send({ type: 'openLibrary', focus: id, surface: 'watch' })));
    items.push(wrapItem('Remove from library', 'item_remove', async () => {
      const rec = await C.send({ type: 'remove', id, source: 'watch_menu', surface: 'watch' });
      if (cur && cur.id === id) setRecord(cur, null);
      C.toast('Removed from library', { featureId: 'item_remove', undo: async () => {
        await C.send({ type: 'restore', record: rec, source: 'undo_remove', surface: 'watch' });
        if (cur && cur.id === id) setRecord(cur, rec);
      } });
    }));
    C.openMenu(anchor, items, { toggle: true, guardWhere: 'watch_menu', offsetY: 6, heightHint: 140, widthHint: 210 });
  }

  /** Save the current video (with position); optionally close the tab afterwards. */
  async function addCurrent(closeTab, source) {
    const id = U.videoIdFrom(location.href);
    if (!id) return null;
    const pos = video && !adShowing() && isFinite(video.currentTime) ? video.currentTime : (U.parseVideoUrl(location.href) || {}).startSec || 0;
    const pageMeta = playerResponse(id);
    if (closeTab) {
      if (video) video.pause();
      // save watched time first if it's already tracked, then end the session
      if (cur && cur.id === id && cur.record) await saveProgress(cur, { final: true });
      await endSession('add_close');
      await C.flush(true);
    }
    const res = await C.send({ type: 'add', id, positionSec: pos, source, surface: 'watch', pageMeta, closeTab, context: {} });
    if (!closeTab && cur && cur.id === id) setRecord(cur, res.record);
    return res;
  }

  browser.runtime.onMessage.addListener((m) => {
    if (m && m.type === 'cmdAddClose') {
      if (C.surface() !== 'watch') return Promise.resolve({ ok: false });
      C.feature('shortcut_add_close', 'used');
      return addCurrent(true, 'shortcut_add_close').then(() => ({ ok: true }), () => ({ ok: false }));
    }
    return undefined;
  });

  // ---------- navigation ----------
  const MINI_GRACE_MS = 2500;
  let leftAt = 0; // left the watch page, waiting to see whether the miniplayer takes over
  function onNavigate() {
    const id = currentId(); // still the same video when it moves to the miniplayer
    if (!id && cur && playerId() === cur.id) { // the miniplayer appears a moment after the page has changed
      leftAt = leftAt || Date.now();
      if (Date.now() - leftAt < MINI_GRACE_MS) { renderButton(); return; }
    }
    leftAt = 0;
    if (cur && cur.id !== id) endSession('navigated', id);
    if (id && (!cur || cur.id !== id)) {
      const v = first(document, 'video');
      if (v) attachVideo(v);
      startSession(id);
    }
    if (!tickTimer && id) tickTimer = setInterval(C.guard('tick', () => {
      const v = first(document, 'video');
      if (v && v !== video) attachVideo(v);
      if (C.surface() !== 'watch' && currentId() !== (cur && cur.id)) { onNavigate(); return; } // miniplayer closed, or moved on
      onTick();
    }), 1000);
    if (!id && tickTimer) { clearInterval(tickTimer); tickTimer = null; }
    renderButton();
  }
  document.addEventListener('yt-navigate-finish', C.guard('watch_nav', onNavigate));
  C.onIndex(C.guard('watch_index', () => { renderButton(); return adoptIfSaved(); }));
  let btnQueued = false;
  new MutationObserver(() => {
    if (btnQueued || C.surface() !== 'watch') return;
    btnQueued = true;
    setTimeout(() => { btnQueued = false; C.guard('watch_button', renderButton)(); }, 300);
  }).observe(document.documentElement, { childList: true, subtree: true });
  onNavigate();

  root.WLWatch = { currentTitle };
})(globalThis);
