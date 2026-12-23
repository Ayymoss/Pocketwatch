/* Where a watch came from: the one definition of these values. They are stored in the activity log
 * (historical_watch data.source), so never rename a value; add new ones. Compare against these
 * constants, never a string literal. Pure. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.WL = root.WL || {}; root.WL.sources = api; }
})(globalThis, function () {
  /** historical_watch data.source: whose record of the watch it is. */
  const HISTORY = Object.freeze({
    YOUTUBE_HISTORY: 'youtube_history', // read from youtube.com/feed/history (any device, this one included)
    TAKEOUT_HTML: 'takeout_html',       // imported from Google Takeout, watch-history.html
    TAKEOUT_JSON: 'takeout_json',       // imported from Google Takeout, watch-history.json
    TAKEOUT: 'takeout',                 // imported from Google Takeout (older imports, format not recorded)
  });
  /** lib/watched.js: why a thumbnail shows "watched". */
  const WATCHED = Object.freeze({
    HERE: 'here',                       // a watch session in this browser
    YOUTUBE_HISTORY: HISTORY.YOUTUBE_HISTORY,
    TAKEOUT: 'takeout',
    LIBRARY: 'library',                 // marked complete in the library at some point
  });
  /** HISTORY value → WATCHED value. */
  const WATCHED_FROM_HISTORY = Object.freeze({
    [HISTORY.YOUTUBE_HISTORY]: WATCHED.YOUTUBE_HISTORY,
    [HISTORY.TAKEOUT_HTML]: WATCHED.TAKEOUT,
    [HISTORY.TAKEOUT_JSON]: WATCHED.TAKEOUT,
    [HISTORY.TAKEOUT]: WATCHED.TAKEOUT,
  });
  /** Thumbnail tooltip wording for each WATCHED value (every value must have one; tested). */
  const WATCHED_LABEL = Object.freeze({
    [WATCHED.HERE]: ' in this browser',
    [WATCHED.YOUTUBE_HISTORY]: ' (YouTube history)',
    [WATCHED.TAKEOUT]: ' (Google Takeout)',
    [WATCHED.LIBRARY]: ' (marked complete before)',
  });
  /** Where the page script read a "how far" from (message ytItems): the history list, or a red bar on any thumbnail. */
  const READING = Object.freeze({ HISTORY_PAGE: 'history_page', THUMBNAIL: 'thumbnail' });
  return { READING, HISTORY, WATCHED, WATCHED_FROM_HISTORY, WATCHED_LABEL };
});
