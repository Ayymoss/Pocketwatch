const test = require('node:test');
const assert = require('node:assert/strict');

test('Return YouTube Dislike votes and availability from oEmbed status', () => {
  const P = require('../extension/lib/parse.js');
  const v = P.rydToVotes({ id: 'x', likes: 90, dislikes: 10, rating: 4.6 });
  assert.equal(v.likes, 90); assert.equal(v.ratio, 0.9);
  assert.equal(P.rydToVotes({ error: 'x' }), null);
  assert.deepEqual(P.availabilityFromOembed(200), { state: 'available', reason: null });
  assert.equal(P.availabilityFromOembed(401), null); // private or just not embeddable: the watch page decides
  assert.equal(P.availabilityFromOembed(429), undefined);
  assert.equal(P.availabilityFromOembed(404), null);
  assert.equal(P.availabilityFromOembed(503), undefined);
});
