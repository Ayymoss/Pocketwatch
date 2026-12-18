Pocketwatch privacy policy

Pocketwatch has no account, no server of its own and no analytics. It does not sell, share or collect your data for its developer.

What is stored, and where
Your library (saved videos, positions, tags, notes, series corrections), your settings, an activity log of how you use YouTube and Pocketwatch, small copies of thumbnails and automatic backups are stored only in Firefox's extension storage on your computer. You can export, delete or reset all of it from Pocketwatch's Settings page. Uninstalling Pocketwatch deletes it. If you turn on weekly backups, a JSON file is also written to your Downloads folder.

What is sent, and to whom
To show details for videos in your library, Pocketwatch makes these requests over HTTPS:
- YouTube (www.youtube.com, i.ytimg.com): the video's page or oEmbed data, for its title, channel, length, chapters and whether it is still available, and its thumbnail image.
- YouTube watch history (www.youtube.com/feed/history): read with your signed-in YouTube session on startup, every 30 minutes and when you open the library, so that videos you watched on other devices update here. The page is read on your computer; nothing from it is sent anywhere else. Can be turned off in Settings ("Sync with my YouTube watch history").
- SponsorBlock and DeArrow (sponsor.ajay.app): sponsor segments and community-submitted titles. Only the first 4 characters of a SHA-256 hash of the video ID are sent, so the service cannot tell which video you asked about. Can be turned off in Settings.
- Return YouTube Dislike (returnyoutubedislikeapi.com): like and dislike counts, requested about once a month for each video in your library. This request contains the video ID. Can be turned off in Settings.

Requests to YouTube are made like an ordinary visit to the page, so if you are signed in to YouTube they carry your YouTube cookies, as opening the video would (this lets age-restricted and members-only videos be read correctly). Requests to the other services contain no account details or identifiers for you. Like any web request, every request reveals your IP address to the service receiving it, under that service's own privacy policy.

Nothing from the activity log leaves your computer unless you export it yourself. The "Copy improvement report" feature produces a text summary on your clipboard that contains no video titles or other personal content; it is only shared if you paste it somewhere.

Optional permissions
Bookmarks access is requested only when you import a bookmarks folder, and Downloads access only when you turn on weekly backups.

Changes
If this policy changes, the new version will be published with the add-on's listing.
