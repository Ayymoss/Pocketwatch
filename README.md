# Pocketwatch

A Firefox extension that turns the pile of open YouTube tabs into a **Watch Library** you can pick from,
and remembers how far you got in every video. It only adds options on top of YouTube: middle-click still
opens a tab and left-click still plays. Everything stays on your machine.

This is **version 0.2**. It covers the whole original design, except the
items listed under "Not built" below.

**Saving and watching**
- the add-to-library icon on every thumbnail, a watch-page button (**Add**, **Add & close tab**, Alt+Shift+W),
  right-click **Add to Watch Library** from any site, and **Gather YouTube tabs** (asks before closing anything)
- a green tick on thumbnails of videos you've watched before but never saved (anything listed in Completed →
  Watch history: watched here, in your YouTube history, or a Google Takeout import); hover for when, click to add.
  Partly watched ones get a progress ring instead (finished = the completion percentage in Settings)
- **Hide watched** on a channel's Videos and Live tabs, next to Latest / Popular / Oldest: hides everything with a
  green tick. It stays on for every channel until you switch it off
- progress tracking and resume, the "Resume from…?" prompt and automatic completion (with Undo).
  SponsorBlock's automatic skips are not counted as your seeks.
- **chapters**: per-chapter progress, a clickable chapter strip in details, and "chapters ■■□□" in thumbnail
  tooltips. A video also completes once every chapter is watched; chapters that are almost all sponsor
  segments are ignored.

**The library** (page and sidebar): Continue watching, Library, Completed and Archive
- **Other devices** (since 0.2.6): Pocketwatch reads your YouTube watch history (youtube.com/feed/history, your
  signed-in session) on startup, every 30 minutes and when you open the library or YouTube, plus the red progress
  bars YouTube puts on thumbnails. Progress only moves forward; 90%+ watched elsewhere completes the video, and a
  notice in the library offers Undo. If you were away long enough that one page of history doesn't reach back,
  the library says so: open your YouTube history and scroll, and Pocketwatch reads it as you go. Takeout is only
  for older history.
- **Completed is one timeline**: what you finished here, plus your YouTube watch history (synced, or from
  Takeout) and this browser. Chips switch between Everything, Finished in library and Watch history; videos
  you only partly watched are listed under Watch history, with how far you got. YouTube Music
  plays are never imported, and music.youtube.com tabs are not gathered.
- **Automatic archiving**: queued videos untouched for 180 days and in-progress ones untouched for 365 days
  move to Archive (both in Settings → Archiving). A "fading to archive in N days" hint shows two weeks
  before.
- search, sort (including "Best liked" from Return YouTube Dislike), filters for channel, length, tag and date
  added, and group-by-channel
- **tags and notes** in details; **bulk select** (`x`, or Select) to complete, archive, restore, tag or delete
  (a backup is taken first)
- **series stacks**: "Part 2", "Ep 4", "#5", "2/6", "Chapter III" or "Day 3" in the original or DeArrow
  title, or description links between videos ("Previous video: …", "Part 1: …"), within one channel. Clear
  matches group automatically; near matches are offered as "Looks like a series". Drag videos to reorder a
  series or drag one onto a series header to add it (Earlier and Later in details do the same from the
  keyboard). You can also confirm, reject, take a video out, or make a series from a selection. Your
  corrections are remembered.
- **Add the rest of this series**: parts linked from a series' descriptions but not saved yet are listed
  with their titles. Tick the ones you want, and they join the library and the series.

**Picking**
- **I have… 15 min · 30 min · 1 hr · 2 hr+** and **Surprise me** (with reroll), in the popup and the library.
  Suggestions use the time left without sponsor segments, at your usual playback speed. Only the next part of
  a series is suggested.
- **Fill my evening**: pick a budget ("2 hr", or "until 23:00") and a mood. You get a run: continue-watching
  first, then the next parts of series you've started, then picks that mix lengths. Swap or remove items, then
  Start. It plays in the one player tab, with a 10 s countdown on the watch page between videos (Play now /
  Stop the run). The run ends if you close that tab or navigate it elsewhere. Its progress shows in the
  popup and sidebar.
- optional **"From your library" row on the YouTube home page** (off by default)

**Tabs**: a toolbar badge appears once more than 5 video tabs are open (adjustable, 0 turns it off). The
popup then leads with Gather.

**Data**
- JSON and CSV export; JSON, Google Takeout, a pasted list of links, and bookmark-folder import
- backups before risky operations, plus optional weekly backups to `Downloads/Pocketwatch/`
- the weekly **availability check**: gone videos are greyed out, with Wayback, Filmot and search links

**Insights and the behaviour log**
- an **Insights** page: watch time and plays per week, where saved videos come from, how long they take to
  finish, open video tabs over time, and top channels
- a **Feature usage** page: never-seen, never-used, abandoned and high-friction features, plus selector
  health. "Copy improvement report" gives a Markdown summary with no titles or personal content.
- the behaviour log (see `extension/EVENTS.md`), including feed impressions, player toggles (captions,
  theatre, quality) and like, subscribe, share, save and not-interested clicks. Export it as JSONL, gzip or CSV.

**Not built**
- series detection from YouTube playlists (a video only reveals its playlist when opened from it)
- DeArrow thumbnails (titles only; they would mean loading images from another server)

## Load it (temporary)

1. Open `about:debugging#/runtime/this-firefox` in Firefox.
2. Click **Load Temporary Add-on…** and choose `extension/manifest.json`.
3. Pin the Pocketwatch toolbar icon. The sidebar is under View → Sidebar → Watch Library.

A temporary add-on is removed when Firefox restarts, **and its data goes with it**. Until you install it
permanently: Watch Library → Settings → Data → **Export library (JSON)** before you quit Firefox, then
**Import library (JSON)** after loading it again. Import merges and never removes anything; the furthest
position wins. The behaviour log and the automatic backups are not in the export, so they are lost on
restart. Install permanently before the week of logging you want to keep.

## Make it permanent

- **Recommended:** sign it as an unlisted add-on on addons.mozilla.org. Create an AMO API key, then run
  `npx web-ext sign --channel=unlisted --source-dir extension --api-key=… --api-secret=…` and install the
  `.xpi` it produces. Only you get the file; it is not published.
- **Or** use Firefox Developer Edition or Nightly, set `xpinstall.signatures.required` to `false` in
  `about:config`, and install a zip of the `extension` folder (`npx web-ext build --source-dir extension`).

Requires Firefox 142 or newer.

## Permissions

| permission | why |
|---|---|
| `storage`, `unlimitedStorage` | the library and settings (`storage.local`); the event log, thumbnails and backups (IndexedDB) |
| `scripting` | Gather tabs reads each loaded tab's playback position; the shortcut falls back to it |
| `menus` | the right-click "Add to Watch Library" item |
| `alarms` | metadata-queue retries, the 15-minute tab-count snapshot, daily archiving and log pruning, the weekly availability check and Downloads backup |
| `*://*.youtube.com/*` | the buttons on YouTube pages, and fetching a video's page/oEmbed for its title, length, chapters and availability |
| `https://i.ytimg.com/*` | saving a small copy of each thumbnail, so deleted videos still have one |
| `https://sponsor.ajay.app/*` | SponsorBlock segments and DeArrow titles, looked up by a 4-character hash prefix of the video ID (never the ID itself). Both can be switched off in Settings. |
| `https://returnyoutubedislikeapi.com/*` | like and dislike counts, about once a month per library video. This API needs the plain video ID. Can be switched off in Settings. |
| optional: `bookmarks`, `downloads` | bookmark-folder import, and backups to the Downloads folder. Requested only when you use them. |

No accounts, servers or analytics. Nothing from the behaviour log leaves the machine unless you export it.

## When YouTube changes its markup

Every YouTube selector is in **`extension/content/selectors.js`**. Each entry is a list tried in order, with
generic fallbacks last. When something stops appearing:

1. Watch Library → Settings → Behaviour log → Recent events, filter by `selector_health`. `bySelector`
   shows how many thumbnails each selector matched (the last number is the generic fallback). On watch
   pages, `actionBar`, `video` and `player` give the index of the matching selector; -1 means none matched.
2. Inspect the page, add the new selector to the front of the relevant list, and reload the add-on.

## Development

- Plain HTML/CSS/JS with no build step. Pure logic lives in `extension/lib/` and loads in the browser and in Node.
- Tests: `node --test tests/` (no dependencies).
- Lint: `npx web-ext lint --source-dir extension`.
- Event types are documented in `extension/EVENTS.md`. A test fails if code uses an event type or feature ID
  that isn't registered in `lib/events.js` or `lib/features.js`.

| folder | what |
|---|---|
| `extension/lib/` | pure modules: URL parsing, the record model, SponsorBlock maths, the watch-session tracker and playhead (what to save, and when), list and series logic, page-data parsing, catalogues, IndexedDB |
| `extension/bg/` | background (event page): storage, log ingest, metadata queue, library operations, Gather, message router |
| `extension/content/` | YouTube page scripts: selectors, the thumbnail scan, icons, history sync, the watch-page button and tracking |
| `extension/ui/` | popup, library page (also the sidebar) and settings |

## Credits

- [SponsorBlock](https://sponsor.ajay.app) and [DeArrow](https://dearrow.ajay.app) by Ajay Ramachandran and
  contributors. Segment and title data are CC BY-NC-SA 4.0.
- [Return YouTube Dislike](https://returnyoutubedislike.com) for like and dislike counts (dislikes are
  estimates).
- Works alongside No YouTube Shorts and YouTube Auto HD + FPS.

## Licence

MIT. See `LICENSE`. The listing text and privacy policy for addons.mozilla.org are in `listing/`.
