const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('../extension/lib/history.js');

const ev = (type, videoId, ts, data) => ({ type, videoId, ts, data: data || {} });

test('one row per video, newest first; titles from the latest event; local + imported merged', () => {
  const rows = H.aggregate([
    ev('historical_watch', 'aaaaaaaaaaa', 100, { product: 'youtube', title: 'Old title', channel: 'Chan' }),
    ev('historical_watch', 'aaaaaaaaaaa', 300, { product: 'youtube', title: 'New title' }),
    ev('watch_summary', 'aaaaaaaaaaa', 310, { playedSec: 600, durationSec: 1200 }),
    ev('historical_watch', 'bbbbbbbbbbb', 200, { product: 'youtube', title: null }),
  ]);
  assert.deepEqual(rows.map((r) => r.id), ['aaaaaaaaaaa', 'bbbbbbbbbbb']);
  const a = rows[0];
  assert.equal(a.title, 'New title'); assert.equal(a.channel, 'Chan'); assert.equal(a.count, 3);
  assert.equal(a.here, true); assert.equal(a.elsewhere, true); assert.equal(a.playedSec, 600); assert.equal(a.durationSec, 1200);
  assert.equal(a.firstTs, 100); assert.equal(a.lastTs, 310);
  assert.equal(rows[1].title, null);
});

test('Music never included; short local sessions ignored; library videos excluded', () => {
  const evs = [
    ev('historical_watch', 'mmmmmmmmmmm', 100, { product: 'music', title: 'Song' }),
    ev('watch_summary', 'sssssssssss', 100, { playedSec: 3 }),
    ev('historical_watch', 'lllllllllll', 100, { product: 'youtube' }),
    ev('watch_start', 'xxxxxxxxxxx', 100, {}),
  ];
  assert.deepEqual(H.aggregate(evs, { excludeIds: new Set(['lllllllllll']) }), []);
  assert.deepEqual(H.aggregate(evs, { includeMusic: true }).map((r) => r.id), ['lllllllllll']);
});

test('search matches title, channel and id', () => {
  const r = { id: 'aaaaaaaaaaa', title: 'Building a CPU', channel: 'Bench Electronics' };
  assert.ok(H.matches(r, 'cpu bench'));
  assert.ok(H.matches(r, 'aaaaaaaaaaa'));
  assert.ok(!H.matches(r, 'gpu'));
});

test('rows say when a video was only partly watched; marked complete makes no row of its own', () => {
  const rows = H.aggregate([
    ev('historical_watch', 'ppppppppppp', 100, { source: 'youtube_history', pct: 53 }),
    ev('historical_watch', 'fffffffffff', 90, { source: 'youtube_history', pct: 53 }),
    ev('status_changed', 'fffffffffff', 95, { to: 'completed' }),
    ev('status_changed', 'zzzzzzzzzzz', 95, { to: 'completed' }),
  ], { settings: { completePct: 90 } });
  assert.deepEqual(rows.map((r) => [r.id, r.partial, r.pct]), [['ppppppppppp', true, 53], ['fffffffffff', false, 100]]);
});
