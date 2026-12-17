const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../extension/lib/parse.js');
const EV = require('../extension/lib/events.js');
const F = require('../extension/lib/features.js');
const FMT = require('../extension/lib/format.js');

const EXT = path.join(__dirname, '..', 'extension');

test('extractJsonAfter handles braces inside strings and escapes', () => {
  const html = '<script>var ytInitialPlayerResponse = {"a":"}{\\"x","b":{"c":[1,2,{"d":"\\\\"}]}};var other = {};</script>';
  assert.deepEqual(P.extractJsonAfter(html, 'ytInitialPlayerResponse = '), { a: '}{"x', b: { c: [1, 2, { d: '\\' }] } });
  assert.equal(P.extractJsonAfter('nothing here', 'ytInitialPlayerResponse = '), null);
  assert.equal(P.extractJsonAfter('ytInitialPlayerResponse = {"unterminated": ', 'ytInitialPlayerResponse = '), null);
});

test('player response -> metadata, stale id rejected', () => {
  const pr = {
    playabilityStatus: { status: 'OK' },
    videoDetails: { videoId: 'aaaaaaaaaaa', title: 'Original', author: 'Chan', channelId: 'UC1', lengthSeconds: '4530',
      shortDescription: '0:00 Intro\n1:00 Part one\n12:30 Part two', keywords: ['k'], viewCount: '123' },
    microformat: { playerMicroformatRenderer: { uploadDate: '2024-01-02', ownerProfileUrl: 'http://www.youtube.com/@chan' } },
  };
  const m = P.playerResponseToMeta(pr, 'aaaaaaaaaaa');
  assert.equal(m.originalTitle, 'Original');
  assert.equal(m.durationSec, 4530);
  assert.equal(m.channelId, 'UC1');
  assert.equal(m.uploadDate, '2024-01-02');
  assert.equal(m.viewCount, 123);
  assert.deepEqual(m.chapters, [{ title: 'Intro', startSec: 0 }, { title: 'Part one', startSec: 60 }, { title: 'Part two', startSec: 750 }]);
  assert.equal(m.availability.state, 'available');
  assert.equal(P.playerResponseToMeta(pr, 'bbbbbbbbbbb'), null);
});

test('availability reasons', () => {
  assert.equal(P.availabilityFrom({ status: 'ERROR', reason: 'This video has been removed by the uploader' }).reason, 'deleted');
  assert.equal(P.availabilityFrom({ status: 'UNPLAYABLE', reason: 'This video is private' }).reason, 'private');
  assert.equal(P.availabilityFrom({ status: 'UNPLAYABLE', reason: 'The uploader has not made this video available in your country' }).reason, 'region_blocked');
  assert.equal(P.availabilityFrom({ status: 'ERROR', reason: 'This video is no longer available because the YouTube account associated with this video has been terminated.' }).reason, 'account_terminated');
  assert.equal(P.availabilityFrom({ status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm your age' }).state, 'available');
});

test('description chapters follow YouTube rules', () => {
  assert.deepEqual(P.parseDescriptionChapters('Intro text\n00:00 Start\n05:10 - Middle bit\n1:02:03 End'), [
    { title: 'Start', startSec: 0 }, { title: 'Middle bit', startSec: 310 }, { title: 'End', startSec: 3723 }]);
  assert.deepEqual(P.parseDescriptionChapters('1:00 a\n2:00 b\n3:00 c'), [], 'must start at 0:00');
  assert.deepEqual(P.parseDescriptionChapters('0:00 a\n2:00 b'), [], 'needs three');
  assert.deepEqual(P.parseDescriptionChapters('0:00 a\n3:00 b\n2:00 c'), [], 'must ascend');
});

test('chapters from ytInitialData', () => {
  const data = { a: { markersMap: [{ value: { chapters: [
    { chapterRenderer: { title: { simpleText: 'B' }, timeRangeStartMillis: 60000 } },
    { chapterRenderer: { title: { simpleText: 'A' }, timeRangeStartMillis: 0 } },
  ] } }] } };
  assert.deepEqual(P.findChapters(data), [{ title: 'A', startSec: 0 }, { title: 'B', startSec: 60 }]);
});

test('DeArrow branding title selection and formatting', () => {
  const json = { vid: { titles: [
    { title: 'Original title', original: true, votes: 5 },
    { title: '>a lowercase title', original: false, votes: 0 },
  ] } };
  assert.equal(P.brandingToTitle(json, 'vid'), 'a lowercase title');
  assert.equal(P.brandingToTitle({ vid: { titles: [{ title: 'down', votes: -1 }] } }, 'vid'), null);
  assert.equal(P.brandingToTitle({}, 'vid'), null);
  assert.equal(P.oembedToMeta({ title: 'T', author_name: 'A', author_url: 'U' }).channel, 'A');
});

test('surface classification and formatting', () => {
  const s = FMT.surfaceFromUrl;
  assert.equal(s('https://www.youtube.com/'), 'home');
  assert.equal(s('https://www.youtube.com/results?search_query=x'), 'search');
  assert.equal(s('https://www.youtube.com/watch?v=aaaaaaaaaaa'), 'watch');
  assert.equal(s('https://www.youtube.com/@someone/videos'), 'channel');
  assert.equal(s('https://www.youtube.com/playlist?list=PL'), 'playlist');
  assert.equal(s('https://www.youtube.com/feed/subscriptions'), 'subscriptions');
  assert.equal(s('https://www.youtube.com/shorts/aaaaaaaaaaa'), 'shorts');
  assert.equal(s('https://www.reddit.com/'), 'other_site');
  assert.equal(FMT.clock(4530), '1:15:30');
  assert.equal(FMT.clock(65), '1:05');
  assert.equal(FMT.human(4530), '1 h 16 min');
  assert.equal(FMT.human(1500), '25 min');
  assert.equal(FMT.parseDurationText(' 1:02:03 '), 3723);
  assert.equal(FMT.parseDurationText('LIVE'), null);
});

// ---------- registry consistency ----------
function sources(dir) {
  const out = [];
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) out.push(...sources(p));
    else if (f.name.endsWith('.js')) out.push([p, fs.readFileSync(p, 'utf8')]);
  }
  return out;
}

test('every event type is documented in EVENTS.md and vice versa', () => {
  const md = fs.readFileSync(path.join(EXT, 'EVENTS.md'), 'utf8');
  const documented = new Set([...md.matchAll(/^\| `([a-z_]+)` \| (\d+) \|/gm)].map((m) => m[1]));
  for (const [type, info] of Object.entries(EV.TYPES)) {
    assert.ok(documented.has(type), `${type} missing from EVENTS.md`);
    const row = md.match(new RegExp('^\\| `' + type + '` \\| (\\d+) \\|', 'm'));
    assert.equal(Number(row[1]), info.v, `${type} version mismatch`);
  }
  for (const t of documented) assert.ok(EV.TYPES[t], `${t} documented but not in lib/events.js`);
});

test('every event type used in code exists in the catalogue', () => {
  const used = new Set();
  for (const [, src] of sources(EXT)) {
    for (const m of src.matchAll(/(?:logEvent|log)\(\s*'([a-z_]+)'/g)) used.add(m[1]);
    for (const m of src.matchAll(/type:\s*'([a-z_]+)'\s*,\s*(?:videoId|surface|data|tabId|ts|sessionId)/g)) used.add(m[1]);
  }
  for (const t of used) assert.ok(EV.TYPES[t], `event type '${t}' used in code but not registered`);
  assert.ok(used.size > 15, 'scanner found event uses');
});

test('every feature id used in code is registered', () => {
  const used = new Set();
  for (const [, src] of sources(EXT)) {
    for (const m of src.matchAll(/feature\(\s*'([a-z0-9_]+)'/g)) used.add(m[1]);
    for (const m of src.matchAll(/featureId:\s*'([a-z0-9_]+)'/g)) used.add(m[1]);
  }
  for (const id of used) assert.ok(F.isRegistered(id), `feature '${id}' used but not in features.js`);
  const ids = F.FEATURES.map((f) => f.id);
  assert.equal(new Set(ids).size, ids.length, 'feature ids are unique');
  for (const f of F.FEATURES) assert.ok(f.name && f.surfaces.length && /^\d{4}-\d\d-\d\d$/.test(f.added), f.id);
});
