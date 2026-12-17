const test = require('node:test');
const assert = require('node:assert/strict');
const U = require('../extension/lib/usage.js');

const DAY = 86400000, now = Date.parse('2027-06-01');
const F = [
  { id: 'used_a_lot', name: 'A', surfaces: [], added: '2026-12-17' },
  { id: 'shown_never_used', name: 'B', surfaces: [], added: '2026-12-17' },
  { id: 'never_seen', name: 'C', surfaces: [], added: '2026-12-17' },
  { id: 'abandoned', name: 'D', surfaces: [], added: '2026-12-17' },
  { id: 'rerolly', name: 'E', surfaces: [], added: '2026-12-17' },
];
const ev = (type, featureId, ago, extra) => ({ type, ts: now - ago * DAY, data: Object.assign({ featureId }, extra || {}) });

test('feature rows: counts, windows and flags', () => {
  const events = [
    ev('feature_exposed', 'used_a_lot', 100), ev('feature_used', 'used_a_lot', 3), ev('feature_used', 'used_a_lot', 20), ev('feature_used', 'used_a_lot', 80),
    ev('feature_exposed', 'shown_never_used', 45, { count: 12, summary: true }),
    ev('feature_exposed', 'abandoned', 120), ev('feature_used', 'abandoned', 90),
    ev('feature_used', 'rerolly', 1), ev('friction', 'rerolly', 1, { kind: 'reroll_streak' }), ev('friction', 'rerolly', 2, { kind: 'reroll_streak' }), ev('friction', 'rerolly', 3, { kind: 'reroll_streak' }),
    ev('feature_used', 'not_registered', 1),
  ];
  const rows = Object.fromEntries(U.featureRows(F, events, { now }).map((r) => [r.id, r]));
  assert.equal(Object.keys(rows).length, 5);
  const a = rows.used_a_lot;
  assert.deepEqual([a.shown, a.used, a.used7, a.used30, a.used90, a.flags.length], [1, 3, 1, 2, 3, 0]);
  assert.equal(a.useRate, 3);
  assert.equal(rows.shown_never_used.shown, 12);
  assert.deepEqual(rows.shown_never_used.flags, ['never_used']);
  assert.deepEqual(rows.never_seen.flags, ['never_seen']);
  assert.deepEqual(rows.abandoned.flags, ['abandoned']);
  assert.deepEqual(rows.rerolly.flags, ['high_friction']);
  assert.equal(rows.rerolly.frictionKinds.reroll_streak, 3);
});

test('never used needs 30 days since first shown', () => {
  const rows = U.featureRows(F, [ev('feature_exposed', 'shown_never_used', 10)], { now });
  assert.deepEqual(rows.find((r) => r.id === 'shown_never_used').flags, []);
});

test('health: selector rates, errors, timings; report has no personal content and lists every feature', () => {
  const day = (ago) => now - ago * DAY;
  const events = [
    { type: 'selector_health', ts: day(1), data: { surface: 'home', thumbs: 30 } },
    { type: 'selector_health', ts: day(2), data: { surface: 'home', thumbs: 0 } },
    { type: 'selector_health', ts: day(10), data: { surface: 'home', thumbs: 20 } },
    { type: 'selector_health', ts: day(1), data: { surface: 'watch', actionBar: 0, video: 0 } },
    { type: 'error', ts: day(1), data: { where: 'library_page', message: 'boom' } },
    { type: 'error', ts: day(2), data: { where: 'library_page', message: 'boom' } },
    { type: 'timing', ts: day(1), data: { name: 'popup_open', ms: 40 } }, { type: 'timing', ts: day(1), data: { name: 'popup_open', ms: 400 } },
    { type: 'metadata_fetch', ts: day(1), data: { ok: true } }, { type: 'metadata_fetch', ts: day(1), data: { ok: false } },
  ];
  const h = U.health(events);
  assert.equal(h.errors[0].n, 2);
  assert.equal(h.timing[0].name, 'popup_open');
  assert.equal(h.timing[0].max, 400);
  const trend = U.selectorTrend(h.selectors, now, 7);
  const home = trend.find((t) => t.surface === 'home');
  assert.equal(home.recent, 0.5); assert.equal(home.before, 1);
  const rows = U.featureRows(F, [], { now });
  const md = U.improvementReport(rows, h, { now, version: '0.2.0', settings: [{ key: 'x', value: 1, default: 0, changed: true, nonDefaultDays: 3 }] });
  for (const f of F) assert.ok(md.includes('`' + f.id + '`'), f.id);
  assert.ok(md.includes('dropped'));
  assert.ok(md.includes('# Pocketwatch improvement report'));
  assert.ok(md.includes('`x`: 1 (default 0) for 3 days'));
});

test('settings drift and paths', () => {
  const schema = [{ key: 'a', default: true }, { key: 'b', default: 5 }];
  const changes = [{ ts: 1000 + 3600000, data: { key: 'a', from: true, to: false } }];
  const d = U.settingsDrift(schema, { a: false, b: 5 }, changes, { now: 1000 + 3 * DAY, installedAt: 1000 });
  assert.deepEqual(d.map((x) => [x.key, x.changed, x.revertedQuickly, x.nonDefaultDays]), [['a', true, true, 2], ['b', false, false, null]]);
  const used = [['surprise_me', 0], ['reroll', 1], ['reroll', 2], ['item_play', 3], ['surprise_me', 1000000], ['item_play', 1000001]]
    .map(([id, t]) => ({ ts: t, sessionId: 's', surface: 'extension_popup', data: { featureId: id } }));
  const p = U.paths(used, { gapMs: 60000 });
  assert.deepEqual(p.map((x) => x.path), ['surprise_me → reroll ×2 → item_play', 'surprise_me → item_play']);
});
