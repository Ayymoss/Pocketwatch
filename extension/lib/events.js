/* Event type catalogue. Every type here must be documented in EVENTS.md (a test checks it).
 * Never change the meaning of an existing type: bump its version instead. Pure. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.WL = root.WL || {}; root.WL.events = api; }
})(globalThis, function () {
  const TYPES = {
    // library
    video_added: { group: 'library', v: 1 },
    video_removed: { group: 'library', v: 1 },
    video_restored: { group: 'library', v: 1 },
    status_changed: { group: 'library', v: 1 },
    gather_run: { group: 'library', v: 1 },
    gather_closed: { group: 'library', v: 1 },
    export_done: { group: 'library', v: 1 },
    import_done: { group: 'library', v: 1 },
    takeout_import: { group: 'library', v: 1 },
    youtube_sync: { group: 'library', v: 1 },
    backup_created: { group: 'library', v: 1 },
    backup_restored: { group: 'library', v: 1 },
    video_opened: { group: 'library', v: 1 },
    video_tagged: { group: 'library', v: 1 },
    series_edited: { group: 'library', v: 1 },
    availability_changed: { group: 'library', v: 1 },
    availability_check: { group: 'telemetry', v: 1 },
    video_noted: { group: 'library', v: 1 },
    bulk_action: { group: 'library', v: 1 },
    // picking
    evening_run: { group: 'picking', v: 1 },
    pick_suggested: { group: 'picking', v: 1 },
    pick_action: { group: 'picking', v: 1 },
    // watching
    watch_start: { group: 'watching', v: 1 },
    historical_watch: { group: 'watching', v: 1 },
    play: { group: 'watching', v: 1 },
    pause: { group: 'watching', v: 1 },
    seek: { group: 'watching', v: 1 },
    seek_auto_skip: { group: 'watching', v: 1 },
    rate_change: { group: 'watching', v: 1 },
    visibility_change: { group: 'watching', v: 1 },
    fullscreen_change: { group: 'watching', v: 1 },
    ad_shown: { group: 'watching', v: 1 },
    quality_change: { group: 'watching', v: 1 },
    player_toggle: { group: 'watching', v: 1 },
    watch_end: { group: 'watching', v: 1 },
    watch_summary: { group: 'watching', v: 1 },
    // interactions
    video_interaction: { group: 'interactions', v: 1 },
    // impressions
    feed_impressions: { group: 'impressions', v: 1 },
    // tabs
    tab_opened: { group: 'tabs', v: 1 },
    tab_closed: { group: 'tabs', v: 1 },
    tabs_snapshot: { group: 'tabs', v: 1 },
    // searches
    search_performed: { group: 'searches', v: 1 },
    // telemetry (extension usage and health)
    session_start: { group: 'telemetry', v: 1 },
    feature_exposed: { group: 'telemetry', v: 1 },
    feature_used: { group: 'telemetry', v: 1 },
    setting_changed: { group: 'telemetry', v: 1 },
    friction: { group: 'telemetry', v: 1 },
    error: { group: 'telemetry', v: 1 },
    selector_health: { group: 'telemetry', v: 1 },
    metadata_fetch: { group: 'telemetry', v: 1 },
    integration_fetch: { group: 'telemetry', v: 1 },
    progress_save_failed: { group: 'telemetry', v: 1 },
    timing: { group: 'telemetry', v: 1 },
    extensions_detected: { group: 'telemetry', v: 1 },
  };

  const SURFACES = ['home', 'search', 'watch', 'watch_sidebar', 'channel', 'playlist', 'subscriptions', 'history', 'shorts',
    'end_screen', 'extension_popup', 'extension_sidebar', 'library_page', 'other_site', 'other', 'background'];

  function info(type) { return TYPES[type] || null; }

  return { TYPES, SURFACES, info };
});
