const test = require('node:test');
const assert = require('node:assert/strict');
const I = require('../extension/lib/insights.js');

const DAY = 86400000;
const mon = new Date(2026, 11, 7, 12).getTime(); // Monday 7 Dec 2026, noon local

test('watch time per week sums playedSec, fills empty weeks with zero', () => {
  const s = [
    { ts: mon, data: { playedSec: 600 } }, { ts: mon + 2 * DAY, data: { playedSec: 300 } },
    { ts: mon + 14 * DAY, data: { playedSec: 60 } }, { ts: mon, data: { playedSec: 0 } },
  ];
  const w = I.watchTimePerWeek(s);
  assert.deepEqual(w.map((x) => x.v), [900, 0, 60]);
  assert.equal(new Date(w[0].t).getDay(), 1);
  const last4 = I.watchTimePerWeek(s, { weeks: 4, now: mon + 14 * DAY });
  assert.equal(last4.length, 4);
  assert.deepEqual(last4.map((x) => x.v), [0, 900, 0, 60]);
});

test('imported history counts plays, never Music', () => {
  const h = [{ ts: mon, data: { product: 'youtube' } }, { ts: mon, data: { product: 'music' } }];
  assert.equal(I.playsPerWeek(h)[0].v, 1);
});

test('arrivals group watch_start sources', () => {
  const a = I.arrivals([{ data: { source: 'library' } }, { data: { source: 'watch_sidebar' } }, { data: { source: 'end_screen' } }, { data: { source: 'search' } }]);
  assert.deepEqual(a.map((x) => [x.label, x.n]), [['Recommendations', 2], ['Library', 1], ['Search', 1]]);
  assert.equal(a[0].share, 0.5);
});

test('median add-to-finish ignores videos watched elsewhere', () => {
  const A = DAY; const r = [{ addedAt: A, completedAt: A + 2 * DAY }, { addedAt: A, completedAt: A + 4 * DAY }, { addedAt: A, completedAt: A + 9 * DAY }, { addedAt: A, completedAt: A + 100 * DAY, completedElsewhere: true }, { addedAt: A }];
  assert.deepEqual(I.addToFinish(r), { medianDays: 4, n: 3 });
  assert.equal(I.median([]), null);
  assert.equal(I.median([1, 2, 3, 10]), 2.5);
});

test('tabs over time: daily maximum; top channels by played time', () => {
  const t = I.tabsOverTime([{ ts: mon, data: { videoTabs: 40 } }, { ts: mon + 3600000, data: { videoTabs: 44 } }, { ts: mon + 2 * DAY, data: { videoTabs: 12 } }]);
  assert.deepEqual(t.map((x) => x.v), [44, 0, 12]);
  const c = I.topChannels([{ videoId: 'a', data: { playedSec: 100, channel: 'X' } }, { videoId: 'b', data: { playedSec: 500 } }, { videoId: 'a', data: { playedSec: 50, channel: 'X' } }], [{ id: 'b', channel: 'Y' }]);
  assert.deepEqual(c.map((x) => [x.label, x.sec, x.sessions]), [['Y', 500, 1], ['X', 150, 2]]);
});
