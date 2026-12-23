const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../extension/lib/playhead.js');

const A = 'AAAAAAAAAAA', B = 'BBBBBBBBBBB';
const at = (positionSec, o) => Object.assign({ pageId: A, playerId: A, durationSec: 4000, positionSec, playing: true, seeking: false, ad: false }, o);

test('nothing to save until it moves; an idle session never speaks again', () => {
  const h = P.create(A); h.adopt({ positionSec: 0 });
  assert.equal(h.report(), null);
  h.observe(at(600));
  assert.deepEqual(h.report(), { positionSec: 600, basePositionSec: 0, authoritative: true, durationSec: 4000, live: false });
  h.observe(at(600, { playing: false }));
  assert.equal(h.report(), null);
  assert.equal(h.report({ ended: true }).positionSec, 600); // an ending is always worth saying
});

test('readings of another video are never taken as this one', () => {
  const h = P.create(B);
  assert.equal(h.observe(at(1500, { pageId: B, playerId: A })), false); // the player still has A
  h.describe({ durationSec: 1000 });
  assert.equal(h.observe(at(1500, { pageId: B, playerId: B, durationSec: 4000 })), false); // the element still has A
  assert.equal(h.observe(at(3, { pageId: B, playerId: B, durationSec: 1000.4 })), true);
  assert.equal(h.positionSec, 3);
});

test('a wrong first length is dropped: at once when the page data says so, else when a new one holds', () => {
  const h = P.create(B); h.observe(at(1500, { pageId: B, playerId: null }));
  h.describe({ durationSec: 1000 });
  assert.equal(h.positionSec, null); assert.equal(h.report({ ended: true }), null);

  const g = P.create(B); g.observe(at(1500, { pageId: B, playerId: null }));
  for (let i = 0; i < 11; i++) assert.equal(g.observe(at(i, { pageId: B, playerId: null, durationSec: 1000 })), false);
  assert.equal(g.observe(at(11, { pageId: B, playerId: null, durationSec: 1000 })), true);
  assert.equal(g.positionSec, 11);
});

test('a player being torn down (NaN length, position 0) changes nothing', () => {
  const h = P.create(A); h.adopt({ positionSec: 0 }); h.observe(at(1500)); h.report();
  assert.equal(h.observe(at(0, { durationSec: NaN })), false);
  assert.equal(h.positionSec, 1500); assert.equal(h.report(), null);
});

test('authority: from a real bookmark it is earned by playing near it or choosing', () => {
  const h = P.create(A); h.adopt({ positionSec: 2000 });
  h.observe(at(5)); assert.equal(h.report().authoritative, false);
  h.observe(at(1990)); assert.equal(h.report().authoritative, true);
  const g = P.create(A); g.adopt({ positionSec: 2000 });
  g.choose(100); assert.deepEqual([g.report().authoritative, g.positionSec], [true, 100]);
});

test('a bookmark moved by someone else takes the authority away', () => {
  const h = P.create(A); h.adopt({ positionSec: 0 }); h.observe(at(600));
  const sent = h.report(); h.stored({ positionSec: 3000 }, sent);
  assert.equal(h.authoritative, false);
  h.observe(at(601)); assert.equal(h.report().basePositionSec, 3000);
});

test('two quick saves in a row keep their authority (the second is based on the first)', () => {
  const h = P.create(A); h.adopt({ positionSec: 500 }); h.choose(100); h.report(); h.choose(50);
  assert.deepEqual([h.report().basePositionSec], [100]);
});

test('ads and seeking in progress do not move the position; a failed save is repeated', () => {
  const h = P.create(A); h.adopt({ positionSec: 0 }); h.observe(at(100));
  h.observe(at(5, { ad: true })); h.observe(at(900, { seeking: true }));
  assert.equal(h.positionSec, 100);
  h.report(); h.failed(); assert.equal(h.report().positionSec, 100);
});

test('a live stream has no length to be near the end of', () => {
  const h = P.create(A); h.describe({ isLiveNow: true, durationSec: 7200 }); h.adopt({ positionSec: 0 });
  assert.equal(h.observe(at(7190, { durationSec: 7200 })), true);
  assert.deepEqual([h.report().live, h.durationSec], [true, 7200]);
  assert.equal(P.create(A).observe(at(10, { durationSec: Infinity })), true);
});

test('page data a few seconds off does not stop tracking; a growing live stream never does', () => {
  const h = P.create(A); h.describe({ durationSec: 3995 }); h.adopt({ positionSec: 0 });
  let n = 0; while (!h.observe(at(n)) && n < 50) n++;
  assert.equal(n, 11); assert.equal(h.durationSec, 4000);
  const g = P.create(A); g.describe({ durationSec: 3995 });
  for (let i = 0; i < 20; i++) assert.equal(g.observe(at(i, { playerId: null })), false); // nobody vouches for it
  const live = P.create(A); live.describe({ isLiveNow: true });
  live.observe(at(100, { durationSec: 110 })); assert.equal(live.observe(at(500, { durationSec: 510 })), true);
});

test('a late answer to an older save does not cancel a newer choice', () => {
  const h = P.create(A); h.adopt({ positionSec: 2000 });
  h.observe(at(15)); const first = h.report(); h.choose(100); const second = h.report();
  h.stored({ positionSec: 2000 }, first); h.stored({ positionSec: 100 }, second);
  assert.deepEqual([h.authoritative], [true]);
  h.choose(50); assert.equal(h.report().basePositionSec, 100);
});
