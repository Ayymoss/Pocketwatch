const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const T = require('../extension/lib/takeout.js');
const F = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', 'takeout', n), 'utf8');

test('dates in en-GB, en-US (narrow NBSP, AM/PM), zones and ISO', () => {
  assert.equal(T.parseDate('17 Dec 2026, 09:55:38 GMT').ts, Date.UTC(2026, 11, 17, 9, 55, 38));
  assert.equal(T.parseDate('1 Jun 2026, 12:00:00 BST').ts, Date.UTC(2026, 5, 1, 11, 0, 0));
  assert.equal(T.parseDate('Dec 17, 2026, 9:55:38\u202fPM EST').ts, Date.UTC(2026, 11, 18, 2, 55, 38));
  assert.equal(T.parseDate('Jan 2, 2026, 12:05:00 AM PST').ts, Date.UTC(2026, 0, 2, 8, 5, 0));
  assert.equal(T.parseDate('3 Sept 2026, 10:00:00 GMT+2').ts, Date.UTC(2026, 8, 3, 8, 0, 0));
  assert.equal(T.parseDate('17 Dec 2026, 09:55:38 XYZT').zoneKnown, false);
  assert.equal(T.parseDate('2026-12-17T09:55:38Z').ts, Date.UTC(2026, 11, 17, 9, 55, 38));
  assert.equal(T.parseDate('yesterday'), null);
});

test('HTML watch history: videos, music, entities, removed titles; posts, ads, playables skipped', () => {
  const r = T.parseWatchHistoryHtml(F('watch-history-en-GB.html'));
  assert.deepEqual(r.skipped, { posts: 2, ads: 1, other: 1, badDate: 0 });
  assert.equal(r.watches.length, 4);
  const [a, b, c, a2] = r.watches;
  assert.deepEqual(a, { id: 'aaaaaaaaaaa', ts: Date.UTC(2026, 11, 17, 9, 55, 38), title: 'Tom & Jerry\'s "Best" Bits', channel: 'Sample Channel', channelId: 'UCaaaaaaaaaaaaaaaaaaaaaa', product: 'youtube' });
  assert.equal(b.product, 'music');
  assert.equal(c.title, null);
  assert.equal(c.channel, null);
  assert.equal(a2.ts, Date.UTC(2026, 5, 1, 11, 0, 0));
  const us = T.parseWatchHistoryHtml(F('watch-history-en-US.html'));
  assert.equal(us.watches.length, 2);
  assert.equal(us.zoneUnknown, 0);
});

test('JSON watch history matches the HTML parse', () => {
  const r = T.parseWatchHistoryJson(JSON.parse(F('watch-history.json')));
  assert.equal(r.watches.length, 3);
  assert.deepEqual(r.skipped, { posts: 1, ads: 1, other: 0, badDate: 0 });
  assert.equal(r.watches[0].title, 'Tom & Jerry\'s "Best" Bits');
  assert.equal(r.watches[0].channelId, 'UCaaaaaaaaaaaaaaaaaaaaaa');
  assert.equal(r.watches[1].product, 'music');
  assert.equal(r.watches[2].title, null);
});

test('playlist CSVs (current and old format); subscriptions recognised but not a playlist', () => {
  const wl = T.parsePlaylistCsv(F('Watch later-videos.csv'), 'Takeout/YouTube and YouTube Music/playlists/Watch later-videos.csv');
  assert.equal(wl.name, 'Watch later');
  assert.deepEqual(wl.items.map((i) => i.id), ['aaaaaaaaaaa', 'ggggggggggg']);
  assert.equal(wl.items[0].addedTs, Date.UTC(2026, 9, 1, 12, 0, 0));
  const old = T.parsePlaylistCsv(F('Old Format.csv'), 'Old Format.csv');
  assert.deepEqual(old.items, [{ id: 'hhhhhhhhhhh', addedTs: Date.UTC(2019, 4, 1, 10, 0, 0) }]);
  assert.equal(T.parsePlaylistCsv(F('subscriptions.csv'), 'subscriptions.csv'), null);
  assert.deepEqual(T.parseCsv('a,"b ""q"", c",d\r\n\r\ne,f'), [['a', 'b "q", c', 'd'], ['e', 'f']]);
});

test('file detection', () => {
  assert.equal(T.detect('watch-history.html', F('watch-history-en-GB.html')), 'watch_html');
  assert.equal(T.detect('watch-history.json', ''), 'watch_json');
  assert.equal(T.detect('search-history.html', ''), 'search');
  assert.equal(T.detect('Watch later-videos.csv', F('Watch later-videos.csv')), 'playlist');
  assert.equal(T.detect('subscriptions.csv', F('subscriptions.csv')), 'subscriptions');
  assert.equal(T.detect('playlists.csv', 'Playlist ID,Add new videos to top,Playlist Title (Original)'), 'playlist_index');
  assert.equal(T.detect('notes.txt', 'hello'), 'unknown');
});

test('de-duplication against what is already logged: Music added later, re-imports add nothing', () => {
  const w = (id, s, product) => ({ id, ts: s * 1000 + 250, product: product || 'youtube' });
  const all = [w('aaaaaaaaaaa', 100), w('bbbbbbbbbbb', 200, 'music'), w('ccccccccccc', 200)];
  // first import: YouTube only was written
  const logged = all.filter((x) => x.product !== 'music').map(T.watchKey);
  assert.deepEqual(T.notLogged(all, logged).map((x) => x.id), ['bbbbbbbbbbb']);
  // later: the Music play can still be added; everything else is already there
  assert.deepEqual(T.notLogged(all, new Set(all.map(T.watchKey))), []);
  // logs deleted: everything is new again
  assert.equal(T.notLogged(all, []).length, 3);
  assert.equal(T.watchKey({ id: 'aaaaaaaaaaa', ts: 100999 }), 'aaaaaaaaaaa@100');
  assert.equal(T.dedupe([w('aaaaaaaaaaa', 100), { id: 'aaaaaaaaaaa', ts: 100400 }]).length, 1);
});

test('the record\'s own lastWatchedAt counts as local evidence when the log is gone', () => {
  const H = 3600000;
  const plan = T.planHistory([{ id: 'aaaaaaaaaaa', status: 'queued', addedAt: 1 * H, lastWatchedAt: 50 * H }], [{ id: 'aaaaaaaaaaa', ts: 50 * H - 120000 }], {});
  assert.deepEqual(plan.map((p) => [p.suggest, p.reason]), [[false, 'probably_this_browser']]);
});

test('review plan: elsewhere vs this browser (local watch_start), before saving ignored, in-progress needs local evidence', () => {
  const H = 3600000, D = 24 * H;
  const recs = [
    { id: 'aaaaaaaaaaa', status: 'queued', addedAt: 10 * H },
    { id: 'bbbbbbbbbbb', status: 'in_progress', addedAt: 10 * H, lastWatchedAt: 3 * D, positionSec: 300 },
    { id: 'ccccccccccc', status: 'queued', addedAt: 10 * H },
    { id: 'ddddddddddd', status: 'completed', addedAt: 1 * H },
    { id: 'eeeeeeeeeee', status: 'queued', addedAt: 10 * H },
    { id: 'fffffffffff', status: 'in_progress', addedAt: 10 * H, positionSec: 900 },
    { id: 'ggggggggggg', status: 'in_progress', addedAt: 10 * H, positionSec: 900 },
  ];
  const watches = [
    { id: 'aaaaaaaaaaa', ts: 30 * H, title: 'A' },
    // watched here Monday and Wednesday: both history entries are this browser, not "elsewhere"
    { id: 'bbbbbbbbbbb', ts: 1 * D + 5 * 60000 }, { id: 'bbbbbbbbbbb', ts: 3 * D + 60000 },
    { id: 'ccccccccccc', ts: 5 * H },
    { id: 'ddddddddddd', ts: 30 * H },
    { id: 'fffffffffff', ts: 2 * D },
    { id: 'ggggggggggg', ts: 2 * D }, { id: 'ggggggggggg', ts: 5 * D },
  ];
  const local = { bbbbbbbbbbb: [1 * D, 3 * D], ggggggggggg: [2 * D] };
  const plan = T.planHistory(recs, watches, local);
  assert.deepEqual(plan.map((p) => [p.id, p.suggest, p.reason]), [
    ['ggggggggggg', true, 'watched_elsewhere'],
    ['bbbbbbbbbbb', false, 'probably_this_browser'],
    ['fffffffffff', false, 'in_progress_unsure'],
    ['aaaaaaaaaaa', true, 'watched_elsewhere'],
  ]);
  assert.equal(plan.find((p) => p.id === 'aaaaaaaaaaa').title, 'A');
  assert.equal(plan[0].elsewhereCount, 1);
  const facts = T.historyFacts(recs, watches);
  assert.deepEqual(facts.ccccccccccc, { count: 1, firstTs: 5 * H, lastTs: 5 * H });
  assert.equal(facts.eeeeeeeeeee, undefined);
});
