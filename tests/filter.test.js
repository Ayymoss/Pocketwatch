const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../extension/lib/filter.js');

const D = 86400000, now = 1000 * D;
const r = (o) => Object.assign({ id: 'aaaaaaaaaaa', addedAt: now - D, durationSec: 1200, channel: 'Chan', originalTitle: 'A talk about maths', tags: ['talks'] }, o);

test('length buckets use full length; unknown length never matches a bucket', () => {
  assert.ok(F.matches(r({ durationSec: 9 * 60 }), { len: 'lt10' }, now));
  assert.ok(!F.matches(r({ durationSec: 10 * 60 }), { len: 'lt10' }, now));
  assert.ok(F.matches(r({ durationSec: 10 * 60 }), { len: '10_30' }, now));
  assert.ok(F.matches(r({ durationSec: 3 * 3600 }), { len: '2h' }, now));
  assert.ok(!F.matches(r({ durationSec: null }), { len: '2h' }, now));
});

test('channel, tag, date added and search combine', () => {
  assert.ok(F.matches(r(), { channel: 'Chan', tag: 'talks', added: '7d', q: 'MATHS talk' }, now));
  assert.ok(!F.matches(r(), { tag: 'music' }, now));
  assert.ok(!F.matches(r({ addedAt: now - 10 * D }), { added: '7d' }, now));
  assert.ok(F.matches(r({ addedAt: now - 400 * D }), { added: 'old' }, now));
  assert.ok(!F.matches(r(), { added: 'old' }, now));
  assert.ok(F.matches(r({ note: 'recommended by sam' }), { q: 'sam' }, now));
  assert.ok(!F.matches(r(), { q: 'physics' }, now));
  // history rows: title + firstTs
  assert.ok(F.matches({ title: 'Some lecture', firstTs: now - D }, { q: 'lecture', added: '7d' }, now));
});

test('describe never includes search text; tags parse and count', () => {
  assert.equal(F.describe({ q: 'secret words', len: '2h' }), 'filtered: 2 hr+, search');
  assert.equal(F.describe({}), '');
  assert.deepEqual(F.parseTags(' Talks, maths,, talks , '), ['talks', 'maths']);
  assert.deepEqual(F.allTags([{ tags: ['a', 'b'] }, { tags: ['b'] }]), [{ tag: 'b', count: 2 }, { tag: 'a', count: 1 }]);
});
