const test = require('node:test');
const assert = require('node:assert/strict');
const U = require('../extension/lib/url.js');

const ID = 'dQw4w9WgXcQ';

test('parses every URL form to the same id', () => {
  const forms = [
    `https://www.youtube.com/watch?v=${ID}`,
    `http://youtube.com/watch?v=${ID}`,
    `https://m.youtube.com/watch?v=${ID}&feature=share`,
    `https://music.youtube.com/watch?v=${ID}`,
    `https://youtu.be/${ID}`,
    `https://youtu.be/${ID}?si=abc123`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://www.youtube.com/live/${ID}?feature=share`,
    `https://www.youtube.com/embed/${ID}`,
    `https://www.youtube-nocookie.com/embed/${ID}`,
    `https://www.youtube.com/watch?v=${ID}&list=PL123&index=4`,
    `https://www.youtube.com/watch?list=PL123&v=${ID}&index=4`,
    `www.youtube.com/watch?v=${ID}`,
    `youtu.be/${ID}`,
    `//www.youtube.com/watch?v=${ID}`,
  ];
  for (const f of forms) assert.equal(U.videoIdFrom(f), ID, f);
});

test('relative hrefs resolve against a base', () => {
  assert.equal(U.videoIdFrom(`/watch?v=${ID}&pp=xyz`, 'https://www.youtube.com'), ID);
  assert.equal(U.videoIdFrom(`/shorts/${ID}`, 'https://www.youtube.com'), ID);
});

test('rejects non-video and non-YouTube URLs', () => {
  for (const f of [
    'https://www.youtube.com/', 'https://www.youtube.com/@channel', 'https://www.youtube.com/playlist?list=PL1',
    'https://www.youtube.com/watch?v=short', `https://example.com/watch?v=${ID}`, `https://notyoutube.com/watch?v=${ID}`,
    'javascript:alert(1)', '', null, 'not a url',
  ]) assert.equal(U.parseVideoUrl(f), null, String(f));
});

test('start time forms become startSec', () => {
  const at = (t) => U.parseVideoUrl(`https://www.youtube.com/watch?v=${ID}&t=${t}`).startSec;
  assert.equal(at('90'), 90);
  assert.equal(at('90s'), 90);
  assert.equal(at('1h2m3s'), 3723);
  assert.equal(at('2m'), 120);
  assert.equal(at('1m5s'), 65);
  assert.equal(U.parseVideoUrl(`https://youtu.be/${ID}?t=4530`).startSec, 4530);
  assert.equal(U.parseVideoUrl(`https://www.youtube.com/embed/${ID}?start=30`).startSec, 30);
  assert.equal(U.parseVideoUrl(`https://www.youtube.com/watch?v=${ID}#t=1m`).startSec, 60);
  assert.equal(U.parseVideoUrl(`https://www.youtube.com/watch?v=${ID}`).startSec, 0);
  assert.equal(U.parseVideoUrl(`https://www.youtube.com/watch?v=${ID}&t=garbage`).startSec, 0);
});

test('canonical and resume URLs', () => {
  assert.equal(U.canonicalUrl(ID), `https://www.youtube.com/watch?v=${ID}`);
  assert.equal(U.watchUrlAt(ID, 125.7), `https://www.youtube.com/watch?v=${ID}&t=125s`);
  assert.equal(U.watchUrlAt(ID, 0), `https://www.youtube.com/watch?v=${ID}`);
  assert.equal(U.watchUrlAt(ID, -5), `https://www.youtube.com/watch?v=${ID}`);
});

test('extracts and dedupes URLs from pasted text', () => {
  const text = `look https://youtu.be/${ID}?t=10 and (https://www.youtube.com/watch?v=${ID}) and
  https://www.youtube.com/watch?v=aaaaaaaaaaa, plus https://example.com/x`;
  const out = U.extractVideoUrls(text);
  assert.deepEqual(out.map((x) => x.id), [ID, 'aaaaaaaaaaa']);
  assert.equal(out[0].startSec, 10);
});

test('isMusicUrl spots YouTube Music only', () => {
  assert.equal(U.isMusicUrl('https://music.youtube.com/watch?v=aaaaaaaaaaa'), true);
  assert.equal(U.isMusicUrl('https://www.youtube.com/watch?v=aaaaaaaaaaa'), false);
  assert.equal(U.isMusicUrl('not a url'), false);
});
