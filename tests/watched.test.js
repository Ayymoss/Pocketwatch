const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('../extension/lib/watched.js');
const S = require('../extension/lib/settings.js');

const cfg = S.withDefaults({});
const ev = (type, ts, data) => ({ type, ts, videoId: 'abcdefghijk', data });

test('a watch here counts only once it reached the completion point', () => {
  assert.equal(W.fromEvent(ev('watch_summary', 1, { reason: 'navigate', furthestSec: 300, durationSec: 600 }), cfg), null);
  assert.deepEqual(W.fromEvent(ev('watch_summary', 2, { reason: 'navigate', furthestSec: 560, durationSec: 600 }), cfg), { ts: 2, source: 'here', pct: 93 });
  // the last two minutes count as the end (completeTailSec)
  assert.equal(W.fromEvent(ev('watch_summary', 3, { reason: 'close', furthestSec: 2000, durationSec: 2100 }), cfg).source, 'here');
  assert.deepEqual(W.fromEvent(ev('watch_summary', 4, { reason: 'ended', furthestSec: 0, durationSec: null }), cfg), { ts: 4, source: 'here', pct: 100 });
  assert.equal(W.fromEvent(ev('watch_summary', 5, { reason: 'close', furthestSec: 100, durationSec: null }), cfg), null);
});

test('Takeout entries count; YouTube history counts at completePct; Music never', () => {
  assert.deepEqual(W.fromEvent(ev('historical_watch', 1, { imported: true, source: 'takeout', product: 'youtube' }), cfg), { ts: 1, source: 'takeout', pct: null });
  assert.equal(W.fromEvent(ev('historical_watch', 1, { imported: true, source: 'takeout', product: 'music' }), cfg), null);
  assert.equal(W.fromEvent(ev('historical_watch', 1, { imported: false, source: 'youtube_history', pct: 40 }), cfg), null);
  assert.equal(W.fromEvent(ev('historical_watch', 1, { imported: false, source: 'youtube_history', pct: null }), cfg), null);
  assert.deepEqual(W.fromEvent(ev('historical_watch', 1, { imported: false, source: 'youtube_history', pct: 95 }), cfg), { ts: 1, source: 'other_device', pct: 95 });
});

test('marked complete once (e.g. later removed from the library) counts', () => {
  assert.equal(W.fromEvent(ev('status_changed', 7, { from: 'in_progress', to: 'completed' }), cfg).source, 'library');
  assert.equal(W.fromEvent(ev('status_changed', 7, { from: 'queued', to: 'in_progress' }), cfg), null);
});

test('fromEvents picks the latest qualifying watch; none → null', () => {
  const list = [
    ev('historical_watch', 10, { imported: true, source: 'takeout', product: 'youtube' }),
    ev('watch_summary', 30, { reason: 'navigate', furthestSec: 10, durationSec: 600 }),
    ev('watch_summary', 20, { reason: 'ended', furthestSec: 600, durationSec: 600 }),
  ];
  assert.deepEqual(W.fromEvents(list, cfg), { ts: 20, source: 'here', pct: 100 });
  assert.equal(W.fromEvents([list[1]], cfg), null);
  assert.equal(W.fromEvents([], cfg), null);
});
