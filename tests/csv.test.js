const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../extension/lib/csv.js');

test('cells: quoting, arrays, formula neutralising', () => {
  assert.equal(C.cell('a,b'), '"a,b"');
  assert.equal(C.cell('say "hi"'), '"say ""hi"""');
  assert.equal(C.cell(['x', 'y']), 'x; y');
  assert.equal(C.cell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.equal(C.cell('-12'), '-12');
  assert.equal(C.cell(null), '');
});

test('library CSV has a header and one row per record', () => {
  const csv = C.libraryCsv([{ id: 'aaaaaaaaaaa', url: 'u', status: 'queued', originalTitle: 'T, with comma', tags: ['a', 'b'], addedAt: 0 }]);
  const lines = csv.trim().split('\r\n');
  assert.equal(lines.length, 2);
  assert.ok(lines[0].startsWith('id,url,status,title'));
  assert.ok(lines[1].includes('"T, with comma"'));
  assert.ok(lines[1].includes('a; b'));
});

test('events CSV flattens data keys', () => {
  const csv = C.eventsCsv([{ ts: 0, type: 'seek', data: { from: 1, to: 9 } }, { ts: 1, type: 'seek', data: { from: 2, delta: 3 } }]);
  const [h, a, b] = csv.trim().split('\r\n');
  assert.ok(h.endsWith('data.from,data.to,data.delta'));
  assert.ok(a.endsWith('1,9,'));
  assert.ok(b.endsWith('2,,3'));
});
