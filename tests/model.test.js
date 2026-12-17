const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../extension/lib/model.js');
const S = require('../extension/lib/settings.js');

const settings = S.DEFAULTS;
const rec = (o) => Object.assign(M.newRecord('aaaaaaaaaaa', 1000), o);

test('new records carry the whole data model', () => {
  const r = M.newRecord('aaaaaaaaaaa', 5);
  for (const k of ['id', 'url', 'channel', 'channelId', 'channelUrl', 'durationSec', 'uploadDate', 'originalTitle', 'dearrowTitle',
    'snapshot', 'chapters', 'sponsor', 'ryd', 'availability', 'seriesId', 'seriesIndex', 'addedContext', 'addedAt',
    'lastWatchedAt', 'completedAt', 'archivedAt', 'positionSec', 'watchedSec', 'status', 'tags', 'note']) {
    assert.ok(k in r, k);
  }
  assert.equal(r.status, 'queued');
  assert.equal(r.addedAt, 5);
});

test('queued -> in_progress needs more than max(60 s, 2%)', () => {
  let r = rec({ durationSec: 1800 });
  let out = M.applyProgress(r, { positionSec: 50, watchedDelta: 50 }, settings, 2000);
  assert.equal(out.record.status, 'queued');
  assert.equal(out.transition, null);
  out = M.applyProgress(out.record, { positionSec: 70, watchedDelta: 20 }, settings, 3000);
  assert.equal(out.record.status, 'in_progress');
  assert.deepEqual(out.transition, { from: 'queued', to: 'in_progress', reason: 'progress' });
  // 4 h video: 2% = 288 s
  r = rec({ durationSec: 14400 });
  assert.equal(M.applyProgress(r, { positionSec: 200 }, settings).record.status, 'queued');
  assert.equal(M.applyProgress(r, { positionSec: 300 }, settings).record.status, 'in_progress');
});

test('completion threshold: the later of 90% and the last 2 minutes', () => {
  assert.equal(M.completionThreshold(600, settings), 540);      // 10 min: 90%
  assert.equal(M.completionThreshold(14400, settings), 14280);  // 4 h: last 2 min
  assert.equal(M.completionThreshold(1800, settings), 1680);    // 30 min: last 2 min (1680 > 1620)
  assert.equal(M.completionThreshold(null, settings), Infinity);
  const r = rec({ durationSec: 14400, status: 'in_progress' });
  assert.equal(M.applyProgress(r, { positionSec: 13000 }, settings).record.status, 'in_progress');
  const done = M.applyProgress(r, { positionSec: 14300 }, settings, 99);
  assert.equal(done.record.status, 'completed');
  assert.equal(done.record.completedAt, 99);
  assert.equal(done.transition.reason, 'threshold');
});

test('ended completes; completed is never demoted by progress', () => {
  const r = rec({ durationSec: 600, status: 'in_progress', positionSec: 100 });
  const out = M.applyProgress(r, { positionSec: 300, ended: true }, settings);
  assert.equal(out.record.status, 'completed');
  assert.equal(out.transition.reason, 'ended');
  const again = M.applyProgress(out.record, { positionSec: 10 }, settings);
  assert.equal(again.record.status, 'completed');
  assert.equal(again.transition, null);
});

test('noAutoComplete (after Undo) suppresses automatic completion', () => {
  const r = rec({ durationSec: 600, status: 'in_progress' });
  assert.equal(M.applyProgress(r, { positionSec: 590, noAutoComplete: true }, settings).record.status, 'in_progress');
  assert.equal(M.applyProgress(r, { positionSec: 590, ended: true, noAutoComplete: true }, settings).record.status, 'in_progress');
});

test('only outro left after my position counts as complete', () => {
  const r = rec({ durationSec: 1000, status: 'in_progress', sponsor: { segments: [{ category: 'outro', start: 800, end: 1000 }] } });
  const out = M.applyProgress(r, { positionSec: 801 }, settings);
  assert.equal(out.record.status, 'completed');
  assert.equal(out.transition.reason, 'only_outro_left');
  const notYet = M.applyProgress(r, { positionSec: 700 }, settings);
  assert.equal(notYet.record.status, 'in_progress');
});

test('watched time accumulates and ranges merge', () => {
  let r = rec({ durationSec: 1000 });
  r = M.applyProgress(r, { positionSec: 100, watchedDelta: 15, ranges: [[85, 100]] }, settings).record;
  r = M.applyProgress(r, { positionSec: 115, watchedDelta: 15.4, ranges: [[100, 115]] }, settings).record;
  assert.equal(r.watchedSec, 30);
  assert.deepEqual(r.watchedRanges, [[85, 115]]);
});

test('manual actions', () => {
  const r = rec({ durationSec: 1000, positionSec: 500, status: 'in_progress', watchedRanges: [[0, 500]] });
  assert.equal(M.manual(r, 'complete', settings, 7).status, 'completed');
  const reset = M.manual(r, 'reset', settings);
  assert.equal(reset.status, 'queued'); assert.equal(reset.positionSec, 0); assert.deepEqual(reset.watchedRanges, []);
  const arch = M.manual(r, 'archive', settings, 9);
  assert.equal(arch.status, 'archived'); assert.equal(arch.archivedAt, 9);
  const restored = M.manual(arch, 'restore', settings);
  assert.equal(restored.status, 'in_progress'); assert.equal(restored.archivedAt, null);
  const unc = M.manual(M.manual(r, 'complete', settings), 'uncomplete', settings);
  assert.equal(unc.status, 'in_progress'); assert.equal(unc.completedAt, null);
  assert.throws(() => M.manual(r, 'explode', settings));
});

test('an archived video that I start watching again becomes active', () => {
  const r = rec({ durationSec: 1000, status: 'archived', archivedAt: 5 });
  const out = M.applyProgress(r, { positionSec: 200 }, settings);
  assert.equal(out.record.status, 'in_progress');
  assert.equal(out.record.archivedAt, null);
});

test('merge keeps the furthest position and most advanced status', () => {
  const a = rec({ positionSec: 300, status: 'in_progress', updatedAt: 10, tags: ['x'], originalTitle: 'A', addedAt: 50 });
  const b = rec({ positionSec: 100, status: 'completed', updatedAt: 5, tags: ['y'], originalTitle: null, channel: 'Chan', addedAt: 20, completedAt: 4 });
  const m = M.mergeRecords(a, b);
  assert.equal(m.positionSec, 300);
  assert.equal(m.status, 'completed');
  assert.equal(m.originalTitle, 'A');
  assert.equal(m.channel, 'Chan');
  assert.equal(m.addedAt, 20);
  assert.deepEqual(m.tags.sort(), ['x', 'y']);
  assert.equal(M.mergeRecords(rec({ status: 'archived' }), rec({ status: 'queued' })).status, 'queued');
  assert.equal(M.mergeRecords(null, a), a);
});

test('display title prefers DeArrow, falls back to original, then page title', () => {
  assert.equal(M.displayTitle(rec({ dearrowTitle: 'D', originalTitle: 'O', domTitle: 'P' })), 'D');
  assert.equal(M.displayTitle(rec({ dearrowTitle: 'D', originalTitle: 'O' }), false), 'O');
  assert.equal(M.displayTitle(rec({ domTitle: 'P' })), 'P');
});

test('applyMeta fills gaps without overwriting with empties', () => {
  const r = rec({ originalTitle: 'Keep', channel: null });
  const out = M.applyMeta(r, { originalTitle: '', channel: 'C', durationSec: 0, domDurationSec: 120, domTitle: 'dom' });
  assert.equal(out.originalTitle, 'Keep');
  assert.equal(out.channel, 'C');
  assert.equal(out.durationSec, 120);
  assert.equal(out.domTitle, 'dom');
});

test('remaining time uses effective duration', () => {
  const r = rec({ durationSec: 3600, positionSec: 600, sponsor: { segments: [{ category: 'sponsor', start: 1000, end: 1120 }, { category: 'intro', start: 0, end: 30 }] } });
  assert.equal(M.remaining(r, ['sponsor', 'intro']), 3000 - 120);
  assert.equal(M.remaining(rec({ durationSec: null })), null);
  assert.deepEqual(M.indexEntry(r), ['q', 17]);
});

test('migration from schema 0 fills missing fields', () => {
  const data = { records: { aaaaaaaaaaa: { id: 'aaaaaaaaaaa', positionSec: 42, status: 'in_progress', addedAt: 3 } }, settings: {} };
  const out = M.migrate(data, 0);
  const r = out.records.aaaaaaaaaaa;
  assert.equal(r.positionSec, 42);
  assert.equal(r.status, 'in_progress');
  assert.ok(Array.isArray(r.chapters));
  assert.equal(r.availability.state, 'available');
});

test('settings coercion and defaults', () => {
  assert.equal(S.coerce('completePct', 500), 100);
  assert.equal(S.coerce('completePct', 'x'), 90);
  assert.equal(S.coerce('thumbCorner', 'nowhere'), 'top-left');
  assert.deepEqual(S.coerce('sbCategories', ['sponsor', 'bogus']), ['sponsor']);
  assert.equal(S.withDefaults({ reusePlayerTab: false, junk: 1 }).reusePlayerTab, false);
  assert.ok(!('junk' in S.withDefaults({ junk: 1 })));
  assert.equal(S.DEFAULTS.logSearches, false, 'search text logging is off by default');
  assert.equal(S.DEFAULTS.trackAll, false);
  assert.throws(() => S.coerce('nope', 1));
});

test('a non-authoritative session never moves the bookmark back or demotes status', () => {
  const r = rec({ durationSec: 7200, positionSec: 3600, status: 'in_progress' });
  let out = M.applyProgress(r, { positionSec: 12, watchedDelta: 12 }, settings);
  assert.equal(out.record.positionSec, 3600);
  assert.equal(out.record.lastPositionSec, 12);
  assert.equal(out.record.status, 'in_progress');
  assert.equal(out.transition, null);
  out = M.applyProgress(r, { positionSec: 3700 }, settings);
  assert.equal(out.record.positionSec, 3700);
});

test('an authoritative session (resumed, sought, or chose) may move the bookmark back without demoting', () => {
  const r = rec({ durationSec: 7200, positionSec: 3600, status: 'in_progress' });
  const out = M.applyProgress(r, { positionSec: 20, authoritative: true }, settings);
  assert.equal(out.record.positionSec, 20);
  assert.equal(out.record.status, 'in_progress');
});

test('automatic archiving: cutoffs per status, restore restarts the clock, any activity counts, 0 = never', () => {
  const D = 86400000, now = 1000 * D;
  const s = Object.assign({}, settings, { archiveQueuedDays: 180, archiveInProgressDays: 365 });
  assert.equal(M.archiveDue(rec({ status: 'queued', addedAt: now - 181 * D }), s, now), 181);
  assert.equal(M.archiveDue(rec({ status: 'queued', addedAt: now - 179 * D }), s, now), 0);
  assert.equal(M.archiveDue(rec({ status: 'in_progress', addedAt: now - 200 * D }), s, now), 0);
  assert.equal(M.archiveDue(rec({ status: 'in_progress', addedAt: now - 400 * D }), s, now), 400);
  assert.equal(M.archiveDue(rec({ status: 'queued', addedAt: now - 400 * D, lastWatchedAt: now - 10 * D }), s, now), 0);
  assert.equal(M.archiveDue(rec({ status: 'queued', addedAt: now - 400 * D, watchedElsewhere: { lastTs: now - 5 * D } }), s, now), 0);
  assert.equal(M.archiveDue(rec({ status: 'completed', addedAt: now - 999 * D }), s, now), 0);
  assert.equal(M.archiveDue(rec({ status: 'queued', addedAt: now - 999 * D }), Object.assign({}, s, { archiveQueuedDays: 0 }), now), 0);
  // restoring an archived video restarts its clock and keeps its progress
  const archived = rec({ status: 'archived', addedAt: now - 999 * D, positionSec: 900, durationSec: 3600, archivedAt: now - D });
  const restored = M.manual(archived, 'restore', s, now);
  assert.equal(restored.status, 'in_progress');
  assert.equal(restored.touchedAt, now);
  assert.equal(M.archiveDue(restored, s, now + 10 * D), 0);
  const manual = M.manual(rec({ status: 'in_progress', positionSec: 900, durationSec: 3600 }), 'archive', s, now);
  assert.equal(manual.status, 'archived');
  assert.equal(manual.positionSec, 900);
});

test('fading soon: last 14 days before automatic archiving', () => {
  const D = 86400000, now = 1000 * D;
  const s = Object.assign({}, settings, { archiveQueuedDays: 180, archiveInProgressDays: 365 });
  assert.equal(M.fadingInDays(rec({ status: 'queued', addedAt: now - 170 * D }), s, now), 10);
  assert.equal(M.fadingInDays(rec({ status: 'queued', addedAt: now - 100 * D }), s, now), null);
  assert.equal(M.fadingInDays(rec({ status: 'queued', addedAt: now - 190 * D }), s, now), null);
  assert.equal(M.fadingInDays(rec({ status: 'completed', addedAt: now - 170 * D }), s, now), null);
});

test('chapters: per-chapter progress, skippable chapters, completion by chapters', () => {
  const s = Object.assign({}, settings, { sbCategories: ['sponsor', 'outro'] });
  const base = { status: 'in_progress', durationSec: 3000, positionSec: 100,
    chapters: [{ title: 'A', startSec: 0 }, { title: 'B', startSec: 1000 }, { title: 'Sponsor', startSec: 2000 }, { title: 'C', startSec: 2200 }],
    sponsor: { segments: [{ start: 2000, end: 2200, category: 'sponsor' }, { start: 1500, end: 1600, category: 'sponsor' }] } };
  const r1 = rec(Object.assign({}, base, { watchedRanges: [[0, 1000], [1000, 1450]] }));
  const cp = M.chapterProgress(r1, s.sbCategories);
  assert.deepEqual(cp.map((c) => [c.title, c.watched, c.skippable]), [['A', true, false], ['B', false, false], ['Sponsor', true, true], ['C', false, false]]);
  assert.equal(Math.round(cp[1].fraction * 100), 55); // 450 watched + 100 skipped sponsor of 1000
  assert.ok(!M.allChaptersWatched(r1, s.sbCategories));
  // watched everything except the sponsor chapter, out of order (seeking around), position not past 90%
  const r2 = rec(Object.assign({}, base, { watchedRanges: [[0, 1500], [1600, 2000], [2200, 3000]], positionSec: 1990 }));
  assert.ok(M.allChaptersWatched(r2, s.sbCategories));
  const out = M.applyProgress(r2, { positionSec: 1990, watchedDelta: 5 }, s, 1000);
  assert.equal(out.record.status, 'completed');
  assert.equal(out.transition.reason, 'all_chapters');
  // index carries the strip for tooltips
  assert.deepEqual(M.indexEntry(r1).slice(2), ['1010']);
});

test('"mark not watched" forgets watched chapters so completion-by-chapters does not return', () => {
  const r = rec({ status: 'completed', durationSec: 2000, positionSec: 500, chapters: [{ title: 'A', startSec: 0 }, { title: 'B', startSec: 1000 }], watchedRanges: [[0, 2000]] });
  const u = M.manual(r, 'uncomplete', settings, 5000);
  assert.deepEqual(u.watchedRanges, []);
  assert.notEqual(M.applyProgress(u, { positionSec: 510, watchedDelta: 5 }, settings, 6000).record.status, 'completed');
});
