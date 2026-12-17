const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../extension/lib/evening.js');
const S = require('../extension/lib/series.js');
const settings = require('../extension/lib/settings.js').DEFAULTS;

let n = 0;
const rec = (o) => Object.assign({ id: 'e' + String(++n).padStart(10, '0'), status: 'queued', addedAt: n, positionSec: 0, channel: 'C' + n, channelId: 'UC' + n }, o);
const seq = (vals) => { let i = 0; return () => vals[i++ % vals.length]; };

test('run order: continue first, then the next parts of started series in order, then mixed picks; fits the budget', () => {
  const cont = rec({ status: 'in_progress', durationSec: 1800, positionSec: 900, lastWatchedAt: 10 }); // 15 min left
  const p1 = rec({ channel: 'B', channelId: 'UB', originalTitle: 'Rust in a week day 1', status: 'completed', durationSec: 1200 });
  const p2 = rec({ channel: 'B', channelId: 'UB', originalTitle: 'Rust in a week day 2', durationSec: 1200 });
  const p3 = rec({ channel: 'B', channelId: 'UB', originalTitle: 'Rust in a week day 3', durationSec: 1200 });
  const long = rec({ durationSec: 3000 }), short = rec({ durationSec: 400 }), huge = rec({ durationSec: 4 * 3600 });
  const all = [p3, long, short, huge, p2, cont, p1];
  const run = E.build(all, settings, { budgetSec: 2 * 3600, built: S.build(all), rng: seq([0]) });
  assert.deepEqual(run.items.map((x) => x.reason), ['continue', 'series', 'series', 'pick', 'pick']);
  assert.deepEqual(run.items.slice(0, 3).map((x) => x.id), [cont.id, p2.id, p3.id]);
  assert.equal(run.items[3].id, long.id); // longer first
  assert.equal(run.items[4].id, short.id);
  assert.ok(run.totalSec <= 2 * 3600 * E.SLACK);
  assert.ok(!run.items.some((x) => x.id === huge.id));
});

test('series parts never come out of order, even as picks', () => {
  const a = rec({ channel: 'D', channelId: 'UD', originalTitle: 'Synth build part 1', durationSec: 900 });
  const b = rec({ channel: 'D', channelId: 'UD', originalTitle: 'Synth build part 2', durationSec: 900 });
  const all = [b, a];
  const run = E.build(all, settings, { budgetSec: 3600, built: S.build(all), rng: seq([0]) });
  assert.deepEqual(run.items.map((x) => x.id), [a.id, b.id]);
  const short = E.build(all, settings, { budgetSec: 1000, built: S.build(all), rng: seq([0]) });
  assert.deepEqual(short.items.map((x) => x.id), [a.id]);
});

test('moods, filter, swap and remove', () => {
  const recs = [rec({ durationSec: 600 }), rec({ durationSec: 700 }), rec({ durationSec: 2400 }), rec({ durationSec: 2500 })];
  const light = E.build(recs, settings, { budgetSec: 3600, mood: 'light', rng: seq([0]) });
  assert.ok(light.items.every((x) => x.leftSec <= 900));
  const long = E.build(recs, settings, { budgetSec: 3600, mood: 'long', rng: seq([0]) });
  assert.ok(long.items.length === 1 && long.items[0].leftSec >= 1200);
  const filtered = E.build(recs, settings, { budgetSec: 3600, filter: (r) => r.id === recs[0].id });
  assert.deepEqual(filtered.items.map((x) => x.id), [recs[0].id]);
  const run = E.build(recs, settings, { budgetSec: 3000, rng: seq([0]) });
  const sw = E.swap(run, 0, recs, settings, { rng: seq([0]) });
  assert.ok(sw && sw.items[0].id !== run.items[0].id && sw.items[0].reason === 'swap');
  assert.ok(!sw.items.slice(1).some((x) => x.id === sw.items[0].id));
  assert.ok(sw.totalSec <= 3000 * E.SLACK);
  const rm = E.remove(run, 0);
  assert.equal(rm.items.length, run.items.length - 1);
});

test('"until 23:00" becomes minutes from now (next day once passed)', () => {
  const now = new Date(2026, 11, 18, 21, 30).getTime();
  assert.equal(E.untilBudgetMin('23:00', now), 90);
  assert.equal(E.untilBudgetMin('20:00', now), 22 * 60 + 30);
  assert.equal(E.untilBudgetMin('nope', now), null);
});
