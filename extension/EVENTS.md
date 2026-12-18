# Pocketwatch: event log reference

The behaviour log and the extension's own telemetry live in one append-only IndexedDB store
(`watchlib` database, `events` object store). Nothing leaves the machine except through an explicit export.

## Event envelope

| field | meaning |
|---|---|
| `id` | auto-increment key |
| `ts` | epoch milliseconds when the event happened (set where it happened, e.g. in the YouTube tab) |
| `type` | event type (below) |
| `schemaVersion` | version of that type's `data` shape. A type's meaning never changes; a new shape bumps this. |
| `group` | settings group that controls it: `library`, `picking`, `watching`, `interactions`, `tabs`, `searches`, `impressions`, `telemetry` |
| `sessionId` | browsing session; a new one starts after 30 min with no events |
| `tabId` | Firefox tab id, or null |
| `surface` | `home`, `search`, `watch`, `watch_sidebar`, `channel`, `playlist`, `subscriptions`, `history` (youtube.com/feed/history), `shorts`, `end_screen`, `extension_popup`, `extension_sidebar`, `library_page`, `other_site`, `other` (another YouTube page), `background` |
| `videoId` | YouTube video id, when the event concerns one |
| `data` | type-specific fields (below) |

Rules: add new types here and in `lib/events.js` (a unit test checks both lists match). Never reuse a type
for a different meaning. Unknown types are dropped.

## library (v1)

| type | v | data |
|---|---|---|
| `video_added` | 1 | `source` (thumb_button, watch_button, watch_add_close, shortcut_add_close, context_menu, gather_tabs, auto_track, takeout_playlist, history, paste, bookmarks, series = "Add the rest of this series"), `created` (false if it was already saved), `positionSec`, `status`, `context` {surface, fromVideoId, referrer} |
| `video_removed` | 1 | `source` (thumb_menu, watch_menu, library_page, extension_sidebar, undo_add), `status` before removal |
| `video_restored` | 1 | `source` (undo_remove, undo_reset, …) |
| `status_changed` | 1 | `from`, `to`, `reason` (ended, threshold, only_outro_left, all_chapters, progress, manual_complete, manual_reset, manual_uncomplete, manual_restore, manual_archive, takeout_watched_elsewhere, youtube_history (watched on another device, from YouTube's history or a thumbnail's progress bar), youtube_sync_undo, auto_archive), `source`; `idleDays` for auto_archive; `pct` (YouTube's watched %) for youtube_history |
| `gather_run` | 1 | `found`, `targeted`, `saved` (new), `already`, `inProgress`, `failed`, `probed` (position read from a loaded tab), `includeActive`, `ms` |
| `gather_closed` | 1 | `count` closed, `requested` |
| `export_done` | 1 | `kind` (json, csv, log_jsonl, log_jsonl_gz, log_csv), `count` |
| `import_done` | 1 | `kind` (json, paste, bookmarks), `added`, `merged` (already in the library), `skipped` |
| `youtube_sync` | 1 | one read of youtube.com/feed/history: `trigger` (startup, alarm, ui, youtube, manual), `state` (ok, off, skipped, signed_out, consent (YouTube's cookie prompt), other_account, empty, parse_failed, network, http_NNN, error), `items` (videos on the page), `updated`, `completed`, `progressed`, `history` (watches added to history), `gap` (the page didn't reach the previous sync), `hasMore`, `ms` |
| `takeout_import` | 1 | `files` {watch_html, watch_json, playlist, search, subscriptions, playlist_index, unknown}, `watches` (YouTube), `musicSkipped` (YouTube Music plays, never imported), `newWatches`, `backfilled`, `planned`, `completed`, `playlistAdded`, `playlistExisting`, `ms` |
| `backup_created` | 1 | `target` (downloads, else IndexedDB), `reason` (downloads_weekly, downloads_manual, before_gather, before_import, before_takeout, before_bulk_delete, schema_migration, before_restore, manual), `count` |
| `backup_restored` | 1 | `backupId`, `reason`, `count` |
| `availability_changed` | 1 | the weekly check found a change: `from`, `to` (available, unavailable), `reason` (deleted, private, region_blocked, account_terminated, unknown) |
| `series_edited` | 1 | I corrected series grouping: `op` (confirm, reject, remove, order, make, add = dragged into a series or added as a missing part, `via`: drag, missing), `n` (videos involved), `manual` (a series I made). No titles. |
| `video_tagged` | 1 | `added` [tags], `removed` [tags], `count` (tags now), `via` (details, bulk) |
| `video_noted` | 1 | `length` of the note (the text itself stays in the library record, not the log), `had` (a note existed before) |
| `bulk_action` | 1 | `action` (complete, archive, restore, delete, tag, untag), `selected`, `changed`, `tags` (number of tags applied), `ms`. Bulk delete takes a backup first (`before_bulk_delete`) |
| `video_opened` | 1 | opened from the extension: `reused` (player tab reused), `startSec`, `source`, `status` |

## picking (v1)

| type | v | data |
|---|---|---|
| `evening_run` | 1 | a "Fill my evening" run: `phase` (built, edited, started, advanced, finished, stopped), `runId`, `n` items, `index` (how far I got), `budgetSec`, `totalSec`, `mood` (any, long, light), `edits` (swaps + removals before starting), `op` (edited: swap, remove), `via` (advanced: countdown, now, autoplay = YouTube's autoplay got there first), `reason` (stopped: user, tab_closed, navigated_away, navigated_other_video, replaced, countdown_cancel), `watchedMin`, `reasons` (built: continue / series / pick per item), `filter` (built: filter description) |
| `pick_suggested` | 1 | the extension suggested videos: `mode` (time_fit, random), `budgetMin` (15, 30, 60, 120 = "2 hr+"), `ids` (in order shown), `reasons` per id (continue, fits, chapter, random), `filter` (description of the library filter in effect, no search text), `reroll` (random only), `speed` used for estimates |
| `pick_action` | 1 | what I did with a suggestion: `action` (played, rerolled, dismissed), `mode`, `budgetMin`, `rank` (0-based position), `reason`, `rerolls` so far. A `pick_suggested` with no following `pick_action` was ignored |

## watching (v1)

One watch session = one video in one tab, from navigation to it until navigation away / tab close.

| type | v | data |
|---|---|---|
| `watch_start` | 1 | `source` (library, home, search, watch_sidebar, channel, playlist, subscriptions, end_screen, external, direct, autoplay, youtube_other), `sourceSurface`, `button` (left, middle, new_tab), `referrer` (host, external only), `fromVideoId`, `inLibrary`, `status`, `savedPositionSec`, `durationSec`, `urlStartSec` |
| `historical_watch` | 1 | imported from Google Takeout watch history; `ts` is when YouTube recorded the watch, `surface` takeout, no session. `imported` true, `source` (takeout_html, takeout_json, youtube_history = read from youtube.com/feed/history since 0.2.6: `surface` youtube_history, `imported` false, `ts` midday of the history day (or the sync time for today), `pct` YouTube's watched %), `product` (youtube; older versions could also import music, removed in 0.2.2), `title`, `channel`, `channelId`. Kept by log pruning |
| `play` | 1 | `positionSec` |
| `pause` | 1 | `positionSec` |
| `seek` | 1 | user seek: `from`, `to`, `delta` (seconds). Seeks under 1.5 s are ignored. |
| `seek_auto_skip` | 1 | SponsorBlock's automatic skip (starts within 1 s of a segment start and lands at its end): `from`, `to`, `category`. Never counted as watched or as a jump. |
| `rate_change` | 1 | `rate` |
| `visibility_change` | 1 | `visible`, `playing` (playing while hidden = background listening) |
| `fullscreen_change` | 1 | `fullscreen` |
| `ad_shown` | 1 | `positionSec` where the ad interrupted |
| `quality_change` | 1 | `from`, `to` (YouTube quality labels, e.g. hd1080), `likelyAutomatic` (no click in the player's settings menu in the 15 s before: YouTube Auto HD + FPS after load, or adaptive quality), `msSinceLoad` |
| `player_toggle` | 1 | `control` (captions, theatre), `on` |
| `watch_end` | 1 | `reason` (navigated, closed, add_close), `nextVideoId`, `positionSec`, `durationMs` (wall time of the session) |
| `watch_summary` | 1 | `reason`, `inLibrary`, `source`, `playedSec` (wall time playing), `visibleSec`, `backgroundSec`, `adSec`, `furthestSec`, `startPos`, `seeks`, `seekForwardSec`, `seekBackSec`, `autoSkips`, `autoSkippedSec`, `segments` (distinct watched ranges), `ranges` [[start,end]…], `title`, `channel`, `channelId`, `durationSec` (from page data), `rate` (playback speed at the end; these five added in 0.2, absent before) |

## interactions (v1)

| type | v | data |
|---|---|---|
| `video_interaction` | 1 | a click on YouTube's own controls: `action` (like, unlike, dislike, undislike, subscribe, unsubscribe_click (opens YouTube's confirm dialog), share, save_to_playlist, not_interested, dont_recommend_channel), `surface`, `fromMenu` (a ⋮ menu item; menu labels are matched in English only). `videoId` is the watch page's video, or the card whose menu was opened |

## impressions (v1)

| type | v | data |
|---|---|---|
| `feed_impressions` | 1 | thumbnails that were at least 50% visible for 1 s, deduplicated per page view, batched (up to 40 per event, or every 10 s / on navigation): `n`, `items` [{`v` video id, `p` order of appearance on the page, `s` surface (home, search, watch_sidebar, end_screen, channel, playlist, subscriptions), `t` title as shown (may be DeArrow's), `c` channel, `d` length in seconds}] |

## tabs (v1)

| type | v | data |
|---|---|---|
| `tab_opened` | 1 | a YouTube video opened in a new tab from a YouTube page: `button` (middle, new_tab), `inLibrary` |
| `tab_closed` | 1 | a YouTube video tab closed: `ageMs` (since it was opened or first seen; null for tabs open before Pocketwatch started), `inLibrary`, `status` |
| `tabs_snapshot` | 1 | every 15 min: `videoTabs`, `youtubeTabs`, `windows` |

## searches (v1)

| type | v | data |
|---|---|---|
| `search_performed` | 1 | `length` of the query; `query` text only when "Search query text" logging is on (off by default) |

## telemetry: extension usage and health (v1)

| type | v | data |
|---|---|---|
| `session_start` | 1 | `extVersion`, `browser`, `browserVersion`, `os` |
| `feature_exposed` | 1 | `featureId` (see `lib/features.js`), optional `count` and `summary: true` for per-page-view hover totals |
| `feature_used` | 1 | `featureId`, plus feature-specific details (`via`, `action`, …) |
| `setting_changed` | 1 | `key`, `from`, `to`, `isDefault` |
| `friction` | 1 | `kind` (undo, popup_no_action, resume_declined, resume_ignored, search_no_results, gather_kept_open, archive_undone, reroll_streak, autoplay_raced), `featureId`, `afterMs`/`openMs` |
| `error` | 1 | `where`, `message`, `stack` (no page content) |
| `selector_health` | 1 | per page view: `surface`, `thumbs` (buttons placed), `bySelector` (matches per `thumbAnchors` selector, last entry = generic fallback matches), `scans`, `scanMs`, `expectThumbs`; on watch pages `actionBar`, `video`, `player` = index of the matching selector, -1 = none |
| `metadata_fetch` | 1 | `ok`, `source` (watch_page, oembed, watch_page+oembed), `status`, `ms` |
| `availability_check` | 1 | one run of the weekly availability check (only when something was due): `due`, `checked`, `unavailable`, `changed`, `ms` |
| `integration_fetch` | 1 | `service` (sponsorblock, dearrow, ryd), `ok`, `status`, `ms`, `error` |
| `progress_save_failed` | 1 | `message` |
| `timing` | 1 | `name` (popup_open, library_render, insights_render, content_scan), `ms`, `n` (items), `total` |
| `extensions_detected` | 1 | `sponsorblock`, `dearrow`, `ryd` (DOM footprints seen) |

IndexedDB write failures can't be logged into the store that failed: they are counted in
`storage.local` → `health` (`idbWriteFailures`, `lastIdbError`) and shown in Settings.

## Reserved for later versions

`picking` (suggestions, time-fit buttons, surprise me, reroll), `interactions` (like, subscribe, save to playlist,
not interested) and `impressions` (feed thumbnails that became visible) have settings already; their event types
will be added here when they are built.
