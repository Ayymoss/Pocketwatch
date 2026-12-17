const test = require('node:test');
const assert = require('node:assert/strict');
const SB = require('../extension/lib/sponsor.js');
const SESS = require('../extension/lib/session.js');

const segs = [
  { category: 'intro', start: 0, end: 20 },
  { category: 'sponsor', start: 100, end: 160 },
  { category: 'sponsor', start: 150, end: 170 }, // overlaps the previous one
  { category: 'outro', start: 940, end: 1000 },
];

test('segmentsFromApi picks the right video and skip segments only', () => {
  const json = [
    { videoID: 'other', segments: [{ category: 'sponsor', segment: [1, 2], actionType: 'skip' }] },
    { videoID: 'vid', segments: [
      { category: 'sponsor', segment: [100, 160], actionType: 'skip' },
      { category: 'poi_highlight', segment: [50, 50], actionType: 'poi' },
      { category: 'intro', segment: [0, 20] },
    ] },
  ];
  assert.deepEqual(SB.segmentsFromApi(json, 'vid').map((s) => [s.category, s.start, s.end]), [['intro', 0, 20], ['sponsor', 100, 160]]);
  assert.deepEqual(SB.segmentsFromApi(null, 'vid'), []);
});

test('effective duration subtracts merged skipped categories', () => {
  assert.equal(SB.effectiveDuration(1000, segs, ['sponsor']), 1000 - 70);
  assert.equal(SB.effectiveDuration(1000, segs, ['sponsor', 'intro', 'outro']), 1000 - 70 - 20 - 60);
  assert.equal(SB.effectiveDuration(1000, [], ['sponsor']), 1000);
  assert.equal(SB.effectiveDuration(null, segs), null);
  assert.equal(SB.effectiveRemaining(120, 1000, segs, ['sponsor']), 880 - 50);
});

test('auto-skip detection: starts at a segment start, lands at its end', () => {
  assert.equal(SB.classifySeek(100.3, 160.1, segs).category, 'sponsor');
  assert.equal(SB.classifySeek(0.1, 20, segs).category, 'intro');
  assert.equal(SB.classifySeek(105, 160, segs), null, 'started 5 s into the segment: a user seek');
  assert.equal(SB.classifySeek(100.2, 300, segs), null, 'landed elsewhere');
  assert.equal(SB.classifySeek(160, 100, segs), null, 'backwards');
  assert.equal(SB.classifySeek(100, 160, []), null);
});

test('only-tail-left: everything after the position is outro/interaction', () => {
  assert.equal(SB.onlyTailRemains(941, 1000, segs), true);
  assert.equal(SB.onlyTailRemains(900, 1000, segs), false);
  assert.equal(SB.onlyTailRemains(950, 1000, [{ category: 'sponsor', start: 940, end: 1000 }]), false);
  assert.equal(SB.onlyTailRemains(90, 200, [{ category: 'outro', start: 50, end: 200 }]), false, 'needs at least half watched');
});

test('tracker: played, visible and background time; seeks are not watched', () => {
  const t = SESS.createTracker({ startPos: 0 });
  let now = 0, pos = 0;
  const tick = (sec, st) => { now += sec * 1000; pos += st.advance != null ? st.advance : sec; t.sample(now, pos, st); };
  t.sample(0, 0, { playing: true, visible: true });
  for (let i = 0; i < 10; i++) tick(1, { playing: true, visible: true });        // 10 s visible
  for (let i = 0; i < 5; i++) tick(1, { playing: true, visible: false });        // 5 s background
  // user seeks forward 100 s
  t.seek(pos, pos + 100, false); pos += 100;
  tick(1, { playing: true, visible: true });
  // paused for 20 s: nothing counted
  t.sample(now, pos, { playing: false, visible: true });
  now += 20000; t.sample(now, pos, { playing: false, visible: true });
  const s = t.summary();
  assert.equal(s.playedSec, 16);
  assert.equal(s.visibleSec, 11);
  assert.equal(s.backgroundSec, 5);
  assert.equal(s.seeks, 1);
  assert.equal(s.seekForwardSec, 100);
  assert.equal(s.furthestSec, 116);
  assert.deepEqual(s.ranges, [[0, 15], [115, 116]]);
  assert.equal(s.segments, 2);
});

test('tracker: auto-skips, ads and big jumps between samples are not watched time', () => {
  const t = SESS.createTracker({ startPos: 95 });
  t.sample(0, 95, { playing: true, visible: true });
  t.sample(5000, 100, { playing: true, visible: true });
  t.seek(100, 160, true);                                    // SponsorBlock skip
  t.sample(6000, 161, { playing: true, visible: true });
  t.sample(7000, 2, { playing: true, visible: true, ad: true });  // ad starts: media time is the ad's
  t.sample(22000, 17, { playing: true, visible: true, ad: true });
  t.sample(23000, 161, { playing: true, visible: true });          // back to content
  t.sample(24000, 162, { playing: true, visible: true });
  t.sample(25000, 600, { playing: true, visible: true });          // unexplained jump: ignored
  const s = t.summary();
  assert.equal(s.autoSkips, 1);
  assert.equal(s.autoSkippedSec, 60);
  assert.equal(s.seeks, 0);
  assert.equal(s.playedSec, 7);
  assert.equal(s.adSec, 17);
  assert.deepEqual(s.ranges, [[95, 100], [160, 162]]);
});

test('tracker: playback speed counts wall time, not media time', () => {
  const t = SESS.createTracker();
  t.sample(0, 0, { playing: true, visible: true, rate: 2 });
  for (let i = 1; i <= 10; i++) t.sample(i * 1000, i * 2, { playing: true, visible: true, rate: 2 });
  const s = t.summary();
  assert.equal(s.playedSec, 10);
  assert.equal(s.furthestSec, 20);
});

test('tracker.take returns increments for progress saves', () => {
  const t = SESS.createTracker();
  t.sample(0, 0, { playing: true });
  t.sample(1000, 1, { playing: true });
  t.sample(2000, 2, { playing: true });
  const a = t.take();
  assert.equal(a.playedSec, 2);
  assert.deepEqual(a.ranges, [[0, 2]]);
  assert.equal(t.take().playedSec, 0);
});

test('tracker.reposition moves without counting a seek', () => {
  const t = SESS.createTracker({ startPos: 0 });
  t.sample(0, 0, { playing: true });
  t.reposition(90);
  t.sample(1000, 91, { playing: true });
  const s = t.summary();
  assert.equal(s.seeks, 0);
  assert.equal(s.startPos, 90);
  assert.deepEqual(s.ranges, [[90, 91]]);
});
