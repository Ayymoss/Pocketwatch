/* EVERY YouTube selector lives here. When YouTube changes its markup, fix this file.
 * Each key is a list tried in order (first match wins); the last entries are generic fallbacks.
 * Match counts per surface are reported as `selector_health` events. */
(function (root) {
  const SEL = {
    // thumbnail links on feeds, search, sidebar, channel, playlist pages and the end screen
    thumbAnchors: [
      'a#thumbnail[href]',
      'a.ytLockupViewModelContentImage[href]',          // 2026 camelCase lockups (sidebar, home, search)
      'a.yt-lockup-view-model__content-image[href]',
      'a.yt-lockup-view-model-wiz__content-image[href]',
      'a.ytp-videowall-still[href]',
      'a.reel-item-endpoint[href]',
      'a.shortsLockupViewModelHostEndpoint[href]',
    ],
    // generic fallback: any watch link wrapping an image (must be >= 120x60 px; specific ones >= 60x45)
    thumbAnchorsGeneric: [
      'a[href*="/watch?v="]:has(img)',
    ],
    // thumbnail-like links that are NOT separate videos to save (chapter "key moments" tiles, our own UI)
    thumbExclude: [
      'ytd-macro-markers-list-item-renderer', 'ytd-horizontal-card-list-renderer', '.wl-menu', '.wl-toast',
      '#movie_player .ytp-chrome-bottom',
    ],
    // card that owns a thumbnail (for metadata lookup and surface detection)
    card: [
      'ytd-rich-item-renderer', 'ytd-video-renderer', 'ytd-compact-video-renderer', 'ytd-grid-video-renderer',
      'ytd-playlist-video-renderer', 'ytd-playlist-panel-video-renderer', 'yt-lockup-view-model',
      'ytd-reel-item-renderer', 'ytm-shorts-lockup-view-model', '.ytp-videowall-still', 'ytd-rich-grid-media',
      '.ytLockupViewModelHost',
    ],
    duration: [
      '.ytBadgeShapeText',
      'ytd-thumbnail-overlay-time-status-renderer #text',
      'ytd-thumbnail-overlay-time-status-renderer .badge-shape-wiz__text',
      'yt-thumbnail-badge-view-model .yt-badge-shape__text',
      'yt-thumbnail-overlay-badge-view-model .yt-badge-shape__text',
      '.badge-shape-wiz__text',
      '.ytp-videowall-still-info-duration',
    ],
    // red "watched" bar on a thumbnail: YouTube's resume point from any device (width is the %)
    resumeBar: [
      'ytd-thumbnail-overlay-resume-playback-renderer #progress',
      '.ytThumbnailOverlayProgressBarHostWatchedProgressBarSegment',
      '.yt-thumbnail-overlay-progress-bar-view-model-wiz__watched-progress-bar-segment',
      '[class*="WatchedProgressBarSegment"]', '[class*="watched-progress-bar-segment"]',
    ],
    // youtube.com/feed/history: one section per day, titled "Today", "Yesterday", "Monday", "Dec 3"…
    historyPage: ['ytd-browse[page-subtype="history"]'],
    historySection: ['ytd-item-section-renderer'],
    historySectionTitle: ['ytd-item-section-header-renderer #title'],
    historyChip: ['yt-chip-cloud-chip-renderer', 'chip-view-model', 'yt-chip-cloud-chip-view-model'],
    chipSelected: ['[aria-selected="true"]', '[aria-pressed="true"]', '.ytChipShapeActive', '.selected'], // on or inside a chip
    moreItems: ['ytd-continuation-item-renderer'],
    cardTitle: [
      '#video-title', '.ytLockupMetadataViewModelTitle', '.yt-lockup-metadata-view-model__title', '.yt-lockup-metadata-view-model-wiz__title',
      '.ytp-videowall-still-info-title', 'h3 a', 'h3',
    ],
    cardChannel: [
      'ytd-channel-name #text a', 'ytd-channel-name yt-formatted-string#text', 'ytd-channel-name a',
      '.ytContentMetadataViewModelMetadataText a', '.ytContentMetadataViewModelMetadataRow:first-child .ytContentMetadataViewModelMetadataText',
      '.yt-content-metadata-view-model__metadata-text a', '.yt-content-metadata-view-model-wiz__metadata-text a',
      '.yt-content-metadata-view-model__metadata-text', '.ytp-videowall-still-info-author',
      'a[href^="/@"]',
    ],
    // a channel's Videos / Live tab: the grid, its cards, and the Latest / Popular / Oldest buttons
    channelGrid: ['ytd-browse[page-subtype="channels"]:not([hidden]) ytd-rich-grid-renderer'],
    channelCard: ['ytd-rich-item-renderer'],
    channelSortBar: ['#header chip-bar-view-model [role="tablist"]', '#header chip-bar-view-model', '#header yt-chip-cloud-renderer #chips'],
    // watch page
    actionBar: [
      'ytd-watch-metadata #top-level-buttons-computed',
      '#top-level-buttons-computed',
      'ytd-watch-metadata #actions-inner #menu',
      'ytd-watch-metadata #actions',
    ],
    player: ['#movie_player', '.html5-video-player'],
    video: ['#movie_player video.html5-main-video', 'video.html5-main-video', '#movie_player video', 'video'],
    miniplayer: ['ytd-miniplayer[active]', 'ytd-app[miniplayer-is-active]', '#movie_player.ytp-player-minimized'],
    adShowing: ['#movie_player.ad-showing', '.html5-video-player.ad-showing'],
    sidebar: ['#secondary', 'ytd-watch-next-secondary-results-renderer', '#related'],
    autonavCancel: ['.ytp-autonav-endscreen-upnext-cancel-button', 'button.ytp-autonav-endscreen-upnext-cancel-button'],
    endScreen: ['.ytp-endscreen-content', '.html5-endscreen', '.ytp-ce-element'],
    // player toggles and YouTube's own buttons (behaviour log: interactions)
    captionsButton: ['.ytp-subtitles-button'],
    settingsButton: ['.ytp-settings-button'],
    watchFlexy: ['ytd-watch-flexy'],
    likeButton: ['like-button-view-model button', 'segmented-like-dislike-button-view-model like-button-view-model button', '#segmented-like-button button'],
    dislikeButton: ['dislike-button-view-model button', '#segmented-dislike-button button'],
    subscribeButton: ['ytd-watch-metadata #subscribe-button button', 'yt-subscribe-button-view-model button', '#subscribe-button button'],
    shareButton: ['ytd-watch-metadata button[aria-label="Share"]', 'ytd-watch-metadata yt-button-view-model button[aria-label*="Share"]'],
    saveButton: ['ytd-watch-metadata button[aria-label="Save to playlist"]', 'ytd-watch-metadata button[aria-label^="Save"]'],
    menuItem: ['ytd-menu-service-item-renderer', 'yt-list-item-view-model', 'tp-yt-paper-item'],
    // other extensions' DOM footprints (best effort; recorded to explain odd data)
    extSponsorBlock: ['#previewbar', '.sponsorSkipButton', '#sponsorBlockDurationAfterSkips', '.sponsorThumbnailLabel', '#sponsorblock-document-script'],
    extDeArrow: ['.cbButton', '.cbCustomTitle', '.cbShowOriginal', '[class*="cbTitle"]', '#cbChangeTitle'],
    // home page: where the "From your library" shelf goes (above the feed)
    homeFeed: ['ytd-browse[page-subtype="home"] ytd-rich-grid-renderer', 'ytd-browse[page-subtype="home"] #contents', 'ytd-two-column-browse-results-renderer #primary'],
    extRYD: ['#return-youtube-dislike-bar-container', '.ryd-tooltip', '#ryd-bar-container'],
  };

  function first(root, key) {
    for (const s of SEL[key]) {
      try { const el = root.querySelector(s); if (el) return el; } catch (e) { /* unsupported selector */ }
    }
    return null;
  }
  function all(root, key) {
    const out = new Set();
    for (const s of SEL[key]) {
      try { root.querySelectorAll(s).forEach((el) => out.add(el)); } catch (e) { /* unsupported selector */ }
    }
    return [...out];
  }
  function closest(el, key) {
    for (const s of SEL[key]) { try { const c = el.closest(s); if (c) return c; } catch (e) { /* ignore */ } }
    return null;
  }
  /** Which selector index matched (for health stats). */
  function whichIndex(root, key) {
    const list = SEL[key];
    for (let i = 0; i < list.length; i++) { try { if (root.querySelector(list[i])) return i; } catch (e) { /* ignore */ } }
    return -1;
  }

  root.WLSel = { SEL, first, all, closest, whichIndex };
})(globalThis);
