# Undertone

A personal music player for Linux, Windows, and Android. **Undertone 0.2.4 Beta** supports Linux x86_64, Windows 10/11 x64, Android 8+ on arm64-v8a and x86_64.

Songs, artists, albums, and release tracks use Monochrome. Linux playback uses mpv with its own **Undertone** mixer identity, so another mpv application’s saved mute/volume settings do not silence this app. The app follows your system’s default output. Only one Undertone instance runs in a desktop session.

## Open the app

- **Linux:** Extract the `linux-x86_64.tar.gz` archive, then run `./install-linux.sh` from its `linux` folder. Open Undertone Beta from your app launcher. In a source checkout, `./run.sh` opens the packaged Linux build.
- **Windows:** Extract the entire `windows-x64.zip` archive and run `Undertone.exe` inside the Undertone folder. [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) is required. Python and the music engine are included.
- **Android:** Install Undertone 0.2.4 Beta over an earlier release to keep your library. Both use the original application ID (`personal.undertone.player`) and signing certificate. The app installs alongside the published 0.0.4-alpha (`personal.undertone.player.alpha`), with a separate library.

Large collections keep their full scroll range on all three platforms. The app renders the visible tracks and nearby rows as you scroll.

On Android, the system Back gesture or button closes the keyboard, dialog, queue, or expanded player first, then returns to the previous page or tab. On the home screen it keeps Undertone Beta open.

Open **Settings → Language → Русский** to switch the interface. Language follows your account.

Open **Settings → Appearance** to change the two accent colors, set the text size from 80% to 140%, toggle Liquid Glass, or choose one of twelve launcher icons. Upgrading keeps custom colors and removes legacy background presets.

Keep the entire `dist/linux/` directory together: the executable needs `music/`. System requirements are Python 3, mpv, OpenSSL, iproute2, WebKitGTK 4.1, GTK 3, audio support, and the desktop’s session D-Bus. These are present on the development computer. Catalog Python dependencies are bundled.

## Settings

Use the gear in the top bar. **Appearance**, **Language**, **Playback**, **Account**, **Devices**, **Updates**, and **About** each have their own section.

On first launch, create a free username and password or sign in with GitHub. Returning GitHub users should use the same GitHub account to keep their existing cloud library. Username and GitHub logins are separate accounts. Save your password in a password manager. There is no password recovery yet.

**Settings → Account** shows sync status and lets you sign out. Playlists, likes, follows, recent listening, imported metadata, both accents, saved colors, glass, icon, text size, language, equalizer, autoplay, shuffle, repeat, lyrics source order and lyrics timing sync on launch, on resume, after edits and periodically while visible. Audio files, credentials, output devices and volume stay local. See [account service setup](cloud/accounts/README.md).

## Updates

After an upgrade, **What’s new** shows the installed version’s changes once, even offline. **Got it** dismisses this version. **Do not show again** hides future changelogs on this device without disabling update notifications. Reopen the notes or turn them back on in **Settings → Updates**.

Open **Settings → Updates** to check the public GitHub release feed. Linux, Windows, and Android download and install their build after you approve it. Choose **Later** to keep an **Update available** button in the top bar. **Do not show again** hides future prompts and can be turned off under Updates. On Android, allow Undertone to install apps when prompted and confirm in the Android installer if the system asks.


## Download music for offline playback

- Open a song’s **…** menu and choose **Download for offline listening**.
- On an album, use **Download album**. Discography releases have a download button too.
- On a playlist or **Liked songs**, use **Download all** to queue every downloadable song. It skips saved copies, queued songs, and local files, and reports failures for retry.
- Open **Downloads** in the sidebar for saved songs. Its **Downloads** button shows queue status and failures. You can stop queued work after the current song, or retry failures.
- **Remove download** removes only the saved copy, leaving the song in your library and playlists.

Monochrome can ask you to complete its playback check before streaming or downloading. The short-lived session stays in the device cache. Playback checks for a complete local copy before resolving an internet stream, including after an app restart. Completed files play directly from the device. Partially downloaded files are never listed as available offline. Transfers use validated byte ranges to continue when the provider closes a connection early; the final filename appears only after all expected bytes have arrived.

New downloads fill in missing title, artist, album and available JPEG or PNG cover art without re-encoding audio. Existing tags take priority. FLAC, M4A, MP3, WAV, Ogg Vorbis and Opus support tagging. WebM passes through unchanged.

Downloads support Monochrome, connected Navidrome recordings and YouTube audio. Imported audio files and previous downloads stay local.

**YouTube:** Enter a search, then select **YouTube** to see matching videos as audio tracks. You can also switch to **YouTube** in **Choose recording** or **Change recording**. Regular searches stay separate. Imports and **Rematch songs** also check YouTube when the catalog and any connected Navidrome server have no clear match. Manual choices sync by video ID, not temporary stream URLs. Saved YouTube recordings play from disk first, including on retries and queue transitions. The player checks the media response before opening an online stream. If the desktop or Android player cannot start the stream, it retries using a temporary local file. These files are kept separately from offline downloads. From a result’s **⋯** menu, select **Download for offline listening** for audio you own or have permission to save. Sign-in-only or region-restricted videos may not play. Linux uses Deno from your PATH when needed for YouTube playback.

## Import music

Choose **Import** in Your library. **From a file** opens the device's audio picker. **From Spotify** accepts a public playlist link or a Spotify export.

To append tracks to an existing playlist, open that playlist and choose **Import** in its toolbar. Audio files are added in selection order. Spotify collections are added in export order, including repeated entries.

### Yandex Music

Select **From Yandex Music**. Paste a public playlist link or choose a JSON playlist, CSV with title and artist columns, or a UTF-8 text file containing one Artist – Title pair per line. Russian CSV headings are supported. Select a destination playlist or Liked Songs, check the track count, then confirm. Private playlists require an export. Undertone imports the metadata and looks for recordings in Monochrome.

### Optional Spotify Web API metadata

On desktop or Android, go to **Import → From Spotify → Spotify Web API**. Create a Web API app in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard), register `http://127.0.0.1:43821/callback` exactly, enter its **Client ID**, and finish sign-in in your browser. Do not enter a client secret. Spotify’s developer-mode eligibility, user allowlist and endpoint restrictions apply.

This uses authorization code + PKCE, with no private-library or playback permissions. Tokens are stored in the native app data directory on this device, not in synced library data. Use **Disconnect** there to remove the local session; revoke the grant on Spotify’s [apps page](https://www.spotify.com/account/apps/) if needed.

For supported public playlist links Undertone tries the Web API first. File previews are still parsed locally. During matching, including **Rematch songs**, exact Spotify track IDs retrieve title, credits, album, duration and ISRC when available. Only the ID goes to Spotify for track lookups. The app caches successful track responses for a day; the original import is retained. Missing IDs, restricted API access or network errors fall back to the existing matching flow. No Spotify audio is requested.

### Spotify playlists and Liked Songs

1. Select a Spotify account-data **ZIP**, its **Playlist / YourLibrary JSON files**, or a playlist **CSV** with song titles and artists. The dialog can open Spotify’s account privacy page to help obtain an export.
2. Review the collections. Choose **New playlist** or **Liked Songs** for each; YourLibrary files are detected as liked songs automatically.
3. Choose **Import selected collections**. Existing playlists are preserved. Normal playlists are added as new collections, while liked songs merge into Undertone’s Liked Songs.
4. Recordings are matched against Monochrome using titles, artists, versions, and available duration/ISRC information. Unclear matches stay as visible entries with **Choose recording**. Select a candidate to replace that entry throughout its playlists and Liked Songs.

Playlist positions and repeated entries are retained. Existing liked-song membership is preserved and deduplicated when matches resolve to the same recording. Spotify identifiers are kept as metadata. You can close the dialog and listen while matching continues. **Pause matching** stops after the current batch.

Export files are parsed on this device. Only song metadata needed for matching is looked up in the music catalog and, for unresolved songs, MusicBrainz and YouTube. YouTube searches use the title and artist, not playlist names, account IDs or export files. ZIP files are read without extracting their contents; unrelated account-data JSON files are skipped. Supported limits are 32 MB per uploaded file, 100 MB of relevant expanded ZIP contents, and 20,000 song entries per import.

On Android, confirming a Spotify import starts background matching. You can leave the app or turn off the screen. Tap the import notification or choose **Import → From Spotify** to see progress and resume after an interruption.

On Windows and Linux, Spotify matching continues after you minimize or close the window. Reopen Undertone to apply the saved results. The progress button below the search bar opens the import controls, where you can pause or resume. Desktop notifications report completion or a connection interruption when your system allows them.

Imports search by title first, then narrow the search with the lead artist. For YouTube, the artist channel, credited collaborators, title and version must agree. Known durations must be within five seconds. Artist Topic uploads take priority, and tied results stay unmatched. Automatic matching searches metadata only; it does not download audio. Select **Choose recording** on the row or open a song’s menu → **Change recording** to search and pick the right version. Manual choices for imports sync with your account and are remembered even if you remove and later reimport the song. Older matches are not silently replaced.

If the catalog has no clear match, the desktop and Android apps consult [MusicBrainz](https://musicbrainz.org/) by ISRC (recording code) or title and lead artist. An unambiguous result can resolve spelling differences, identify alternate artist credits, or distinguish recordings by duration and code. **Choose recording** shows the MusicBrainz reference separately from playable catalog results. MusicBrainz provides metadata, not audio. No account or API key is needed. Lookups are limited to one per second per installation, and successful responses are cached locally for a day. If MusicBrainz is busy, the catalog suggestions stay available.

To recheck past imports, select **Your library → Rematch songs** or use **Rematch songs** in Liked songs or an individual playlist. Confirm the number of songs, then choose **Start rematch**. The app checks original import details again, including songs with earlier automatic matches. You can hide the progress panel or cancel before saving. On a miss, the app checks your configured Navidrome server and retries artist-first searches, including a collaborator when present. It still requires a clear match against the original song. Clear replacements update all occurrences, except that a scoped repair of an old recording tied to multiple imports only changes the selected collection. Manual picks, local files and uncertain results stay as they are. Keep the progress panel open for an updated/unchanged/unresolved breakdown and select an unresolved song to review it manually.

Import and download jobs continue in the background on desktop and Android. Download jobs fetch several songs at a time and show progress in Downloads.

Public Spotify playlist links are a best-effort alternative. Spotify may expose only a preview or no track list at all. The dialog labels preview imports; use an export for a complete playlist. Liked Songs and private collections require an export file. This import flow does not require configuring a Spotify developer app, and it does not copy Spotify’s encrypted audio files.

## Listening and your library

Open **Your library → Listening stats** to see minutes listened, top song and artist, daily totals and the top five for each week. Choose an earlier week to open it. Weeks run Monday to Sunday; each completed week is kept for one calendar month after it ends. Stats start with playback on this version and are stored per account on this device.

Search previews matching library tracks while you type. Monochrome and the optional Navidrome server return results independently. Saved songs from retired sources keep their positions in playlists and Liked Songs. Select one to look for a playable recording.

Artist and album names open dedicated pages. Discography has album/single filters, date/name sorting, and list/grid views. Home features artists from your recent listening, with likes and follows filling available spots. It filters out recently played tracks and includes related artists when Monochrome supplies them. A new library starts with a search prompt. Artist mixes play additional tracks by the selected artist. Releases with no usable artwork automatically show a four-tile cover made from their first four songs. Missing song artwork uses generated title/color tiles; playlist covers use the same approach.

Import or drag local audio into the app. Originals stay in place. Space plays/pauses, `/` opens search, and `M` mutes. The player’s **…** sound button shows the current mixer state and can restore Undertone’s output without changing other applications or the system master volume.

Linux metadata normally lives at `~/.local/share/personal.undertone.player/library.json`, imported copies in `audio/`, and completed downloads in `downloads/`. Existing imports, likes, playlists, and follows retain the version-1 format, with optional download/import metadata. Installation updates app files separately under `~/.local/share/undertone/`.

The app adds no advertising or analytics. Online search, artwork, matching, and streams contact the chosen providers. Their availability can change, and not every recording is guaranteed.

## Playlists and queue

**Liked Songs → Clear likes** asks for confirmation before removing your likes across synced devices. Playlists, downloads and imported audio stay in your library.

Library and sidebar playlists automatically put **pinned playlists first**, followed by the playlists you most recently played. Playing a playlist, including a song selected inside it, moves it up among the unpinned playlists. Use the pin button on a Library playlist card or **Pin playlist / Unpin** inside its page. Pin choices and playback history are saved, including Android playback while the interface is in the background. Copying the PC library preserves existing phone pin choices and recent playback.

Open **Your queue** directly from the player on desktop or mobile. **Now playing** stays at the top. **Up next** follows the playback order, including shuffle. **Earlier** lists previous entries, most recent first. Select a song to play it, or use its **Play next** icon to move it to the front of Up next. Select **Reorder** to show the up/down arrows, or drag songs on desktop. Reordering keeps the playing occurrence and its playback position, even with repeated songs. Use **×** to remove a queued entry without deleting it from its playlist.

On Android, swipe across the cover or song title in the mini-player or expanded Now Playing screen: **left for the previous song**, **right for the next**. Unlike the Previous button, swiping left skips back even when the song is more than three seconds in.

Use **+** or **Add to queue** to put a song first under **Up next**. On Android, swipe a song row right to do the same. Album pages can add an entire release, in album order, at the front of the queue. Adding or reordering turns shuffle off so the selected order is followed.

The player starts buffering the next stream with about twenty seconds left. **Next** reuses an ongoing load. It also prepares the next available local file during offline playback. Manually queued songs play in the order they were added. Queue edits, shuffle, and repeat can change which song is next. A slow stream can still delay the transition.

Choose **Lyrics** in the player to open the full-screen lyrics view. The current line follows playback. Select a line to jump to that part of the song, or scroll to read ahead and choose **Back to current line** to follow along again. Songs with plain lyrics keep their original verses and line breaks.

Tap the artwork to expand the player. The playlist badge follows the queue. Select the track title to open its album or an artist to open their page. Tracks without catalog links use search. Windows and Linux also have a volume slider here. The song cover supplies the colors. On phones, use Lyrics to switch between artwork and lyrics. The visualizer reflects live output. Android requires audio permission for the Visualizer effect. Tap to enable it for the player session. Undertone does not record microphone audio.

Open **Settings → Playback** for a five-band equalizer, presets, or a custom curve. Select **Save preset**, enter a name, then choose **Save**. Tap a name under **My presets** to apply it. Slider changes and Reset leave saved curves intact. Reuse a name and choose **Replace** to update it, or select **× → Delete?** to remove it. Up to 64 personal presets sync with your account. Android maps the curve to the hardware bands provided by the device.

**Settings → Playback → Lyrics settings** tries **Better Lyrics + QQ Music** (karaoke), **LRCLIB** (line timing) and **Genius** (plain text) in that order by default. Turn off **Automatic** and use the arrows to choose any order. Turning Automatic back on restores the default without forgetting your custom list. Saved lyrics remain available offline.

The same screen adjusts highlighting and scroll timing. Better Lyrics follows the original timestamps by default. Other providers retain the previous one-second lead. Any manual override applies to all providers. Select **Original timing** to follow the recording’s timestamps without a shift. This setting also applies to previously cached lyrics.

Animations follow the display callbacks supplied by the system WebView. The refresh rate can be lower than the monitor’s rate on some systems.

By default, timed lyrics use Better Lyrics (TTML), then QQ via Better Lyrics, then LRCLIB. The player highlights syllables or words when timestamps are available and follows whole lines for LRC. Open Lyrics while online to cache successful results locally for offline playback. Existing saved lyrics stay readable.

When Genius is selected or reached as a fallback, signed-in users get Genius song matching automatically. The account service sends the artist and title to Genius and returns song metadata. Undertone loads the matching page for plain lyrics. Choose **Continue with Genius** if a matched song needs verification. If no lyrics match, the player returns to artwork and disables **Lyrics** for that track. If a provider fails, the player quietly returns to the cover. Reopen the expanded player to retry. You can override matching with a personal token in **Playback → Lyrics settings**. Personal tokens stay on the device.

Android automatically connects to an account-linked home server on sign-in or when you reopen the app. **Settings → Playback → Navidrome → Connect through my account** turns this off on the phone. The PC must be online and signed in. Signing out clears automatic access. A manually connected server takes priority and stays on its device.

**Playback → Navidrome** also connects an existing Navidrome server manually. In Navidrome, create a key under **Players & API keys** for each device. Enter the HTTPS server address (including any base path) and key in Undertone. HTTP is accepted only on localhost. The key stays in local app data. Use the same server on devices that share songs. Undertone does not host your files.

Search combines server and catalog songs. The Navidrome filter searches only your server. Navidrome artwork loads as songs come into view. Downloaded tracks use embedded art when available. For identical local copies without art, Undertone can reuse a Monochrome cover or YouTube thumbnail and cache it on this device. Opening it without a query shows up to 60 songs. For Monochrome tracks, local downloads take priority, followed by a matching Navidrome recording and then Monochrome. The native engine buffers a server track locally before playback to keep authentication out of the media player. Up to four tracks are kept in the temporary playback cache. Use **Download for offline listening** on a Navidrome result to keep a permanent copy. Supported audio includes FLAC, MP3, M4A, Ogg, Opus, WebM and WAV, up to 512 MB per file.

## Build Linux

Install Node.js, Rust, Tauri’s Linux development prerequisites, Python 3, mpv, and uv or pip. Then:

```sh
npm install
npm test
python3 tests/music_test.py
python3 tests/features_test.py
python3 tests/v05_test.py
python3 tests/discovery_test.py
python3 scripts/build_linux.py
./install-linux.sh
```

The helper installs `music/requirements.txt` dependencies if needed, builds a release executable, and packages the engine. It uses the project-local Rust toolchain when present; `python3 scripts/bootstrap.py` prepares it. `npm run dev` starts native development after dependencies are ready.

Optional checks include `cargo test --manifest-path src-tauri/Cargo.toml --lib`, `python3 tests/catalog_live.py`, and `python3 tests/single_instance.py`. Live evidence and private backups remain in ignored `.tools/` and are excluded from packages. The development-only preview server is not needed by the installed app.

## Android and PC connection

Transfer the APK from the release to your phone by USB or your usual file-sharing method, open it in the phone’s file manager, and allow installation from that app if Android asks. The app includes the music engine for Monochrome search, artist pages, playback, Spotify export import, and offline downloads. Background audio uses Android’s media service and lock-screen controls.

To copy your library between Android and a PC, update both devices and follow these steps.

1. Put phone and PC on the **same Wi-Fi**. Keep both apps open while copying.
2. On your phone, open **Settings → Devices**. Keep this section open while discovering a PC or receiving an invitation.
3. On Linux or Windows, open **Settings → Devices → Enable phone connection**. You can send an invitation to the phone from that screen.
4. On your phone, select the PC and tap **Confirm on this phone**. On the PC, check the phone name and address, then click **Confirm on this PC**. If discovery is unavailable, enter the address displayed on the PC.
5. On Android, choose **Copy to PC** or **Copy from PC**. Leave **Copy saved audio for offline listening** checked for completed downloads and imported audio files, or uncheck it for metadata only.
6. Keep both apps open until the receiving device saves the library. Later, enable the connection on the PC and choose a direction on the paired phone again.

Copying merges likes, imports and followed artists. Copied playlists keep their order and repeated songs. Sending a playlist back adds new songs to the original and keeps its existing order. A copy does not propagate deletions to the original. Matching files are skipped on repeat transfers. The receiver checks the size and SHA-256 digest before publishing a completed file. You can retry interrupted transfers.

While the PC connection is enabled, Undertone answers local discovery requests on UDP **47832** with the computer name. Android answers searches and receives invitations on UDP **47833** while its connection dialog is visible. The PC receives search replies on UDP **47834**. Accepting an invitation selects a PC in the pairing form. A pairing request expires after 90 seconds. The first connection pins the selected PC’s TLS certificate. The phone receives its access credential only after both devices confirm. Library transfers use pinned TLS on TCP **47832**. Closing Undertone on the PC stops sharing until you enable it again. **Forget paired phones** revokes PC access. **Forget PC** on Android removes its saved link.

If UFW is enabled on Linux and either device cannot find the other, click **Allow phone through firewall** in the PC connection dialog and approve the system prompts. This allows TCP/UDP 47832 and UDP 47834 from the PC’s private local subnet. On Windows, allow the packaged Python runtime on private networks if Windows Firewall asks. On Wi-Fi networks that block broadcast discovery, use the PC address shown in the dialog.

To build the Android release, run `python3 scripts/android_setup.py` once. Set `UNDERTONE_KEYSTORE` to the original Undertone keystore and supply its password via `UNDERTONE_SIGNING_PASSWORD`. The default alias is `undertone`. Override it with `UNDERTONE_KEY_ALIAS` if needed. A separately protected private key can use `UNDERTONE_KEY_PASSWORD`. Then run `python3 scripts/build_android.py`. The helper checks the certificate fingerprint before signing and again on the finished APK. The app embeds the same Python music modules using Chaquopy. Android’s YouTube extraction has no bundled external JavaScript executable, so availability may differ from the Linux yt-dlp/Deno setup.

## Build Windows

On a Linux development machine, use `python3 scripts/bootstrap.py` to prepare the project-local Rust toolchain and install Node.js, `clang-cl`, `lld-link`, and `uv`. Run `npm install`, then `python3 scripts/windows_build.py`. It cross-builds the x64 executable and packages the Windows Python runtime, catalog tools, and WebView2 app in `dist/Undertone-0.2.4-beta-windows-x64.zip`.

The expected Android signing certificate SHA-256 is `ea5712d23e62568ceb43333a670275ed50777187fc7c52ce89ad4b8a516b2dfb`. The build helper also reads the original keystore from `.private/android-signing.p12` and the password from `.private/android-signing-password`. Git ignores the `.private` directory. Restrict access to it to the Windows account or Unix user that signs the release. User libraries and downloaded music are stored separately from the app.
