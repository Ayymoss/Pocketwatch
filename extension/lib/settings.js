/* Settings schema: every option, its default and where it shows in the settings UI. Pure. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.WL = root.WL || {}; root.WL.settings = api; }
})(globalThis, function () {
  const SB_CATEGORIES = ['sponsor', 'selfpromo', 'interaction', 'intro', 'outro', 'preview', 'filler', 'music_offtopic'];

  /** type: bool | number | select | multi. `section` groups the settings page. */
  const SCHEMA = [
    // Playback & library
    { key: 'reusePlayerTab', section: 'Playback', type: 'bool', default: true,
      label: 'Open videos in one reusable player tab', help: 'Off: always open a new tab.' },
    { key: 'resumeRewindSec', section: 'Playback', type: 'number', default: 5, min: 0, max: 60,
      label: 'Rewind on resume (seconds)' },
    { key: 'resumePrompt', section: 'Playback', type: 'bool', default: true,
      label: 'Offer "Resume from…?" when I open a library video directly on YouTube' },
    { key: 'trackAll', section: 'Playback', type: 'bool', default: false,
      label: 'Track every video I watch and add it automatically when I leave partway through' },
    { key: 'completePct', section: 'Playback', type: 'number', default: 90, min: 50, max: 100,
      label: 'Mark complete at (% watched)' },
    { key: 'completeTailSec', section: 'Playback', type: 'number', default: 120, min: 0, max: 900,
      label: '…or within this many seconds of the end (long videos)' },
    { key: 'startedMinSec', section: 'Playback', type: 'number', default: 60, min: 0, max: 600,
      label: 'Counts as started after (seconds, or 2% if larger)' },
    { key: 'saveIntervalSec', section: 'Playback', type: 'number', default: 15, min: 5, max: 120,
      label: 'Save position every (seconds)' },

    // Archiving
    { key: 'speedEstimates', section: 'Picking', type: 'bool', default: true,
      label: 'Use my usual playback speed in time estimates', help: 'Time-fit picks and estimates use the speed you usually watch at (median of your recent watch sessions), e.g. "40 min at 1.5×". Off = real time.' },
    { key: 'archiveQueuedDays', section: 'Archiving', type: 'number', default: 180, min: 0, max: 3650,
      label: 'Archive queued videos untouched for this many days (0 = never)' },
    { key: 'archiveInProgressDays', section: 'Archiving', type: 'number', default: 365, min: 0, max: 3650,
      label: 'Archive in-progress videos untouched for this many days (0 = never)',
      help: 'Archived videos keep their progress, stay searchable and can be restored with one click. The archive is never deleted automatically.' },

    // YouTube page
    { key: 'badgeThreshold', section: 'Tabs', type: 'number', default: 5, min: 0, max: 200,
      label: 'Show the tab count on the toolbar icon above this many YouTube video tabs', help: 'A quiet nudge: the number appears on the Pocketwatch icon; clicking it offers Gather tabs. No popups or notifications. 0 = off.' },
    { key: 'thumbButton', section: 'YouTube page', type: 'bool', default: true,
      label: 'Show the add-to-library icon on thumbnails' },
    { key: 'thumbCorner', section: 'YouTube page', type: 'select', default: 'top-left',
      options: ['top-left', 'top-right', 'bottom-left'], label: 'Thumbnail icon corner' },
    { key: 'hideWatched', section: 'YouTube page', type: 'bool', default: false,
      label: 'Hide watched videos on channel pages', help: 'The same switch as "Hide watched" next to Latest / Popular / Oldest on a channel\'s Videos tab. Partly watched videos stay.' },
    { key: 'watchButton', section: 'YouTube page', type: 'bool', default: true,
      label: 'Show the library button next to Like/Share' },
    { key: 'homeShelf', section: 'YouTube page', type: 'bool', default: false,
      label: 'Show a "From your library" row on the YouTube home page',
      help: 'Continue watching first, then a couple of random queued picks. Off by default.' },
    { key: 'gatherIncludeActive', section: 'YouTube page', type: 'bool', default: false,
      label: 'Gather tabs includes the tab I am on' },

    // Integrations
    { key: 'intSponsorBlock', section: 'Integrations', type: 'bool', default: true,
      label: 'SponsorBlock segments',
      help: 'Sends the first 4 characters of the SHA-256 hash of each video ID to sponsor.ajay.app (not the ID itself). Used for time-without-sponsors and to tell SponsorBlock\'s skips apart from mine.' },
    { key: 'sbCategories', section: 'Integrations', type: 'multi', default: ['sponsor', 'selfpromo', 'interaction', 'intro', 'outro', 'preview'],
      options: SB_CATEGORIES, label: 'Categories I skip (for effective duration)' },
    { key: 'intDeArrow', section: 'Integrations', type: 'bool', default: true,
      label: 'DeArrow titles',
      help: 'Sends the same 4-character hash prefix to sponsor.ajay.app/api/branding. The original title is always kept too.' },
    { key: 'intRYD', section: 'Integrations', type: 'bool', default: true,
      label: 'Return YouTube Dislike votes',
      help: 'Sends the plain video ID (this API does not support hash prefixes) to returnyoutubedislikeapi.com, about once a month per library video. Shown in details, as a sort, and as a small weight in random picks.' },
    { key: 'ytHistorySync', section: 'Integrations', type: 'bool', default: true,
      label: 'Sync with my YouTube watch history (other devices)',
      help: 'Reads youtube.com/feed/history with your signed-in YouTube session (on startup, every 30 minutes, and when you open the library or YouTube), plus the red progress bars YouTube shows on thumbnails. Library videos you watched on your phone or TV move forward; 90% or more marks them complete (with Undo); other videos you watched go into Completed → history. Nothing is sent anywhere except youtube.com.' },
    { key: 'availabilityCheck', section: 'Integrations', type: 'bool', default: true,
      label: 'Weekly availability check',
      help: 'Once a week, asks youtube.com (oEmbed, then the watch page if needed) whether each library video still exists. Gone videos stay in the library, greyed out, with links to look for them.' },
    { key: 'showDeArrowTitle', section: 'Integrations', type: 'bool', default: true,
      label: 'Show DeArrow titles (original on hover)' },

    // Logging
    { key: 'logPaused', section: 'Logging', type: 'bool', default: false, label: 'Pause all logging' },
    { key: 'logLibrary', section: 'Logging', type: 'bool', default: true, label: 'Library actions' },
    { key: 'logPicking', section: 'Logging', type: 'bool', default: true, label: 'Picking and suggestions' },
    { key: 'logWatching', section: 'Logging', type: 'bool', default: true, label: 'Watch sessions' },
    { key: 'logInteractions', section: 'Logging', type: 'bool', default: true, label: 'Likes, subscribes and other actions' },
    { key: 'logTabs', section: 'Logging', type: 'bool', default: true, label: 'YouTube tabs opened/closed and counts' },
    { key: 'logSearches', section: 'Logging', type: 'bool', default: false,
      label: 'Search query text', help: 'Off: only records that a search happened.' },
    { key: 'logImpressions', section: 'Logging', type: 'bool', default: true, label: 'Feed impressions (what YouTube showed me)', help: 'Video ids, shown titles, channels, lengths and positions of thumbnails that were at least half visible for a second. High volume: stored compactly, with its own size readout below.' },
    { key: 'logTelemetry', section: 'Logging', type: 'bool', default: true, label: 'Extension usage and health' },
    { key: 'logKeepMonths', section: 'Logging', type: 'number', default: 0, min: 0, max: 120,
      label: 'Keep last N months of logs (0 = keep everything)' },
    { key: 'backupToDownloads', section: 'Data', type: 'bool', default: false,
      label: 'Weekly backup to the Downloads folder', help: 'Saves a full library JSON to Downloads/Pocketwatch once a week. Asks for the "downloads" permission when you turn it on.' },
  ];

  const DEFAULTS = Object.fromEntries(SCHEMA.map((s) => [s.key, s.default]));

  function withDefaults(stored) {
    const out = Object.assign({}, DEFAULTS);
    if (stored && typeof stored === 'object') {
      for (const k of Object.keys(stored)) if (k in DEFAULTS) out[k] = stored[k];
    }
    return out;
  }

  function coerce(key, value) {
    const s = SCHEMA.find((x) => x.key === key);
    if (!s) throw new Error('Unknown setting ' + key);
    if (s.type === 'bool') return !!value;
    if (s.type === 'number') {
      let n = Number(value);
      if (!isFinite(n)) n = s.default;
      if (s.min != null) n = Math.max(s.min, n);
      if (s.max != null) n = Math.min(s.max, n);
      return n;
    }
    if (s.type === 'select') return s.options.includes(value) ? value : s.default;
    if (s.type === 'multi') return Array.isArray(value) ? value.filter((v) => s.options.includes(v)) : s.default;
    return value;
  }

  /** Event group (EVENTS.md) -> setting key that enables it. */
  const GROUP_SETTING = {
    library: 'logLibrary', picking: 'logPicking', watching: 'logWatching',
    interactions: 'logInteractions', tabs: 'logTabs', searches: null,
    impressions: 'logImpressions', telemetry: 'logTelemetry',
  };

  return { SCHEMA, DEFAULTS, SB_CATEGORIES, GROUP_SETTING, withDefaults, coerce };
});
