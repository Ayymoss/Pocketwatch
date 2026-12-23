const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('../extension/lib/watched.js');
const S = require('../extension/lib/settings.js');
const SRC = require('../extension/lib/sources.js');
const { HISTORY, WATCHED } = SRC;

const cfg = S.withDefaults({});
const ev = (type, ts, data) => ({ type, ts, videoId: 'abcdefghijk', data });

test('a watch here counts from history.MIN_PLAYED_SEC (same as the Completed view), with how far', () => {
  assert.equal(W.fromEvent(ev('watch_summary', 1, { reason: 'navigate', playedSec: 5, furthestSec: 5, durationSec: 600 }), cfg), null);
  assert.deepEqual(W.fromEvent(ev('watch_summary', 2, { reason: 'navigate', playedSec: 300, furthestSec: 300, durationSec: 600 }), cfg), { ts: 2, source: WATCHED.HERE, pct: 50 });
  assert.deepEqual(W.fromEvent(ev('watch_summary', 4, { reason: 'ended', playedSec: 600, furthestSec: 0, durationSec: null }), cfg), { ts: 4, source: WATCHED.HERE, pct: 100 });
  assert.deepEqual(W.fromEvent(ev('watch_summary', 5, { reason: 'close', playedSec: 60, furthestSec: 100, durationSec: null }), cfg), { ts: 5, source: WATCHED.HERE, pct: null });
});

test('every YouTube history entry counts (Takeout or synced, any %); Music never', () => {
  assert.deepEqual(W.fromEvent(ev('historical_watch', 1, { imported: true, source: HISTORY.TAKEOUT_HTML, product: 'youtube' }), cfg), { ts: 1, source: WATCHED.TAKEOUT, pct: null });
  assert.equal(W.fromEvent(ev('historical_watch', 1, { imported: true, source: HISTORY.TAKEOUT_HTML, product: 'music' }), cfg), null);
  assert.deepEqual(W.fromEvent(ev('historical_watch', 1, { imported: false, source: HISTORY.YOUTUBE_HISTORY, pct: 40 }), cfg), { ts: 1, source: WATCHED.YOUTUBE_HISTORY, pct: 40 });
  assert.deepEqual(W.fromEvent(ev('historical_watch', 1, { imported: false, source: HISTORY.YOUTUBE_HISTORY, pct: null }), cfg), { ts: 1, source: WATCHED.YOUTUBE_HISTORY, pct: null });
});

test('marked complete once (e.g. later removed from the library) counts', () => {
  assert.equal(W.fromEvent(ev('status_changed', 7, { from: 'in_progress', to: 'completed' }), cfg).source, WATCHED.LIBRARY);
  assert.equal(W.fromEvent(ev('status_changed', 7, { from: 'queued', to: 'in_progress' }), cfg), null);
});

test('fromEvents picks the latest qualifying watch; none → null', () => {
  const list = [
    ev('historical_watch', 10, { imported: true, source: HISTORY.TAKEOUT_HTML, product: 'youtube' }),
    ev('watch_summary', 30, { reason: 'navigate', playedSec: 3, furthestSec: 10, durationSec: 600 }),
    ev('watch_summary', 20, { reason: 'ended', playedSec: 600, furthestSec: 600, durationSec: 600 }),
  ];
  assert.deepEqual(W.fromEvents(list, cfg), { ts: 20, source: WATCHED.HERE, pct: 100, partial: false });
  assert.equal(W.fromEvents([list[1]], cfg), null);
  assert.equal(W.fromEvents([], cfg), null);
});

test('sources: every Takeout format and the sync map to a WATCHED value, and every WATCHED value has a label', () => {
  for (const v of Object.values(HISTORY)) assert.ok(SRC.WATCHED_FROM_HISTORY[v], 'unmapped history source ' + v);
  for (const v of Object.values(WATCHED)) assert.equal(typeof SRC.WATCHED_LABEL[v], 'string', 'no label for ' + v);
  assert.ok(Object.isFrozen(HISTORY) && Object.isFrozen(WATCHED));
  for (const v of [HISTORY.TAKEOUT_HTML, HISTORY.TAKEOUT_JSON, HISTORY.TAKEOUT]) {
    assert.equal(W.fromEvent(ev('historical_watch', 1, { imported: true, source: v, product: 'youtube' }), cfg).source, WATCHED.TAKEOUT);
  }
});

test('partly watched is not watched: furthest reading decides, against completePct', () => {
  const H = 3600e3, noon = new Date(2026, 11, 23, 12).getTime();
  const yt = (ts, pct) => ev('historical_watch', ts, { source: HISTORY.YOUTUBE_HISTORY, pct });
  const at = (list, c) => { const r = W.fromEvents(list, c || cfg); return [r.partial, r.pct]; };
  assert.deepEqual(at([yt(noon, 53)]), [true, 53]);
  assert.deepEqual(at([yt(noon, 90)]), [false, 90]);
  assert.deepEqual(at([yt(noon, 53)], S.withDefaults({ completePct: 50 })), [false, 53]);
  assert.deepEqual(at([yt(noon - 48 * H, 100), yt(noon, 20)]), [false, 100]); // finished before, rewatching
  // not known how far: counts as watched, unless the same day has a reading
  assert.deepEqual(at([yt(noon, null)]), [false, null]);
  const takeout = (ts) => ev('historical_watch', ts, { source: HISTORY.TAKEOUT_HTML, product: 'youtube' });
  assert.deepEqual(at([takeout(noon - H), yt(noon, 53)]), [true, 53]);
  assert.deepEqual(at([takeout(noon - 72 * H), yt(noon, 53)]), [false, 53]);
  assert.deepEqual(at([yt(noon, 53), ev('status_changed', noon, { to: 'completed' })]), [false, 100]);
});
