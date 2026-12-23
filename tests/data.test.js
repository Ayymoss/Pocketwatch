/* Data safety: imported records, undo, series corrections, metadata retries, backups (the real bg/store.js and bg/meta.js). */
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../extension/lib/model.js'), S = require('../extension/lib/settings.js'), SER = require('../extension/lib/series.js');
const cfg = S.withDefaults({});
const A = 'AAAAAAAAAAA', B = 'BBBBBBBBBBB', C = 'CCCCCCCCCCC', D = 'DDDDDDDDDDD';
const rec = (id, o) => Object.assign(M.newRecord(id, 1000), o);

test('sanitiseRecord: nothing malformed gets through; a good record is unchanged', () => {
  assert.equal(M.sanitiseRecord({ id: 'x' }), null); assert.equal(M.sanitiseRecord(null), null); assert.equal(M.sanitiseRecord({ id: { toString: () => A } }), null);
  const bad = M.sanitiseRecord({ id: A, url: 'https://evil.example/', tags: 5, status: 'nope', watchedRanges: 'x', chapters: [null, { startSec: '7', title: 3 }], positionSec: -4, durationSec: 'long',
    channelUrl: 'javascript:alert(1)', snapshot: { chapters: 1, tags: null, description: 4 }, sponsor: { segments: 'x' }, availability: null, addedContext: { referrer: 5, surface: 'home' }, title: '<b>' });
  assert.equal(bad.url, 'https://www.youtube.com/watch?v=' + A);
  assert.deepEqual([bad.tags, bad.status, bad.watchedRanges, bad.positionSec, bad.durationSec, bad.channelUrl], [[], 'queued', [], 0, null, null]);
  assert.deepEqual(bad.chapters, [{ title: '3', startSec: 7 }]);
  assert.deepEqual([bad.snapshot.chapters, bad.snapshot.description, bad.sponsor.segments, bad.availability.state, bad.addedContext], [[], null, [], 'available', { surface: 'home' }]);

  const good = rec(A, { durationSec: 600, positionSec: 30, lastPositionSec: 30, status: 'in_progress', tags: ['maths'], channel: 'Ch', channelUrl: 'https://www.youtube.com/channel/x', watchedRanges: [[0, 30]], chapters: [{ title: 'a', startSec: 0 }],
    snapshot: { originalTitle: 'T', dearrowTitle: null, domTitle: null, channel: 'Ch', channelId: null, description: 'd', uploadDate: null, tags: ['x'], chapters: [], viewCount: 5, capturedAt: 1, hasThumb: true },
    sponsor: { segments: [{ category: 'intro', start: 1, end: 5, actionType: 'skip' }], fetchedAt: 1, categories: ['intro'], effectiveDurationSec: 596 }, ryd: { likes: 1, dislikes: 2, ratio: 0.3, fetchedAt: 1 },
    remote: { pct: 5, day: 1, source: 'youtube_history', at: 1 }, watchedElsewhere: { count: 1, firstTs: 1, lastTs: 1, importedAt: 1 }, addedContext: { surface: 'home', source: 'thumb_button', gathered: true, livePositionSec: 4 } });
  const out = M.sanitiseRecord(JSON.parse(JSON.stringify(good)));
  for (const k of Object.keys(good)) if (k !== 'snapshot') assert.deepEqual(out[k], good[k], k);
  for (const k of Object.keys(good.snapshot)) if (good.snapshot[k] !== null) assert.deepEqual(out.snapshot[k], good.snapshot[k], 'snapshot.' + k);
});

test('one rule for finished: a measured position by the threshold, a bare percentage by completePct', () => {
  const threeHours = 10800;
  assert.equal(M.isFinished({ positionSec: 0.92 * threeHours, durationSec: threeHours }, cfg), false);
  assert.equal(M.isFinished({ positionSec: threeHours - 60, durationSec: threeHours }, cfg), true);
  assert.equal(M.isFinished({ pct: 92, durationSec: threeHours }, cfg), true);
  assert.equal(M.isFinished({ pct: 53 }, cfg), false); assert.equal(M.isFinished({}, cfg), false);
});

test('"Mark not watched" sticks: a position at the end is forgotten, one in the middle is kept', () => {
  const done = M.manual(rec(A, { durationSec: 1000, positionSec: 1000, status: 'completed' }), 'uncomplete', cfg);
  assert.deepEqual([done.status, done.positionSec], ['queued', 0]);
  assert.equal(M.applyProgress(done, { positionSec: 3, watchedDelta: 3 }, cfg).transition, null);
  assert.equal(M.manual(rec(A, { durationSec: 1000, positionSec: 400, status: 'completed' }), 'uncomplete', cfg).positionSec, 400);
});

test('undo puts back exactly what the change altered, and only that', () => {
  const before = rec(A, { durationSec: 1000, positionSec: 200, status: 'archived', archivedAt: 77, watchedRanges: [[0, 200]], note: 'old' });
  const undo = JSON.parse(JSON.stringify(M.undoState(before)));
  const changed = Object.assign(M.manual(before, 'complete', cfg), { note: 'new' });
  const back = M.applyUndo(changed, undo);
  assert.deepEqual([back.status, back.archivedAt, back.completedAt, back.watchedRanges, back.positionSec, back.note], ['archived', 77, null, [[0, 200]], 200, 'new']);
  assert.equal(M.applyUndo(changed, { status: 'junk' }).status, 'queued');
});

test('tags are stored one way, whoever adds them', () => {
  assert.deepEqual(M.normaliseTags(['Watch later', 'watch  LATER ', 'Maths, physics', '', null, 7]), ['watch later', 'maths physics', '7']);
  assert.deepEqual(M.migrate({ records: { [A]: rec(A, { tags: ['Watch later'] }) } }, 1).records[A].tags, ['watch later']);
});

test('series corrections survive a new part that sorts first', () => {
  const r = (id, t) => rec(id, { channelId: 'ch', originalTitle: t });
  const two = [r(A, 'Building a CPU core part 1'), r(B, 'Building a CPU core part 2')];
  const key = SER.build(two, {}).groups[0].key;
  let o = SER.editOverrides({}, { op: 'confirm', key }); o = SER.editOverrides(o, { op: 'order', key, ids: [B, A] });
  o = SER.editOverrides(o, { op: 'add', key, id: D });
  const more = [r(C, 'Building a CPU core design part 3'), ...two, r(D, 'Something else')];
  const g = SER.build(more, o).groups[0];
  assert.deepEqual([g.key, g.confidence, g.ids.slice(0, 2)], [key, 'high', [B, A]]);
  assert.ok(g.ids.includes(D) && g.ids.includes(C));
  assert.equal(SER.build(more, SER.editOverrides({}, { op: 'reject', key })).groups.length, 0);
});

test('mergeOverrides: mine win, the rest is added; junk is dropped', () => {
  const mine = { accepted: ['k1'], manual: { m1: { title: 'Mine', ids: [A, B] } } };
  const out = SER.mergeOverrides(mine, { rejected: ['k1', 'k2'], accepted: 'x', removed: { [A]: true, [D]: true, junk: true }, manual: { m2: { title: 5, ids: [B, C, 'bad'] } }, order: { k3: [C, D] }, extra: null });
  assert.deepEqual(out, { rejected: ['k2'], accepted: ['k1'], removed: { [D]: true }, manual: { m1: { title: 'Mine', ids: [A, B] }, m2: { title: '5', ids: [C] } }, order: { k3: [C, D] }, extra: {} });
});

// ---------- the real background modules over a fake browser.storage ----------
function background(files, wl) {
  const disk = {};
  const copy = (x) => JSON.parse(JSON.stringify(x));
  global.browser = { storage: { local: {
    get: async (k) => { const c = copy(disk); return k == null ? c : Object.fromEntries([].concat(k).filter((x) => x in c).map((x) => [x, c[x]])); },
    set: async (o) => { Object.assign(disk, copy(o)); }, remove: async (k) => { for (const x of [].concat(k)) delete disk[x]; } } } };
  global.WL = Object.assign({ model: M, settings: S, series: SER, url: require('../extension/lib/url.js'), sponsor: require('../extension/lib/sponsor.js'), parse: require('../extension/lib/parse.js') }, wl);
  for (const f of files) { const p = require.resolve('../extension/bg/' + f); delete require.cache[p]; require(p); }
  return { disk, WL: global.WL };
}

test('backups carry series corrections; a restore replaces everything and tolerates old or broken backups', async () => {
  const { disk, WL } = background(['store.js']);
  await WL.store.put(rec(A, { tags: ['x'] }));
  await WL.store.updateSeriesOverrides((o) => SER.editOverrides(o, { op: 'confirm', key: 'k' }));
  const snap = await WL.store.snapshot();
  assert.deepEqual([snap.schemaVersion, snap.seriesOverrides.accepted], [M.SCHEMA_VERSION, ['k']]);
  await WL.store.put(rec(B)); await WL.store.updateSeriesOverrides((o) => SER.editOverrides(o, { op: 'reject', key: 'k' }));
  await WL.store.replaceAll(snap);
  assert.deepEqual(Object.keys(disk).filter((k) => k.startsWith('v:')), ['v:' + A]);
  assert.deepEqual([disk.seriesOverrides.accepted, disk.seriesOverrides.rejected, Object.keys(disk.index)], [['k'], [], [A]]);
  await WL.store.replaceAll({ schemaVersion: 1, records: [rec(C, { tags: ['Watch later'] }), null, { id: 'bad' }] });
  assert.deepEqual([disk['v:' + C].tags, disk.seriesOverrides.accepted], [['watch later'], ['k']]); // an old backup says nothing about series
});

test('a rate-limited watch page is asked again; the title from oEmbed is used meanwhile', async () => {
  const errors = [];
  const { disk, WL } = background(['store.js', 'meta.js'], { log: { error: async (w) => { errors.push(w); }, record: async () => {} }, db: {} });
  await WL.store.put(rec(A));
  global.fetch = async (u) => (u.includes('oembed') ? { ok: true, status: 200, json: async () => ({ title: 'T', author_name: 'C' }) } : { ok: false, status: 429, text: async () => '' });
  await WL.meta.enqueue(A, ['meta']); await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual([disk['v:' + A].originalTitle, disk['v:' + A].meta.fetchedAt, disk.metaQueue.map((q) => [q.id, q.tasks])], ['T', null, [[A, ['meta']]]]);
  // and a record an earlier version gave up on is picked up again
  disk.metaQueue = []; disk['v:' + A].meta = { fetchedAt: 5, source: 'oembed', attempts: 0 };
  assert.equal(await WL.meta.sweep(), 1); assert.equal(disk.metaQueue[0].id, A);
  assert.deepEqual(errors, []);
});

test('the update to schema 2 keeps what is saved or removed while it runs', async () => {
  const { disk, WL } = background(['store.js']);
  for (const id of [A, B, C]) await WL.store.put(rec(id, { tags: ['Watch later'], positionSec: 100 }));
  disk.meta = { schemaVersion: 1 };
  await WL.store.migrateIfNeeded(async () => { await WL.store.update(A, (r) => Object.assign({}, r, { positionSec: 900 })); await WL.store.remove(B); });
  assert.deepEqual([disk['v:' + A].positionSec, disk['v:' + A].tags, 'v:' + B in disk, disk['v:' + C].tags, disk.meta.schemaVersion], [900, ['watch later'], false, ['watch later'], 2]);
});
