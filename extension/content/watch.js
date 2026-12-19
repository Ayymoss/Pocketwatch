/* Watch page: library button (Add / Add & close), progress tracking, resume prompt, watch-session log. */
(function (root) {
  const { url: U, format, sponsor, session: SESS, parse } = root.WL;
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
  /** Is the <video> still showing session s's video? (Guards against SPA navigation races.) */
  function sameVideo(s) {
    if (!s || !video || U.videoIdFrom(location.href) !== s.id) return false;
    return !s.dur || !isFinite(video.duration) || Math.abs(video.duration - s.dur) < 3;
  }

  // ---------- sessions ----------
  async function startSession(id) {
    const s = {
      id, startedAt: Date.now(), tracker: SESS.createTracker({ startPos: video ? video.currentTime : 0 }),
      record: null, segments: [], settings: C.getSettings(), origin: null, tracked: false,
      lastPos: video ? video.currentTime : 0, seekFrom: null, lastSaveAt: Date.now(), wasAd: false, adChangedAt: 0,
      noAutoComplete: false, resumeChecked: false, ended: false, started: false, infoLoaded: false,
      authoritative: false, // may this session move the saved position backwards? (see model.applyProgress)
    };
    cur = s;
    let info = null;
    try { info = await C.send({ type: 'watchInfo', id }); } catch (e) { C.reportError('watchInfo', e); }
    if (cur !== s) return;
    if (info) {
      s.record = info.record; s.segments = info.segments || []; s.settings = info.settings || s.settings; s.origin = info.origin;
      if (info.segmentsPending) setTimeout(() => {
        if (cur !== s) return;
        C.send({ type: 'watchInfo', id }).then((i2) => { if (cur === s && i2 && i2.segments) s.segments = i2.segments; }).catch(() => {});
      }, 5000);
    }
    s.infoLoaded = true;
    // No real bookmark yet: nothing to protect. Otherwise authority is earned in onTick once playback
    // actually reaches the saved spot (opening from the library seeks there a moment after load).
    if (s.record && (s.record.positionSec || 0) < 30) s.authoritative = true;
    s.tracked = !!s.record || !!s.settings.trackAll;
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
  }

  async function endSession(reason, nextVideoId) {
    const s = cur;
    if (!s) return;
    cur = null;
    lastEndReason = reason;
    if (video && !s.wasAd && sameVideo(s)) s.tracker.sample(Date.now(), video.currentTime, sampleState());
    const sum = s.tracker.summary();
    C.logEvent('watch_end', { reason, nextVideoId: nextVideoId || null, positionSec: video ? Math.round(video.currentTime) : null, durationMs: Date.now() - s.startedAt }, { videoId: s.id });
    // what it was, from page data (never the DOM: DeArrow rewrites titles there), for the History view
    const pm = (sameVideo(s) && playerResponse(s.id)) || s.pageMeta || {};
    C.logEvent('watch_summary', Object.assign({ reason, inLibrary: !!s.record, source: s.origin && s.origin.source,
      title: pm.originalTitle || null, channel: pm.channel || null, channelId: pm.channelId || null, durationSec: pm.durationSec || (s.dur ? Math.round(s.dur) : null), rate: video ? video.playbackRate : null }, sum), { videoId: s.id });
    if (s.tracked && s.record) await saveProgress(s, { final: true });
    else if (!s.record && s.settings.trackAll && reason !== 'add_close') {
      const dur = video && isFinite(video.duration) ? video.duration : null;
      const thr = Math.max(s.settings.startedMinSec || 60, (dur || 0) * 0.02);
      const done = dur && sum.furthestSec >= Math.max(dur * (s.settings.completePct / 100), dur - s.settings.completeTailSec);
      if (sum.playedSec > thr && !done) {
        C.send({ type: 'add', id: s.id, positionSec: sum.furthestSec, source: 'auto_track', surface: 'watch', pageMeta: playerResponse(s.id) }).catch(() => {});
      }
    }
    C.flush(true);
  }

  function sampleState() {
    return { playing: isPlaying(), visible: visible(), ad: adShowing(), rate: video ? video.playbackRate : 1 };
  }

  async function saveProgress(s, opts) {
    opts = opts || {};
    if (!s.tracked || !video || (adShowing() && !opts.final)) return;
    const live = !opts.final && sameVideo(s);
    const pos = live ? video.currentTime : s.lastPos;
    if (!isFinite(pos)) return;
    const d = s.tracker.take();
    s.lastSaveAt = Date.now();
    const msg = {
      type: 'progress', id: s.id, positionSec: pos, watchedDelta: d.playedSec, ranges: d.ranges,
      durationSec: live && isFinite(video.duration) ? Math.round(video.duration) : (s.dur ? Math.round(s.dur) : null), ended: !!opts.ended, noAutoComplete: s.noAutoComplete,
      authoritative: s.authoritative,
    };
    if (!s.record) {
      // trackAll and not yet in the library: only save once it is added
      return;
    }
    try {
      const res = await C.send(msg);
      if (res && res.record) s.record = res.record;
      if (res && res.transition && res.transition.to === 'completed' && !opts.final) {
        C.feature('completion_toast_undo', 'exposed');
        C.toast('Marked complete', { featureId: 'completion_toast_undo', undo: async () => {
          C.feature('completion_toast_undo', 'used');
          s.noAutoComplete = true;
          await C.send({ type: 'status', id: s.id, action: 'uncomplete', source: 'undo_auto_complete', surface: 'watch' });
        } });
      }
    } catch (e) {
      C.logEvent('progress_save_failed', { message: String(e && e.message || e).slice(0, 200) }, { videoId: s.id });
    }
  }

  // ---------- player events ----------
  function onTick() {
    const s = cur;
    if (!s || !video) return;
    const ad = adShowing();
    if (ad !== s.wasAd) {
      s.wasAd = ad; s.adChangedAt = Date.now();
      if (ad) C.logEvent('ad_shown', { positionSec: Math.round(s.lastPos) }, { videoId: s.id });
    }
    if (!sameVideo(s)) return;
    if (!ad && isFinite(video.duration) && video.duration > 0) s.dur = video.duration;
    // keep the title while the page still has it: by endSession YouTube has often moved on to the next video
    if (!s.pageMeta || !s.pageMeta.originalTitle) { const m = playerResponse(s.id); if (m && m.originalTitle) s.pageMeta = m; }
    s.tracker.sample(Date.now(), video.currentTime, sampleState());
    if (!ad && !video.seeking) s.lastPos = video.currentTime;
    if (!s.authoritative && s.record && !ad && !video.seeking && isPlaying() && Math.abs(video.currentTime - (s.record.positionSec || 0)) < 30) s.authoritative = true;
    const every = (s.settings.saveIntervalSec || 15) * 1000;
    if (isPlaying() && !ad && Date.now() - s.lastSaveAt >= every) saveProgress(s);
    if (!s.resumeChecked && s.infoLoaded && isPlaying() && !ad) maybeResumePrompt(s);
  }

  function finishSeek(s) {
    clearTimeout(s.seekTimer);
    if (s.seekFrom == null || cur !== s) { s.seekFrom = null; return; }
    const from = s.seekFrom, to = s.seekTo;
    s.seekFrom = null;
    if (!isFinite(to) || Math.abs(to - from) < 1.5) return;
    // YouTube applying a &t= start (or its own resume) right after load is not my seek
    const urlStart = (U.parseVideoUrl(location.href) || {}).startSec || 0;
    if (from < 3 && Date.now() - s.startedAt < 20000 && (Math.abs(to - urlStart) < 3 || s.tracker.summary().playedSec < 3)) {
      s.lastPos = to; s.tracker.reposition(to); if (to > 10) s.ytRepositioned = true; return;
    }
    const seg = sponsor.classifySeek(from, to, s.segments, 1);
    if (!seg) s.authoritative = true; // I chose where to watch from
    s.tracker.seek(from, to, !!seg);
    s.lastPos = to;
    if (seg) C.logEvent('seek_auto_skip', { from: Math.round(from), to: Math.round(to), category: seg.category }, { videoId: s.id });
    else C.logEvent('seek', { from: Math.round(from), to: Math.round(to), delta: Math.round(to - from) }, { videoId: s.id });
    if (!seg) saveProgress(s);
  }

  function attachVideo(v) {
    if (video === v) return;
    video = v;
    const on = (t, fn) => v.addEventListener(t, C.guard('video_' + t, fn));
    on('timeupdate', () => { if (cur && !adShowing() && !v.seeking && sameVideo(cur)) cur.lastPos = v.currentTime; });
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
      if (!s || adShowing() || Date.now() - s.adChangedAt < 1500) return;
      if (s.seekFrom == null) {
        s.seekFrom = s.lastPos;
        s.tracker.sample(Date.now(), s.lastPos, sampleState());
      }
      s.seekTo = v.currentTime;
      clearTimeout(s.seekTimer);
      s.seekTimer = setTimeout(C.guard('seek_timeout', () => finishSeek(s)), 1200);
    });
    on('seeked', () => { if (cur && cur.seekFrom != null) { cur.seekTo = v.currentTime; finishSeek(cur); } });
    on('ratechange', () => { if (cur) C.logEvent('rate_change', { rate: v.playbackRate }, { videoId: cur.id }); });
    on('ended', () => {
      if (!cur || adShowing()) return;
      cur.tracker.sample(Date.now(), v.currentTime, sampleState());
      saveProgress(cur, { ended: true });
      eveningEnded(cur.id);
    });
  }

  // ---------- "Fill my evening": 10 s countdown to the next item ----------
  let countdown = null;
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
    (document.querySelector('#movie_player') || document.documentElement).appendChild(box);
    const advance = (via) => { stopCountdown(); C.send({ type: 'eveningAdvance', from: id, via }).catch(() => {}); };
    go.addEventListener('click', () => { C.feature('evening_countdown', 'used', { via: 'now' }); advance('now'); });
    cancel.addEventListener('click', () => { C.feature('evening_stop', 'used', { via: 'countdown' }); stopCountdown(); C.send({ type: 'eveningStop', reason: 'countdown_cancel', surface: 'watch' }).catch(() => {}); C.toast('Evening run stopped.'); });
    countdown = { el: box, timer: setInterval(() => { n--; if (n <= 0) advance('countdown'); else draw(); }, 1000), autonav: setInterval(cancelAutonav, 500) };
    C.feature('evening_countdown', 'exposed');
    go.focus();
  }
  // leaving the video (SPA navigation), replaying or seeking drops a countdown that no longer applies
  document.addEventListener('yt-navigate-start', stopCountdown);
  for (const ev of ['seeking', 'play']) document.addEventListener(ev, (e) => { if (countdown && e.target && e.target.tagName === 'VIDEO') stopCountdown(); }, true);

  document.addEventListener('visibilitychange', C.guard('visibility', () => {
    if (!cur) return;
    C.logEvent('visibility_change', { visible: visible(), playing: isPlaying() }, { videoId: cur.id });
    if (!visible()) saveProgress(cur);
  }));
  document.addEventListener('fullscreenchange', C.guard('fullscreen', () => {
    if (cur) C.logEvent('fullscreen_change', { fullscreen: !!document.fullscreenElement }, { videoId: cur.id });
  }));
  window.addEventListener('pagehide', () => { endSession('closed'); });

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
      if (Math.abs(video.currentTime - r.positionSec) < 15) { s.authoritative = true; return; } // already there
      if (s.ytRepositioned) return; // YouTube resumed it somewhere else itself; the bookmark stays
      showResumePrompt(s, r.positionSec);
    }), 1500);
  }

  function showResumePrompt(s, pos) {
    const player = first(document, 'player');
    if (!player) return;
    const target = Math.max(0, pos - (s.settings.resumeRewindSec || 5));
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
    const close = (outcome) => {
      if (done) return; done = true; box.remove();
      if (outcome !== 'ignored') s.authoritative = true; // I chose: resume, or watch from here
      if (outcome === 'accepted') C.feature('resume_prompt', 'used', { outcome });
      else C.logEvent('friction', { kind: outcome === 'declined' ? 'resume_declined' : 'resume_ignored', featureId: 'resume_prompt' }, { videoId: s.id });
    };
    for (const t of ['click', 'mousedown', 'pointerdown', 'dblclick']) box.addEventListener(t, (e) => e.stopPropagation());
    yes.addEventListener('click', () => { if (video) video.currentTime = target; close('accepted'); });
    no.addEventListener('click', () => close('declined'));
    setTimeout(() => close('ignored'), 12000);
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

  let menu = null;
  function openWatchMenu(anchor, id) {
    if (menu) { menu.remove(); menu = null; return; }
    menu = document.createElement('div');
    menu.className = 'wl-menu';
    const st = C.stateOf(id) || {};
    const items = [];
    if (st.status !== 'completed') items.push(['Mark complete', 'item_complete', async () => {
      await C.send({ type: 'status', id, action: 'complete', source: 'watch_menu', surface: 'watch' });
      if (cur && cur.id === id) cur.noAutoComplete = false;
      C.toast('Marked complete', { featureId: 'item_complete', undo: () => C.send({ type: 'status', id, action: 'uncomplete', source: 'undo', surface: 'watch' }) });
    }]);
    items.push(['Reset progress', 'item_reset', async () => {
      const before = await C.send({ type: 'get', id });
      await C.send({ type: 'status', id, action: 'reset', source: 'watch_menu', surface: 'watch' });
      C.toast('Progress reset', { featureId: 'item_reset', undo: () => C.send({ type: 'restore', record: before, source: 'undo_reset', surface: 'watch' }) });
    }]);
    items.push(['Open in library', null, () => C.send({ type: 'openLibrary', focus: id, surface: 'watch' })]);
    items.push(['Remove from library', 'item_remove', async () => {
      const rec = await C.send({ type: 'remove', id, source: 'watch_menu', surface: 'watch' });
      if (cur && cur.id === id) { cur.record = null; cur.tracked = !!cur.settings.trackAll; }
      C.toast('Removed from library', { featureId: 'item_remove', undo: async () => {
        await C.send({ type: 'restore', record: rec, source: 'undo_remove', surface: 'watch' });
        if (cur && cur.id === id) { cur.record = rec; cur.tracked = true; }
      } });
    }]);
    for (const [label, fid, fn] of items) {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = label;
      b.addEventListener('click', C.guard('watch_menu', (ev) => { ev.stopPropagation(); if (fid) C.feature(fid, 'used', { via: 'watch_menu' }); menu.remove(); menu = null; return fn(); }));
      menu.appendChild(b);
    }
    const r = anchor.getBoundingClientRect();
    menu.style.top = Math.round(r.bottom + 6) + 'px';
    menu.style.left = Math.round(Math.max(8, Math.min(window.innerWidth - 210, r.left))) + 'px';
    document.documentElement.appendChild(menu);
    setTimeout(() => document.addEventListener('click', () => { if (menu) { menu.remove(); menu = null; } }, { once: true, capture: true }), 0);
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
    if (!closeTab && cur && cur.id === id) { cur.record = res.record; cur.tracked = true; }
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
  function onNavigate() {
    const id = C.surface() === 'watch' ? U.videoIdFrom(location.href) : null;
    if (cur && cur.id !== id) endSession('navigated', id);
    if (id && (!cur || cur.id !== id)) {
      const v = first(document, 'video');
      if (v) attachVideo(v);
      startSession(id);
    }
    if (!tickTimer && id) tickTimer = setInterval(C.guard('tick', () => {
      const v = first(document, 'video');
      if (v && v !== video) attachVideo(v);
      onTick();
    }), 1000);
    if (!id && tickTimer) { clearInterval(tickTimer); tickTimer = null; }
    renderButton();
  }
  document.addEventListener('yt-navigate-finish', C.guard('watch_nav', onNavigate));
  C.onIndex(() => renderButton());
  let btnQueued = false;
  new MutationObserver(() => {
    if (btnQueued || C.surface() !== 'watch') return;
    btnQueued = true;
    setTimeout(() => { btnQueued = false; C.guard('watch_button', renderButton)(); }, 300);
  }).observe(document.documentElement, { childList: true, subtree: true });
  onNavigate();

  root.WLWatch = { currentTitle };
})(globalThis);
