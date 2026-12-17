# Manual test checklist (v0.1, plus v0.2 below)

Run this in your real Firefox with SponsorBlock, DeArrow, Return YouTube Dislike, No YouTube Shorts,
YouTube Auto HD + FPS and uBlock enabled, signed in to YouTube.

## Already verified in an automated Firefox 162 (throwaway profile, uBlock + SponsorBlock + DeArrow, signed out)

- Thumbnail icons on search, channel and watch-sidebar pages: one per card, none on "key moments" chapter
  tiles or titles. Clicking adds the video without navigating. "Added to library · Undo" toast, icon turns blue.
- The watch-page button sits right after Like/Share, in dark theme. Add works.
- Playback saves position and watched time. Passing the completion threshold gives "Marked complete · Undo".
- SponsorBlock's automatic skip is logged as `seek_auto_skip`. A `&t=` start applied on load is not logged as a seek.
- Gather: four tabs found, the active one skipped, three saved with positions, a backup taken, tabs closed
  only on request. A `&t=464s` tab saved at 474 s (it had played on). A tab whose player sat at 2 s kept
  its `&t=3725s`.
- The metadata queue fills in title, channel, length, description, chapters, the thumbnail image and
  SponsorBlock segments.
- The library page, popup and Settings page render, with progress bars, time left, sponsor-free time,
  saved context and the channel filter. No errors were logged.
- 80 concurrent adds: all 80 queued for metadata. A periodic sweep re-queues anything whose metadata never arrived.
- Bookmark protection (live, saved at 10:00):
  - A visit that starts at 0:00 and ignores the prompt keeps 10:00.
  - Opening from the library and closing after 1 s keeps 10:00. Playing on from the library saves the new spot (10:07).
  - A loaded tab at `&t=100s`, gathered and closed, keeps 10:00.
  - Progress never demotes In progress to Queued.
  - Unit-tested only: a deliberate backward seek, or choosing in the prompt, *does* move the bookmark back.
- The "Resume from 9:55?" prompt appeared on a plain URL of a saved video once it played. That was
  before its last change (it now stays hidden only when YouTube moves the player itself). Re-check by hand (item 4).
- Gather on *discarded* tabs uses the `&t=` and keeps the tab title as a provisional title. "Close N
  saved tabs" works with the shipped permissions.
- Export, lose records, then Import: the records come back with the furthest position. A malformed
  file is rejected. Driven through the background script: the file picker itself isn't tested. Import
  restores records only, not settings or stored thumbnails, which are fetched again.
- The Settings page rendered, including Data, Google Takeout and Backups.

- Google Takeout import, with a real watch-history.html, driven through the real
  file picker input and Import button on the Settings page, starting from a freshly launched browser:
  - The review screen appeared in about 1.6 s and the import took about 2.6 s. YouTube Music plays
    were left out (since 0.2.2; earlier versions offered to import them). Community posts and playables were skipped. Deleted videos (no title) were kept.
  - A video watched elsewhere after saving was pre-ticked and marked completed.
  - A video with a local watch session at the same time was flagged "probably this browser" and not ticked.
  - A video watched before saving was ignored.
  - Importing a third time added 0.
  - After "Delete all logs", importing again rebuilt the history (no stale "already imported" state).
- Playlist CSV import is unit-tested only: this export had no playlists.

YouTube's player in the automated browser stops with "Something went wrong" after about 20 s, **with
Pocketwatch uninstalled too** (control run). That is bot detection on the throwaway profile, not the add-on.

## Still to check by hand (needs your signed-in session and real playback)

These need your signed-in session and long real playback:

1. **Home feed**: hover thumbnails. The icon is top-left and doesn't cover the duration badge or the
   SponsorBlock/DeArrow labels. Icons for saved videos stay faintly visible.
2. **Subscriptions, playlist and end-screen cards**: the icon appears, and clicking it never opens the video.
   Middle-click and left-click on the thumbnail itself behave as normal.
3. **Long video (2 hr+)**: add it, watch 2+ minutes, close the tab. Reopen it from Continue watching: it
   resumes about 5 s before where you stopped.
4. Open the same video directly on YouTube with no `&t=`: "Resume from h:mm:ss?" appears (unless YouTube
   resumes it itself). Resume jumps there; × dismisses it.
5. Seek to the last 2 minutes and let it play: "Marked complete · Undo". Undo keeps it in progress for
   the rest of that session.
6. **Add & close** (button and Alt+Shift+W) saves the position and closes the tab. If the shortcut clashes,
   change it in about:addons → ⚙ → Manage Extension Shortcuts.
7. Right-click a YouTube link on another site (e.g. Reddit) → Add to Watch Library. Details show
   "Saved … from reddit.com".
8. **Gather with your real tabs**: check the summary counts. Tabs with `&t=` come back with that position
   or later. Only "Close N saved tabs" closes anything. Unloaded (never-visited) tabs use their `&t=`.
9. Quality changes from Auto HD and RYD's dislike bar don't break the watch-page button.
10. The popup: Continue watching (top 3), Gather, Open library, Sidebar, Pause logging.
11. Settings → Behaviour log → Recent events: look at what was recorded.
    Export the library as JSON before restarting Firefox: a temporary add-on loses its data on restart.
    After reloading it, use Import library (JSON). It merges, and the furthest position wins.
12. **Takeout:** Settings → Data → Import from Google Takeout, then pick `watch-history.html`.
    The first time, expect an **empty review list**: everything in your history happened before you saved
    anything, so this import only fills the behaviour log. Videos already open in tabs are ignored too,
    because their history entries come before they were saved. The list matters for later imports: it
    shows saved videos you then watched on your phone or TV. Ticked ones are marked completed; untick any
    that are wrong first. Re-importing only adds new watches.

## v0.2: verified in the automated Firefox (throwaway profile)

- Takeout history in Completed: a full real history in one timeline, chips, search, "Add to library"
- automatic archiving (a 200-day-idle queued video moved; recent ones and a 200-day in-progress one stayed),
  including after installing 0.2 **over** 0.1 with data in place (nothing lost, same records)
- time-fit, Surprise me and reroll, filters, tags, bulk actions, the backup before bulk delete, the tab badge
  and nudge, and paste import (`&t=` kept)
- Insights, Feature usage and the improvement report
- feed impressions (search and sidebar), captions and theatre toggles
- Return YouTube Dislike votes, and the availability check in both directions (gone, and back)
- series stacks: confirm, reject, reorder, take out, make from a selection, and next-part-only picking
- Fill my evening: build, swap, remove, start, the 10 s countdown, advancing to the next video, and stopping
  when the tab goes to another video
- the home-page shelf

## v0.2: still to check by hand

13. **Resume prompt (item 4 above)**: please re-run it. It is the one v0.1 item I could not watch end to end.
14. **Bookmarks import**: Settings → Data → "Choose a bookmarks folder…". Firefox asks for permission; then pick a
    folder. Details show "Saved … from bookmarks (folder)".
15. **Backups to Downloads**: turn on "Weekly backup to the Downloads folder" (Firefox asks), then "Back up to Downloads
    now". A file appears in `Downloads/Pocketwatch/`.
16. **Likes and subscribes**: like, subscribe, share, save, and "Not interested" in a feed menu. Settings →
    Behaviour log → Recent events shows a `video_interaction` for each. Menu labels are matched in English only.
17. **Quality**: with Auto HD + FPS on, a `quality_change` is logged with `likelyAutomatic: true`. A manual
    change from the gear menu gives `false`.
18. **Fill my evening with real ads**: when a run is under way and an ad plays between videos, the countdown
    waits for the real end. YouTube's own autoplay must not take over.
19. **Chapters**: on a video with chapters, watch one chapter. Details show it filled, and the thumbnail tooltip shows
    "chapters ■□□…".
20. **Return YouTube Dislike access after updating**: if Settings → Integrations says access isn't granted,
    click "Allow access".
21. **Series from description links**: save two parts of a series whose descriptions link to each other
    ("Previous video: …"). They stack together. If a linked part isn't saved, "Add N missing parts…" lists it
    with its title; adding it puts it in the library and the series.
22. **Drag and drop**: expand a series, drag a part onto another to reorder it, and drag any video onto a
    series header to add it. Reloading the page keeps the order.
