const test = require('node:test');
const assert = require('node:assert/strict');
const Y = require('../extension/lib/ytsync.js');
const S = require('../extension/lib/settings.js');
const M = require('../extension/lib/model.js');

const cfg = S.withDefaults({});
const NOW = new Date(2026, 11, 18, 15, 0, 0).getTime(); // Fri 18 Dec 2026, 15:00 local
const day = (y, m, d) => new Date(y, m, d).getTime();

test('day labels: today, yesterday, weekdays, month-day in both orders, with and without year', () => {
  assert.equal(Y.dayFromLabel('Today', NOW), day(2026, 11, 18));
  assert.equal(Y.dayFromLabel('Yesterday', NOW), day(2026, 11, 17));
  assert.equal(Y.dayFromLabel('Monday', NOW), day(2026, 11, 14));
  assert.equal(Y.dayFromLabel('Friday', NOW), day(2026, 11, 11)); // a week ago, not today
  assert.equal(Y.dayFromLabel('Dec 3', NOW), day(2026, 11, 3));
  assert.equal(Y.dayFromLabel('3 Dec', NOW), day(2026, 11, 3));
  assert.equal(Y.dayFromLabel('Dec 25', NOW), day(2025, 11, 25)); // no year and in the future: last year
  assert.equal(Y.dayFromLabel('Nov 30, 2024', NOW), day(2024, 10, 30));
  assert.equal(Y.dayFromLabel('Vendredi', NOW), null);
  assert.equal(Y.dayFromLabel('', NOW), null);
});

// synthetic history page data: an old-style section and a new lockup section
const data = {
  contents: { twoColumnBrowseResultsRenderer: { tabs: [{ tabRenderer: { content: { sectionListRenderer: { contents: [
    { itemSectionRenderer: {
      header: { itemSectionHeaderRenderer: { title: { runs: [{ text: 'Today' }] } } },
      contents: [
        { videoRenderer: { videoId: 'aaaaaaaaaaa', title: { runs: [{ text: 'Part one' }] }, ownerText: { runs: [{ text: 'Chan A' }] }, lengthText: { simpleText: '20:00' },
          thumbnailOverlays: [{ thumbnailOverlayResumePlaybackRenderer: { percentDurationWatched: 45 } }] } },
        { videoRenderer: { videoId: 'bbbbbbbbbbb', title: { simpleText: 'No bar' }, lengthText: { simpleText: '5:00' } } },
        { reelShelfRenderer: { items: [{ shortsLockupViewModel: { onTap: { innertubeCommand: { reelWatchEndpoint: { videoId: 'sssssssssss' } } } } }] } },
      ] } },
    { itemSectionRenderer: {
      header: { itemSectionHeaderRenderer: { title: { simpleText: 'Monday' } } },
      contents: [
        { lockupViewModel: { contentId: 'ccccccccccc', contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
          contentImage: { thumbnailViewModel: { overlays: [{ thumbnailBottomOverlayViewModel: {
            progressBar: { thumbnailOverlayProgressBarViewModel: { startPercent: 96 } },
            badges: [{ thumbnailBadgeViewModel: { text: '1:02:03' } }] } }] } },
          metadata: { lockupMetadataViewModel: { title: { content: 'Long one' },
            metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: 'Chan C' } }] }] } } } } } },
        { lockupViewModel: { contentId: 'PLxxxxxxxxxxxxx', contentType: 'LOCKUP_CONTENT_TYPE_PLAYLIST' } },
        { lockupViewModel: { contentId: 'aaaaaaaaaaa', contentType: 'LOCKUP_CONTENT_TYPE_VIDEO' } },
      ] } },
    { continuationItemRenderer: { continuationEndpoint: {} } },
  ] } } } }] } },
};

test('parseHistory: both renderer generations, days, progress, no shorts or playlists, hasMore', () => {
  const { items, hasMore } = Y.parseHistory(data, NOW);
  assert.equal(hasMore, true);
  assert.deepEqual(items.map((i) => i.id), ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc', 'aaaaaaaaaaa']);
  const [a, b, c, a2] = items;
  assert.deepEqual([a.pct, a.durationSec, a.title, a.channel, a.day], [45, 1200, 'Part one', 'Chan A', day(2026, 11, 18)]);
  assert.equal(b.pct, null);
  assert.deepEqual([c.pct, c.durationSec, c.title, c.channel, c.day], [96, 3723, 'Long one', 'Chan C', day(2026, 11, 14)]);
  assert.equal(a2.day, day(2026, 11, 14)); // same video on another day is its own entry
});

test('signed-in flag and account id from the page config', () => {
  assert.equal(Y.signedIn('..."LOGGED_IN":true,...'), true);
  assert.equal(Y.signedIn('..."LOGGED_IN":false,...'), false);
  assert.equal(Y.signedIn('nothing'), null);
  assert.equal(Y.accountOf('"DATASYNC_ID":"abc123||"'), 'abc123');
});

const rec = (o) => Object.assign(M.newRecord('aaaaaaaaaaa', NOW - 30 * 86400000), { durationSec: 1200 }, o);

test('applyRemote: partial watch elsewhere moves the bookmark forward and starts the video', () => {
  const out = Y.applyRemote(rec({}), { pct: 45, day: day(2026, 11, 18) }, cfg, NOW);
  assert.equal(out.kind, 'progress');
  assert.equal(out.record.positionSec, 540);
  assert.equal(out.record.status, 'in_progress');
  assert.equal(out.record.watchedSec, 0); // no watch time invented here
  assert.equal(out.record.lastWatchedAt, null);
  assert.deepEqual([out.record.remote.pct, out.record.remote.day], [45, day(2026, 11, 18)]);
});

test('applyRemote: never backwards, small gains ignored', () => {
  assert.equal(Y.applyRemote(rec({ positionSec: 900, status: 'in_progress' }), { pct: 40, day: NOW }, cfg, NOW).kind, 'seen');
  assert.equal(Y.applyRemote(rec({ positionSec: 500, status: 'in_progress' }), { pct: 43, day: NOW }, cfg, NOW).kind, 'seen'); // 516 s: under the margin
});

test('applyRemote: 90%+ elsewhere completes; completed is never touched', () => {
  const out = Y.applyRemote(rec({ status: 'in_progress', positionSec: 100 }), { pct: 92, day: NOW }, cfg, NOW);
  assert.equal(out.kind, 'completed');
  assert.equal(out.record.status, 'completed');
  assert.equal(out.record.completedElsewhere, true);
  const done = Y.applyRemote(rec({ status: 'completed', completedAt: 1 }), { pct: 10, day: NOW }, cfg, NOW);
  assert.equal(done.kind, 'seen');
  assert.equal(done.record.status, 'completed');
});

test('applyRemote: an undone or reset video is not redone by the same reading, only by a newer watch', () => {
  const first = Y.applyRemote(rec({}), { pct: 95, day: day(2026, 11, 17) }, cfg, NOW).record;
  const undone = Object.assign({}, first, { status: 'queued', completedAt: null, positionSec: 0 }); // Undo / Not watched
  assert.equal(Y.applyRemote(undone, { pct: 95, day: day(2026, 11, 17) }, cfg, NOW), null); // the next sync
  assert.equal(Y.applyRemote(undone, { pct: 95, day: null }, cfg, NOW), null); // a thumbnail bar, any day
  assert.equal(Y.applyRemote(undone, { pct: 95, day: day(2026, 11, 18) }, cfg, NOW).kind, 'completed'); // watched again today
});

test('applyRemote: a reading of my own watch in this browser changes nothing (keeps an undone "Marked complete")', () => {
  const mine = rec({ status: 'in_progress', positionSec: 1140, lastPositionSec: 1140, lastWatchedAt: NOW - 60000 });
  assert.equal(Y.applyRemote(mine, { pct: 95, day: null }, cfg, NOW).kind, 'seen');
});

test('applyRemote: no duration yet: completes from the percentage alone, takes the duration from the page', () => {
  const r = rec({ durationSec: null });
  assert.equal(Y.applyRemote(r, { pct: 50, day: NOW }, cfg, NOW).kind, 'seen');
  const out = Y.applyRemote(r, { pct: 50, day: NOW, durationSec: 600 }, cfg, NOW);
  assert.deepEqual([out.kind, out.record.durationSec, out.record.positionSec], ['progress', 600, 300]);
  assert.equal(Y.applyRemote(r, { pct: 97, day: NOW }, cfg, NOW).kind, 'completed');
});

test('applyRemote: an archived video watched elsewhere comes back', () => {
  const out = Y.applyRemote(rec({ status: 'archived', archivedAt: 5 }), { pct: 50, day: NOW }, cfg, NOW);
  assert.deepEqual([out.record.status, out.record.archivedAt], ['in_progress', null]);
});

test('hasGap: only when the page has more and its oldest day is after the last sync', () => {
  const items = [{ day: day(2026, 11, 18) }, { day: day(2026, 11, 16) }];
  assert.equal(Y.hasGap(items, true, day(2026, 11, 14) + 5000), true);
  assert.equal(Y.hasGap(items, true, day(2026, 11, 16) + 5000), false);
  assert.equal(Y.hasGap(items, false, day(2026, 11, 14)), false);
  assert.equal(Y.hasGap(items, true, 0), false); // first sync
});

test('watchTs: now for today, midday otherwise', () => {
  assert.equal(Y.watchTs(day(2026, 11, 18), NOW), NOW);
  assert.equal(Y.watchTs(day(2026, 11, 14), NOW), day(2026, 11, 14) + 43200000);
});

test('contradicted: drops synced entries the history list does not show', () => {
  const Y2 = require('../extension/lib/ytsync.js');
  const DAY = Y2.DAY;
  const now = new Date(2026, 11, 20, 15, 0).getTime();
  const today = Y2.midnight(now), yest = today - DAY, d2 = today - 2 * DAY;
  const ev = (id, videoId, ts, extra) => Object.assign({ id, type: 'historical_watch', surface: 'youtube_history', videoId, ts, data: { source: 'youtube_history' } }, extra || {});
  const events = [
    ev(1, 'RealToday01', today + 3600e3),
    ev(2, 'FakeToday01', today + 7200e3),            // a recommendation, not in history
    ev(3, 'RealYest001', yest + DAY / 2),
    ev(4, 'MovedLater1', yest + DAY / 2),            // watched again today: listed under today only
    ev(5, 'OldDay00001', d2 + DAY / 2),              // the last day shown may go on: not judged
    ev(6, 'TakeoutVid1', today + 1000, { data: { source: 'takeout_html' } }),
    ev(7, 'OtherSurf01', today + 1000, { surface: 'takeout' }),
  ];
  const list = [{ day: today, ids: ['RealToday01', 'MovedLater1'] }, { day: yest, ids: ['RealYest001'] }, { day: d2, ids: [] }];
  assert.deepEqual(Y2.contradicted(list, true, events, now), [2]);
  // whole history shown: the oldest day is judged too
  assert.deepEqual(Y2.contradicted(list, false, events, now), [2, 5]);
  // unreadable day or out-of-order list: judge nothing
  assert.deepEqual(Y2.contradicted([{ day: null, ids: [] }], false, events, now), []);
  assert.deepEqual(Y2.contradicted([{ day: yest, ids: [] }, { day: today, ids: [] }], false, events, now), []);
  assert.deepEqual(Y2.contradicted([], false, events, now), []);
});

test('parseHistory: items outside a day section are not history', () => {
  const Y2 = require('../extension/lib/ytsync.js');
  const now = new Date(2026, 11, 20, 15, 0).getTime();
  const vr = (id) => ({ videoRenderer: { videoId: id, title: { simpleText: id } } });
  const data = { contents: [
    { itemSectionRenderer: { header: { h: { title: { simpleText: 'Today' } } }, contents: [vr('InHistory01')] } },
    { itemSectionRenderer: { contents: [vr('NoHeading01')] } },
    { richGridRenderer: { contents: [vr('Recommend01')] } },
  ] };
  assert.deepEqual(Y2.parseHistory(data, now).items.map((i) => i.id), ['InHistory01']);
  assert.deepEqual(Y2.parseHistory({ contents: [vr('Recommend01')] }, now).items, []);
});

test('contradicted: a list loaded before an entry was logged says nothing about it', () => {
  const now = new Date(2026, 11, 20, 15, 0).getTime(), today = Y.midnight(now);
  const e = { id: 9, type: 'historical_watch', surface: 'youtube_history', videoId: 'PhoneNoon01', ts: today + 12 * 3600e3, data: { source: 'youtube_history' } };
  const list = [{ day: today, ids: ['Morning0001'] }, { day: today - Y.DAY, ids: [] }];
  assert.deepEqual(Y.contradicted(list, true, [e], now, today + 9 * 3600e3), []);
  assert.deepEqual(Y.contradicted(list, true, [e], now, today + 13 * 3600e3), [9]);
});

test('parseHistory: the list of ids includes Shorts, and is empty when a heading cannot be read', () => {
  const now = new Date(2026, 11, 20, 15, 0).getTime();
  const sec = (label, ...contents) => ({ itemSectionRenderer: { header: { h: { title: { simpleText: label } } }, contents } });
  const vr = (id) => ({ videoRenderer: { videoId: id } }), short = (id) => ({ shortsLockupViewModel: { onTap: { reelWatchEndpoint: { videoId: id } } } });
  const out = Y.parseHistory({ contents: [sec('Today', vr('Video000001'), short('Short000001'))] }, now);
  assert.deepEqual([out.items.map((i) => i.id), out.list], [['Video000001'], [{ day: Y.midnight(now), ids: ['Video000001', 'Short000001'] }]]);
  assert.deepEqual(Y.parseHistory({ contents: [sec('Today', vr('Video000001')), sec('Gestern', vr('Video000002'))] }, now).list, []);
});
