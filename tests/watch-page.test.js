/* The real content/watch.js against a fake player, clock and background (the real model). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
const EXT = path.join(__dirname, '..', 'extension');
const model = require('../extension/lib/model.js');
const { DEFAULTS } = require('../extension/lib/settings.js');
const A = 'AAAAAAAAAAA', B = 'BBBBBBBBBBB';
const rec = (id, o) => Object.assign(model.newRecord(id, 1), o);

function page(lib, opts) {
  let now = 1.7e12, timers = [], n = 0, ad = false, mini = false, indexFn = null;
  const { api = true, ...set } = opts || {};
  const cfg = Object.assign({}, DEFAULTS, { watchButton: false }, set);
  const listeners = {}, sent = [];
  const add = (t, f) => { (listeners[t] = listeners[t] || []).push(f); };
  const video = { currentTime: 0, duration: NaN, paused: false, ended: false, readyState: 4, seeking: false, playbackRate: 1, tagName: 'VIDEO', h: {},
    addEventListener(t, f) { (this.h[t] = this.h[t] || []).push(f); }, fire(t) { (this.h[t] || []).forEach((f) => f.call(this, {})); } };
  const player = { id: null, sec: null, live: false };
  const mp = { wrappedJSObject: { getVideoData: () => ({ video_id: player.id }),
    getPlayerResponse: () => player.id && { videoDetails: { videoId: player.id, title: 'T ' + player.id, lengthSeconds: String(player.sec || 0), isLive: player.live } } } };
  class FakeDate extends Date { constructor(...a) { if (a.length) super(...a); else super(now); } static now() { return now; } }
  const document = { visibilityState: 'visible', referrer: '', addEventListener: add, documentElement: {}, querySelector: () => null };
  const location = { href: '' };
  const g = { console, URL, JSON, Date: FakeDate, document, location, window: { addEventListener: add, wrappedJSObject: { JSON } }, MutationObserver: class { observe() {} },
    setTimeout: (f, ms) => { timers.push({ id: ++n, f, at: now + ms }); return n; }, clearTimeout: (id) => { timers = timers.filter((t) => t.id !== id); },
    setInterval: (f, ms) => { timers.push({ id: ++n, f, at: now + ms, every: ms }); return n; }, clearInterval: (id) => { timers = timers.filter((t) => t.id !== id); },
    browser: { runtime: { onMessage: { addListener() {} } } } };
  g.globalThis = g; vm.createContext(g);
  const run = (f) => vm.runInContext(fs.readFileSync(path.join(EXT, f), 'utf8'), g);
  for (const f of ['url', 'format', 'sponsor', 'model', 'session', 'playhead', 'parse']) run('lib/' + f + '.js');
  g.WLSel = { first: (r, k) => (k === 'video' ? video : k === 'adShowing' ? (ad ? {} : null) : k === 'player' ? (api ? mp : null) : k === 'miniplayer' ? (mini ? {} : null) : null) };
  const send = async (m) => {
    m = JSON.parse(JSON.stringify(m)); sent.push(m);
    if (m.type === 'watchInfo') return { record: lib[m.id] || null, segments: [], settings: cfg, origin: null };
    if (m.type === 'get') return lib[m.id] || null;
    if (m.type === 'progress') { if (!lib[m.id]) return { record: null }; const o = model.applyProgress(lib[m.id], m, cfg, now); lib[m.id] = o.record; return o; }
    return {};
  };
  const errors = [];
  g.WLC = { send, getSettings: () => cfg, logEvent: (type, d, e) => sent.push(Object.assign({ log: type }, d, e)), surface: () => g.WL.format.surfaceFromUrl(location.href), guard: (w, f) => f,
    feature() {}, toast() {}, onIndex: (f) => { indexFn = f; }, stateOf: (id) => (lib[id] ? { status: lib[id].status } : null), flush: async () => {}, reportError: (w, e) => errors.push([w, e]) };
  const settle = async () => { for (let i = 0; i < 10; i++) await null; await new Promise((r) => setImmediate(r)); };
  const fire = async (t, e) => { for (const f of listeners[t] || []) f(e || {}); await settle(); };
  const play = async (sec) => {
    for (let i = 0; i < sec; i++) {
      now += 1000;
      if (!video.paused) { video.currentTime += 1; video.fire('timeupdate'); }
      for (const t of [...timers].sort((a, b) => a.at - b.at)) if (t.at <= now && timers.includes(t)) { if (t.every) t.at = now + t.every; else timers = timers.filter((x) => x !== t); t.f(); }
      await settle();
    }
  };
  const load = (id, sec, pos) => { player.id = id; player.sec = sec; video.duration = sec; video.currentTime = pos || 0; };
  return { video, player, sent, document, errors, fire, play, load, settle, indexChanged: async () => { indexFn(); await settle(); },
    url: (id) => { location.href = id ? 'https://www.youtube.com/watch?v=' + id : 'https://www.youtube.com/'; }, setMini: (x) => { mini = x; },
    start: async () => { run('content/watch.js'); await settle(); }, progress: () => sent.filter((m) => m.type === 'progress') };
}
const open = async (lib, id, sec, opts) => { const p = page(lib, opts); p.url(id); p.load(id, sec); await p.start(); return p; };

// with the player's own API, and without it (its methods can be missing)
for (const api of [true, false]) {
  const t = (name, fn) => test(`${name}${api ? '' : ' (no player API)'}`, fn);

  t('an idle tab does not overwrite progress made elsewhere, nor undo a reset', async () => {
    const lib = { [A]: rec(A, { durationSec: 4000 }) }; const p = await open(lib, A, 4000, { api });
    await p.play(600); p.video.paused = true; p.video.fire('pause'); await p.settle();
    assert.equal(lib[A].positionSec, 600);
    lib[A] = Object.assign({}, lib[A], { positionSec: 3000 });
    p.document.visibilityState = 'hidden'; await p.fire('visibilitychange');
    assert.equal(lib[A].positionSec, 3000);
    lib[A] = model.manual(lib[A], 'reset', DEFAULTS); await p.fire('pagehide');
    assert.deepEqual([lib[A].positionSec, lib[A].status], [0, 'queued']);
    assert.deepEqual(p.errors, []);
  });

  t('a tab that plays on after newer progress elsewhere does not drag it back', async () => {
    const lib = { [A]: rec(A, { durationSec: 4000 }) }; const p = await open(lib, A, 4000, { api });
    await p.play(600); lib[A] = Object.assign({}, lib[A], { positionSec: 3000 });
    await p.play(60);
    assert.equal(lib[A].positionSec, 3000);
  });

  t('saved from elsewhere while watching: tracked from then on', async () => {
    const lib = {}; const p = await open(lib, A, 4000, { api });
    await p.play(60); lib[A] = rec(A, { durationSec: 4000 }); await p.indexChanged(); await p.play(600); await p.fire('pagehide');
    assert.equal(lib[A].positionSec, 660); assert.ok(lib[A].watchedSec > 640);
  });

  t('the next video starts clean while the element still holds the last one', async () => {
    const lib = { [B]: rec(B, { durationSec: 1000 }) }; const p = await open(lib, A, 4000, { api });
    p.video.currentTime = 1500; await p.play(5);
    p.url(B); await p.fire('yt-navigate-finish'); await p.play(1); // the element, and the player, still have A
    p.load(B, 1000); await p.play(300); await p.fire('pagehide');
    assert.ok(Math.abs(lib[B].positionSec - 300) < 2, String(lib[B].positionSec)); assert.equal(lib[B].status, 'in_progress');
    const sum = p.sent.find((m) => m.log === 'watch_summary' && m.videoId === B);
    assert.ok(sum.playedSec > 280 && sum.furthestSec <= 301, JSON.stringify([sum.playedSec, sum.furthestSec]));
  });

  t("the next video's opening seek does not move the last one", async () => {
    const lib = { [A]: rec(A, { durationSec: 4000 }) }; const p = await open(lib, A, 4000, { api });
    await p.play(1500);
    p.url(B); p.load(B, 900, 12); p.video.fire('seeking'); p.video.fire('seeked'); await p.settle(); await p.fire('yt-navigate-finish');
    assert.equal(lib[A].positionSec, 1500);
  });

  t('a player that is torn down does not reset the bookmark', async () => {
    const lib = { [A]: rec(A, { durationSec: 4000 }) }; const p = await open(lib, A, 4000, { api });
    await p.play(1500); p.video.duration = NaN; p.video.currentTime = 0; p.video.paused = true; p.video.fire('timeupdate'); await p.fire('pagehide');
    assert.equal(lib[A].positionSec, 1500);
  });

  t('seeking back on purpose is saved; back from the page cache, tracking goes on', async () => {
    const lib = { [A]: rec(A, { durationSec: 4000 }) }; const p = await open(lib, A, 4000, { api });
    await p.play(1000); p.video.currentTime = 200; p.video.fire('seeking'); p.video.fire('seeked'); await p.settle();
    assert.equal(lib[A].positionSec, 200);
    await p.fire('pagehide'); await p.fire('pageshow', { persisted: true }); await p.play(60);
    assert.ok(lib[A].positionSec >= 240, String(lib[A].positionSec));
  });
}

test('watching on in the miniplayer counts; closing it ends the session', async () => {
  const lib = { [A]: rec(A, { durationSec: 4000 }) }; const p = await open(lib, A, 4000);
  await p.play(60); p.url(null); await p.fire('yt-navigate-finish'); await p.play(1); p.setMini(true); await p.play(1200); // it opens just after the page changes
  assert.ok(lib[A].positionSec > 1200, String(lib[A].positionSec));
  p.setMini(false); await p.play(4);
  assert.equal(p.sent.filter((m) => m.log === 'watch_summary').length, 1);
});

test('track everything: judged by its own length, not the next video\'s', async () => {
  for (const [sec, watched, next, added] of [[600, 598, 3600, 0], [3600, 1200, 600, 1]]) {
    const p = await open({}, A, sec, { trackAll: true });
    await p.play(watched); p.url(B); p.load(B, next); await p.fire('yt-navigate-finish');
    assert.equal(p.sent.filter((m) => m.type === 'add').length, added);
  }
});

test('the live edge of a stream is not the end of a video', async () => {
  const lib = { [A]: rec(A, {}) }; const p = page(lib); p.url(A); p.load(A, 7200, 7190); p.player.live = true; await p.start(); await p.play(40);
  assert.ok(p.progress().length > 0); assert.equal(lib[A].status, 'in_progress');
});

test('track everything never brings back a video removed while it played', async () => {
  const lib = { [A]: rec(A, { durationSec: 4000 }) }; const p = await open(lib, A, 4000, { trackAll: true });
  await p.play(300); delete lib[A]; await p.play(300); await p.fire('pagehide');
  assert.equal(p.sent.filter((m) => m.type === 'add').length, 0);
});

test('page data a few seconds off: still tracked, and the end still completes it', async () => {
  const lib = { [A]: rec(A) }; const p = page(lib); p.url(A); p.load(A, 4000); p.player.sec = 3995; await p.start();
  await p.play(600); assert.ok(lib[A].positionSec >= 590, String(lib[A].positionSec));
  p.video.currentTime = 4000; p.video.paused = true; p.video.ended = true; p.video.fire('ended'); await p.settle();
  assert.equal(lib[A].status, 'completed');
});
