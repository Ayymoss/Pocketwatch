const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../extension/lib/pick.js');

const S = { sbCategories: ['sponsor'] };
let n = 0;
const rec = (o) => Object.assign({ id: 'v' + String(++n).padStart(10, '0'), status: 'queued', addedAt: n, positionSec: 0, durationSec: 600 }, o);

test('time-fit: fits remaining (effective) time, in-progress first, completed/unavailable excluded', () => {
  const a = rec({ durationSec: 25 * 60 });
  const b = rec({ durationSec: 90 * 60, positionSec: 70 * 60, status: 'in_progress' }); // 20 min left
  const c = rec({ durationSec: 45 * 60 });
  const d = rec({ durationSec: 20 * 60, status: 'completed' });
  const e = rec({ durationSec: 20 * 60, availability: { state: 'unavailable' } });
  const f = rec({ durationSec: 33 * 60, sponsor: { segments: [{ start: 0, end: 300, category: 'sponsor' }] } }); // 28 min effective
  const out = P.timeFit([a, b, c, d, e, f], 30, S);
  assert.deepEqual(out.map((x) => x.rec.id), [b.id, f.id, a.id]);
  assert.equal(out[0].reason, 'continue');
});

test('time-fit: 2 hr+ takes anything, longest first; speed shortens estimates', () => {
  const a = rec({ durationSec: 30 * 60 }), b = rec({ durationSec: 3 * 3600 });
  assert.deepEqual(P.timeFit([a, b], 120, S).map((x) => x.rec.id), [b.id, a.id]);
  const c = rec({ durationSec: 40 * 60 });
  assert.equal(P.timeFit([c], 30, S).length, 0);
  assert.equal(P.timeFit([c], 30, S, { speed: 1.5 }).length, 1);
});

test('time-fit: a long video can be suggested as one unwatched chapter', () => {
  const v = rec({ durationSec: 3 * 3600, positionSec: 0, chapters: [{ title: 'Intro', startSec: 0 }, { title: 'Part A', startSec: 300 }, { title: 'Part B', startSec: 1800 }, { title: 'Q&A', startSec: 9000 }],
    watchedRanges: [[0, 300]] });
  const out = P.timeFit([v], 30, S);
  assert.equal(out.length, 1);
  assert.equal(out[0].reason, 'chapter');
  assert.equal(out[0].chapter.title, 'Part A');
  assert.equal(out[0].chapter.startSec, 300);
  assert.equal(P.timeFit([v], 30, S, { chapters: false }).length, 0);
});

test('time-fit: series rule hides later parts', () => {
  const p1 = rec({ seriesId: 's', seriesIndex: 1 }), p2 = rec({ seriesId: 's', seriesIndex: 2 });
  const out = P.timeFit([p1, p2], 15, S, { nextInSeries: (r) => r.seriesIndex === 1 });
  assert.deepEqual(out.map((x) => x.rec.id), [p1.id]);
});

test('surprise: avoids recent picks unless nothing else; deterministic with rng', () => {
  const a = rec(), b = rec(), c = rec({ status: 'completed' });
  assert.equal(P.surprise([a, b, c], [a.id], () => 0).id, b.id);
  assert.equal(P.surprise([a, b, c], [a.id, b.id], () => 0).id, a.id);
  assert.equal(P.surprise([c], [], () => 0), null);
  assert.deepEqual(P.pushRecent(['x', 'y'], 'y', 2), ['y', 'x']);
});

test('usual speed is the median of observed speeds', () => {
  assert.equal(P.usualSpeed([]), 1);
  assert.equal(P.usualSpeed([1.5, 1.5, 2, 1]), 1.5);
});
