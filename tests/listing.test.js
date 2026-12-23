const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../extension/lib/listing.js'), M = require('../extension/lib/model.js'), S = require('../extension/lib/settings.js');
const settings = S.withDefaults({});
const r = (id, o) => Object.assign(M.newRecord(id, 100), o);
const base = { historyRows: [], histSrc: 'all', filter: {}, sort: 'recent', settings, series: null, openSeries: new Set() };
const ids = (x) => x.list.map((v) => v.id);

test('Completed is one timeline; partly watched history is listed only under its own chip, and never counted', () => {
  const o = Object.assign({}, base, { view: 'completed', status: 'completed', records: [r('lib', { status: 'completed', completedAt: 50 }), r('q')],
    historyRows: [{ id: 'new', lastTs: 90, firstTs: 1 }, { id: 'half', lastTs: 80, firstTs: 2, partial: true }, { id: 'old', lastTs: 10, firstTs: 3 }] });
  assert.deepEqual(ids(L.build(o)), ['new', 'lib', 'old']);
  assert.deepEqual(ids(L.build(Object.assign({}, o, { histSrc: 'history' }))), ['new', 'half', 'old']);
  assert.deepEqual(ids(L.build(Object.assign({}, o, { histSrc: 'library' }))), ['lib']);
  assert.deepEqual(L.counts(o.records, o.historyRows, 'history'), { continue: 0, queued: 1, archived: 0, completed: 3 });
  assert.equal(L.counts(o.records, o.historyRows, 'library').completed, 1);
});

test('sorting: unknown lengths last; every sort works on history rows too', () => {
  const recs = [r('u1'), r('long', { durationSec: 900 }), r('u2'), r('short', { durationSec: 60 })];
  const o = Object.assign({}, base, { view: 'queued', status: 'queued', records: recs });
  assert.deepEqual(ids(L.build(Object.assign({}, o, { sort: 'length' }))), ['short', 'long', 'u1', 'u2']);
  assert.deepEqual(ids(L.build(Object.assign({}, o, { sort: 'remaining' }))), ['short', 'long', 'u1', 'u2']);
  const h = Object.assign({}, base, { view: 'completed', status: 'completed', records: [], historyRows: [{ id: 'a', firstTs: 1, lastTs: 9 }, { id: 'b', firstTs: 5, lastTs: 6 }] });
  assert.deepEqual(['added', 'oldest', 'channel', 'nonsense'].map((sort) => ids(L.build(Object.assign({}, h, { sort }))).join()), ['b,a', 'a,b', 'b,a', 'a,b']);
});

test('grouping by channel keeps the order inside each; filters apply first', () => {
  const recs = [r('a1', { channel: 'A', addedAt: 1 }), r('b1', { channel: 'B', addedAt: 3 }), r('b2', { channel: 'B', addedAt: 2 }), r('c1', { channel: 'C', addedAt: 9, tags: ['x'] })];
  const o = Object.assign({}, base, { view: 'queued', status: 'queued', records: recs, sort: 'added', group: true });
  assert.deepEqual(ids(L.build(o)), ['b1', 'b2', 'a1', 'c1']);
  assert.deepEqual(ids(L.build(Object.assign({}, o, { filter: { tag: 'x' } }))), ['c1']);
});

test('a series folds under its first part; open lists the rest; searching unfolds it', () => {
  const recs = [r('p2', { addedAt: 5 }), r('x', { addedAt: 4 }), r('p1', { addedAt: 1 })];
  const g = { key: 'k', ids: ['p1', 'p2', 'gone'] };
  const series = { groups: [g], byId: new Map([['p1', 'k'], ['p2', 'k'], ['gone', 'k']]) };
  const o = Object.assign({}, base, { view: 'queued', status: 'queued', records: recs, sort: 'added', series });
  const shut = L.build(o);
  assert.deepEqual([ids(shut), shut.stackOf.get('p1').members.length, shut.childOf.size], [['p1', 'x'], 2, 0]);
  const open = L.build(Object.assign({}, o, { openSeries: new Set(['k']) }));
  assert.deepEqual([ids(open), open.childOf.get('p2')], [['p1', 'p2', 'x'], g]);
  assert.equal(L.build(Object.assign({}, o, { filter: { q: 'p' } })).stackOf.size, 0);
});

test('shift-click range: either direction, skips history rows, null when one end is not listed', () => {
  const list = [{ id: 'a' }, { id: 'h', kind: 'history' }, { id: 'b' }, { id: 'c' }];
  assert.deepEqual(L.range(list, 'c', 'a'), ['a', 'b', 'c']);
  assert.equal(L.range(list, 'a', 'zz'), null);
});
