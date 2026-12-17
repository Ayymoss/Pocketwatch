const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../extension/lib/series.js');

test('title parsing: the common part markers', () => {
  const cases = [
    ['Building an 8-bit CPU - Part 3', 3, null], ['Pt. 4: the ALU', 4, null], ['Ep 4 - Origins', 4, null], ['Episode #12 Finale', 12, null],
    ['Woodworking #5', 5, null], ['Rust tutorial 2/6', 2, 6], ['History of Rome (3 of 10)', 3, 10], ['Part 2 of 5: Bridges', 2, 5],
    ['Chapter III - The Fall', 3, null], ['Day 3 in Japan', 3, null], ['Lecture 7: Entropy', 7, null], ['The Heist, Part Two', 2, null], ['S2E05 Pilot', 2005, null],
  ];
  for (const [t, i, total] of cases) {
    const p = S.parseTitle(t);
    assert.ok(p, t);
    assert.equal(p.index, i, t);
    assert.equal(p.total, total, t);
  }
  assert.equal(S.parseTitle('Top 10 ways to cook rice'), null);
  assert.equal(S.parseTitle('My 2024 year in review'), null);
  assert.equal(S.parseTitle('Building an 8-bit CPU - Part 3').base, S.parseTitle('Building an 8-bit CPU - Part 7').base);
});

test('both title sources: DeArrow title used when the original hides the part number', () => {
  const p = S.parseRecord({ originalTitle: 'I CANNOT BELIEVE THIS HAPPENED', dearrowTitle: 'Restoring a lathe, part 2' });
  assert.equal(p.index, 2);
});

let n = 0;
const rec = (o) => Object.assign({ id: 'v' + String(++n).padStart(10, '0'), status: 'queued', addedAt: n, channel: 'Ben', channelId: 'UC1' }, o);

test('grouping: same channel, ordered by part; other channels separate; corrections remembered', () => {
  const p3 = rec({ originalTitle: 'Building a CPU part 3' }), p1 = rec({ originalTitle: 'Building a CPU part 1', status: 'completed' }), p2 = rec({ originalTitle: 'Building a CPU part 2' });
  const other = rec({ originalTitle: 'Building a CPU part 1', channel: 'Someone', channelId: 'UC2' });
  const lone = rec({ originalTitle: 'Unrelated video' });
  const all = [p3, p1, p2, other, lone];
  const b = S.build(all);
  assert.equal(b.groups.length, 1);
  const g = b.groups[0];
  assert.deepEqual(g.ids, [p1.id, p2.id, p3.id]);
  assert.equal(g.confidence, 'high');
  const next = S.nextInSeriesFn(b, all);
  assert.ok(next(p2)); assert.ok(!next(p3)); assert.ok(next(lone)); assert.ok(next(other));
  assert.deepEqual(S.progress(g, new Map(all.map((r) => [r.id, r]))), { done: 1, count: 3, total: 3 });
  // corrections
  assert.equal(S.build(all, { rejected: [g.key] }).groups.length, 0);
  assert.deepEqual(S.build(all, { removed: { [p2.id]: true } }).groups[0].ids, [p1.id, p3.id]);
  assert.deepEqual(S.build(all, { order: { [g.key]: [p3.id, p1.id] } }).groups[0].ids, [p3.id, p1.id, p2.id]);
  const m = S.build(all, { manual: { 'manual|x': { title: 'Mine', ids: [lone.id, other.id] } } });
  assert.ok(m.groups.some((x) => x.manual && x.ids.length === 2));
});

test('similar but not identical titles are a suggestion, and duplicate parts lower confidence', () => {
  const a = rec({ channel: 'C', channelId: 'UC3', originalTitle: 'Japan travel vlog day 1' }), b = rec({ channel: 'C', channelId: 'UC3', originalTitle: 'Japan travel vlog tokyo day 2' });
  const g = S.build([a, b]).groups[0];
  assert.equal(g.confidence, 'suggested');
  const accepted = S.build([a, b], { accepted: [g.key] }).groups[0];
  assert.equal(accepted.confidence, 'high');
  const d1 = rec({ channel: 'D', channelId: 'UC4', originalTitle: 'Show part 2' }), d2 = rec({ channel: 'D', channelId: 'UC4', originalTitle: 'Show part 2' });
  assert.equal(S.build([d1, d2]).groups[0].confidence, 'suggested');
});

test('display title keeps the original wording without the part marker', () => {
  assert.equal(S.parseTitle('Building a CPU - Part 3').display, 'Building a CPU');
  assert.equal(S.parseTitle('Part 2: Bridges of Paris').display, 'Bridges of Paris');
});

test('next part skips archived or vanished parts, and picking follows it', () => {
  const pick = require('../extension/lib/pick.js');
  const st = require('../extension/lib/settings.js').DEFAULTS;
  const mk = (t, o) => rec(Object.assign({ channel: 'E', channelId: 'UC5', originalTitle: t, durationSec: 1200 }, o));
  const a = mk('Lathe rebuild part 1', { status: 'completed' }), b = mk('Lathe rebuild part 2', { availability: { state: 'unavailable' } }), c = mk('Lathe rebuild part 3'), d = mk('Lathe rebuild part 4');
  const all = [a, b, c, d];
  const built = S.build(all);
  const g = built.groups[0];
  assert.equal(S.nextPart(g, new Map(all.map((r) => [r.id, r]))).id, c.id);
  assert.equal(S.nextPart(g, new Map(all.map((r) => [r.id, r])), new Set([c.id])).id, d.id);
  const fit = pick.timeFit(all, 30, st, { nextInSeries: S.nextInSeriesFn(built, all) });
  assert.deepEqual(fit.map((x) => x.rec.id), [c.id]);
});

test('an in-progress later part is never hidden by the series gate', () => {
  const a = rec({ channel: 'F', channelId: 'UF', originalTitle: 'Kiln build part 1' }), b = rec({ channel: 'F', channelId: 'UF', originalTitle: 'Kiln build part 2', status: 'in_progress' });
  const next = S.nextInSeriesFn(S.build([a, b]), [a, b]);
  assert.ok(next(a)); assert.ok(next(b));
});

test('description links: navigation lines only, with part numbers', () => {
  const d = 'Thanks for watching!\nPart 1: https://youtu.be/AAAAAAAAAA1\nNext episode → https://www.youtube.com/watch?v=AAAAAAAAAA3&t=5\nMy gear: https://youtu.be/GEARGEARGE1\nSubscribe https://www.youtube.com/watch?v=SUBSUBSUBS1';
  const l = S.linksIn(d);
  assert.deepEqual(l.map((x) => [x.id, x.n, x.cue]), [['AAAAAAAAAA1', 1, 'part'], ['AAAAAAAAAA3', null, 'next']]);
});

test('description links group untitled parts, join a title series, and list missing parts', () => {
  const desc = (lines) => ({ snapshot: { description: lines.join('\n') } });
  const a = rec(Object.assign({ id: 'LINKLINKLA1', channel: 'G', channelId: 'UG', originalTitle: 'How I built the shed', uploadDate: '2025-01-01' }, desc([])));
  const b = rec(Object.assign({ id: 'LINKLINKLB2', channel: 'G', channelId: 'UG', originalTitle: 'Roofing the shed!!', uploadDate: '2025-02-01' }, desc(['Previous video: https://youtu.be/LINKLINKLA1', 'Next part: https://youtu.be/MISSINGPRT3'])));
  const other = rec(Object.assign({ id: 'LINKLINKLO9', channel: 'H', channelId: 'UH', originalTitle: 'Unrelated' }, desc(['Part 1: https://youtu.be/LINKLINKLA1'])));
  const built = S.build([b, a, other]);
  assert.equal(built.groups.length, 1);
  const g = built.groups[0];
  assert.deepEqual(g.ids, [a.id, b.id]); // upload order
  assert.equal(g.confidence, 'high');
  assert.deepEqual(g.missing.map((x) => x.id), ['MISSINGPRT3']);
  assert.match(g.missing[0].label, /Next part/);
  // a linked video without a part marker joins a title series
  const p1 = rec({ id: 'TITLEPART01', channel: 'K', channelId: 'UK', originalTitle: 'Boat build part 1' });
  const p2 = rec({ id: 'TITLEPART02', channel: 'K', channelId: 'UK', originalTitle: 'Boat build part 2' });
  const fin = rec(Object.assign({ id: 'TITLEFINAL3', channel: 'K', channelId: 'UK', originalTitle: 'We launched it!', uploadDate: '2030-01-01' }, desc(['Part 2: https://youtu.be/TITLEPART02'])));
  const b2 = S.build([fin, p2, p1]);
  assert.deepEqual(b2.groups[0].ids, [p1.id, p2.id, fin.id]);
});

test('drag-and-drop extras join a series at the end, then follow the saved order', () => {
  const p1 = rec({ id: 'DRAGPART001', channel: 'L', channelId: 'UL', originalTitle: 'Garden diary part 1' });
  const p2 = rec({ id: 'DRAGPART002', channel: 'L', channelId: 'UL', originalTitle: 'Garden diary part 2' });
  const x = rec({ id: 'DRAGEXTRA03', channel: 'M', channelId: 'UM', originalTitle: 'A friend visits' });
  const key = S.build([p1, p2, x]).groups[0].key;
  const g = S.build([p1, p2, x], { extra: { [key]: [x.id] } }).groups[0];
  assert.deepEqual(g.ids, [p1.id, p2.id, x.id]);
  const g2 = S.build([p1, p2, x], { extra: { [key]: [x.id] }, order: { [key]: [p1.id, x.id, p2.id] } }).groups[0];
  assert.deepEqual(g2.ids, [p1.id, x.id, p2.id]);
});
