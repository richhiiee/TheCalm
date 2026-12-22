# CalmSkip

CalmSkip uses [IntroDB](https://introdb.app) community timestamps to skip recaps and intros on **thecalm.site** and to advance at credits. Skipping runs in the browser. The optional Windows helper adds two optional ways to watch and share the same episode.

- **AirPlay** mirrors a selected episode tab, including controls, captions and supported tab audio, to an Apple TV or compatible AirPlay display. The player stays in the browser, so skipping and Undo still work.
- **Discord Rich Presence** shows the series, season, episode and elapsed/total time. Pausing freezes the clock. Skipping, seeking and episode changes update it.

Both start off. The shared CalmSkip Discord application is built in. Open Discord desktop, start an episode and select **Discord → Share on Discord** in the popup. No developer setup, separate app or bot authorization is needed. See the **[Windows setup and testing guide](docs/SHARING.md)** for helper installation and device requirements.

For development updates without manually replacing ZIPs, see [Windows development setup](docs/DEVELOPMENT_WINDOWS.md). It syncs a local checkout of the `development` branch into the existing Brave installation, with backups. The browser still needs a **Reload** click after extension files change. Store installation and publishing are covered in [Chrome Web Store setup](docs/CHROME_WEB_STORE.md); a store account is not needed for unpacked development.

Install [CalmSkip from the Chrome Web Store](https://chromewebstore.google.com/detail/calmskip/ffikdfibljniiabnkgpihdpdhheammlo). AirPlay and Discord require version 0.2.1 or later and the [Windows x64 helper](https://github.com/richhiiee/TheCalm/releases/tag/calmskip-v0.2.1). Download **CalmSkip-0.2.1-Windows-Helper.zip**, extract it to a folder you will keep, run **Windows helper → Install.cmd** and press Enter. The binaries are unsigned. The [release](docs/SHARING.md#chrome-web-store-setup) explains how to check the package and build it from source.

## Install the development build in Brave

For the published release, install [CalmSkip from the Chrome Web Store](https://chromewebstore.google.com/detail/calmskip/ffikdfibljniiabnkgpihdpdhheammlo). The following steps install the development build as an unpacked extension. Keep one enabled copy when testing.

1. Download and extract `dist/thecalm-skip.zip`, or use this checkout's `extension` directory directly.
2. Open `brave://extensions`, enable **Developer mode**, and choose **Load unpacked**.
3. Select the extracted directory containing `manifest.json`. In this checkout, select `extension`.
4. Reload your TheCalm episode, start playback, and open **CalmSkip** from the browser's extensions menu.
5. Automatic skipping is already on. Supported intros and recaps skip during playback, followed by a brief **Skipped intro** or **Skipped recap** toast.

The confirmation toast disappears after three seconds. Its **Undo** button restores your previous position; **Undo last skip** in the extension popup remains available after the toast disappears. To use manual skip buttons instead, turn off **Automatic skipping**. That preference is saved for future episodes.

### Updating an installed version

Version 0.1.5 renames **TheCalm Skip** to **CalmSkip**. For an existing watcher, stop it with **Ctrl+C**, run `git pull --ff-only` in the source checkout, and restart the watch command so its updated name checks are loaded. The installed folder stays `%USERPROFILE%\Downloads\thecalm-skip`, with its settings and backups preserved. See [the one-time rename instructions](docs/DEVELOPMENT_WINDOWS.md#upgrading-the-name-to-calmskip).

With the [Windows development watcher](docs/DEVELOPMENT_WINDOWS.md) running, wait for its update message, click **Reload** for CalmSkip in `brave://extensions`, then reopen the TheCalm episode. For a ZIP installation, replace the installed extension files before reloading. The popup footer should show **CalmSkip v0.2.1** and the header should show **Auto enabled**. The old 0.1.0 review-mode default is upgraded to automatic mode once; any later decision to pause automatic skipping is preserved. Existing player permissions, show mappings, and cached timings are retained when reloading the same extension folder.

For the 0.1.2 performance fix, close existing TheCalm/player tabs before updating, then reopen them afterward so the old polling scripts are fully unloaded. Keep only one enabled copy of CalmSkip. Reload the existing extension folder instead of loading another extracted copy as a second extension.

For a player hosted inside another website's iframe, choose its host under the player controls and press **Connect player**. Brave asks for access to that specific host. Access is optional; the extension does not automatically request access to every site. Reloading or changing episodes reconnects previously granted hosts within TheCalm tabs. A new or nested player host may require another connection.

## What the extension does

- Identifies season and episode from TheCalm's episode URL.
- Identifies other series automatically using primary page metadata or IntroDB’s show search. Automatic matches require one exact TV-series title match; a year suffix can distinguish remakes. Ambiguous matches offer a series chooser. An explicit saved IMDb series ID takes precedence, and **Change show** lets you correct an older mapping. Prison Break retains its original mapping. No timestamp entry is needed.
- Fetches that episode's intro, recap, and outro from IntroDB, without sending cookies or your viewing history. Successful timings are cached locally for 24 hours. Empty results are cached for 15 minutes; connection failures are not treated as missing data.
- Skips only the marked ranges. Story scenes between a recap and an intro keep playing.
- Automatically skips supported recaps and intros, then shows a compact three-second confirmation toast. Offers **Undo** after a seek. Undo and the manual-mode **Keep watching** control prevent that segment from being skipped again until the episode or video source changes.
- When credits begin, automatically advances after a three-second countdown with **Cancel**. It follows an existing next-episode link and preserves the selected `pl` player. If **Next episode** opens an episode chooser, it selects the exact following episode, including through a full-page season/show list. It can read an existing same-origin show/season catalog to resolve the real link before navigation. Catalog requests and chooser waits are bounded, and settings are rechecked before continuing. Native video fullscreen exits before advancing. It does not invent episode URLs or click generic carousel controls.
- Provides per-type switches for recaps, intros, and next episode, plus a global automation switch.

There is no local AI detection or Netflix importer. Identifying a series and finding its timestamps are separate steps: an episode without usable IntroDB timestamps keeps playing normally. See [other-show support](docs/OTHER_SHOWS.md) for the checked Better Call Saul and Simpsons examples.


## Timing checks and limitations

Before each automatic action, the extension checks the show/season/episode identity, current media source, active visible player, non-overlapping ranges, and the selected segment's provider confidence (at least 0.9). Intro and recap endpoints must fit the measured video duration, with two seconds allowed for rounding. For automatic next episode, the credit **start** must be inside the video; a longer stored credit tail does not block navigation. Missing or invalid data leaves that segment unchanged.

An intro or recap does **not** require a credit timestamp or an exact match between the credits' endpoint and the file duration. A different credit tail, or unavailable/low-confidence data for another segment, no longer disables a valid intro. Provider confidence does not prove matching edits; **Undo** and manual mode remain available if community timings are wrong for your version. The credit action intentionally advances to the next episode and may miss a post-credit scene.

Player support requires a normal seekable HTML video element, including one in an open shadow root or an explicitly connected HTTPS iframe. A new video source waits for an authoritative episode response before using timestamps, including when media loads before the new episode lookup finishes. Temporary lookup failures retry automatically with bounded backoff and on playback or reconnection. A connected frame stays associated with its verified visible parent when its own URL changes. An already granted player that redirects before discovery is verified against its actual visible iframe through the browser's frame/document IDs and window ancestry. Newly inserted or reloaded iframes reconnect automatically; opening the popup also repairs a missed injection before reading fresh player status. Hidden parents and revoked permissions still disable automatic actions. Closed shadow roots, opaque/sandboxed frames, an ungranted destination host, custom non-HTML players, and sites with an unlabeled custom next control can need additional connection or a site-specific adapter. Native video-element fullscreen may hide the toast or countdown; automatic next episode still runs, and the popup's Undo control remains available for intro/recap seeks.

### Page load and automatic action handling

Version 0.1.2 removes the continuous full-page scans and short-lived status heartbeat that could slow pages and prevent automatic skips. Media discovery walks an episode page once, then examines only added or removed subtrees. Text-only updates do not rescan the document. Non-episode TheCalm pages perform no media discovery, timestamp lookups, or playback reporting.

Skip decisions follow the video's playback events. When a segment is reached, the worker checks the current episode, settings, player permission, visible parent, and canonical segment range before authorizing the seek. A slow or missing status report no longer blocks skipping. Inactive frames do not poll the timing provider every three seconds. Status snapshots are sent for meaningful media changes and at most every 15 seconds during playback; the popup requests fresh player status when opened.

The extension considers all visible player iframes, so a larger unrelated ad iframe no longer excludes the movie. Reconnection is limited to TheCalm episode tabs, uses debounced iframe events, and injects each changed, granted frame document once. Cosmetic iframe changes that keep the same source and visibility do not repeat reconnection work. Unrelated HTTPS pages do not trigger tab queries or player injection.

### Confirmed example: Prison Break S1E18

The user supplied this actual IntroDB response; it is preserved as a test fixture, not hardcoded into the extension:

| Segment | Start | End |
| --- | ---: | ---: |
| Recap | 0:00 | 0:52 |
| Intro | 4:29 | 5:02 |
| Credits | 43:19 | 43:59 |

If a lookup fails, open [the public episode lookup](https://api.introdb.app/segments?imdb_id=tt0455275&season=1&episode=18), copy its JSON, and paste it under **Import an IntroDB response**. Imports must match the current episode and pass the same schema checks as fetched data. No credentials or media files are imported. Imported data is also cached for 24 hours; refreshing replaces it with a live lookup.

## Development and validation

Run the following in the checkout. For the Windows companion use [the separate build instructions](docs/SHARING.md#build-and-test).

```sh
npm ci --no-audit --no-fund
npm test
npm run test:dev-sync
npm run test:browser
npm run package
```

Node 20 or newer is required. The core extension loads unpacked without a build. AirPlay and Discord use the separately installed helper. Playwright is a pinned development dependency. Browser tests use the system `/usr/bin/chromium`; set `CHROMIUM_PATH` if it is elsewhere. There is no browser download during installation. ZIP packaging uses Python 3.

The Windows sync script only needs Git and PowerShell 5.1 or later; it does not need Node or Python. Its test suite requires PowerShell (`powershell.exe` on Windows or `pwsh` elsewhere); `CALM_SKIP_PWSH` can select an explicit executable. CI includes both Windows PowerShell 5.1 and PowerShell on Linux. These checks do not establish that the updater has run on the user's computer or changed its installed extension.

Unit tests cover identity and timestamp validation, zero-start recaps, cold opens, per-segment bounds/confidence checks, automatic-default migration, preserved pause preferences, cache behavior, timeouts/provider errors, imported JSON, on-action authorization, embedded-frame associations, and deduplicated injection. Browser tests exercise the production player scripts with real, seekable synthetic media and a simulated extension API. Performance regressions count full-document scans and message traffic during large-page text updates and on non-episode pages. No movie files are included or downloaded.

The browser harness tests the extension with simulated browser APIs. The separate Windows suite uses a real unpacked test copy in a temporary Brave profile with synthetic playback, a local test receiver and a test Discord pipe. Physical hardware, real permissions prompts, signed-in TheCalm playback and live Discord visibility need separate acceptance checks. IntroDB S1E19 and S1E21 coverage were verified directly on October 28, 2026; their responses are preserved as fixtures. The user confirmed correct manual controls but reported failed automation and slower refreshes in 0.1.1. Version 0.1.2 addresses reproduced frame-selection, heartbeat, repeated-injection, and scan problems. Version 0.1.4 addresses the new-video/context race, stale responses during consecutive episodes, and episode chooser navigation. Browser scenarios cover S1E18 followed by S1E19 with different timestamps, the reported S1E21 markers, new embedded documents reconnecting with an existing host grant, and initially redirected players while excluding hidden siblings. The updated build still needs a live check in Brave.

### First live acceptance check

1. Load the unpacked extension in Brave, open Prison Break S1E18, and connect its embedded player host if needed.
2. Confirm the popup identifies **Prison Break · Season 1 · Episode 18** and displays the three ranges above. Use JSON import if the live API is unavailable.
3. With automatic mode on, verify the recap skips to 0:52 and the intro skips to 5:02 without pressing a skip button. Each action should show a three-second confirmation toast.
4. Check preservation of the cold open, Undo, and Cancel during the next-episode countdown. Turning automatic mode off should restore manual controls and persist after reloading.
5. Confirm advancing uses the actual next episode and the new episode receives its own timings. Unknown episodes, out-of-bounds segments, and stale media sources must leave playback unchanged.

## Privacy and permissions

The required hosts are `thecalm.site`, `www.thecalm.site`, and `api.introdb.app`. Optional HTTPS host permission is requested only when you connect a player from the popup. `storage` keeps settings, show mappings, and up to 100 timing records locally. Temporary session storage retains frame IDs, the top document ID, and hashes of verified iframe source URLs across worker suspension; it does not retain raw iframe URLs or query tokens. Following a full-page episode chooser uses a short-lived tab session entry containing the originating episode coordinates and numeric player selection; it expires after 15 seconds and clears when consumed. `scripting` and `webNavigation` locate and connect the player inside the current TheCalm tab.

The IMDb show ID, season, and episode are sent to IntroDB for timestamps. Starting in v0.1.6, a show title derived from the URL is also sent to IntroDB’s metadata search when the series cannot otherwise be identified. The full TheCalm/player address and its query tokens are not included in those lookups. While casting, the selected display receives the captured tab and supported tab audio. While Discord sharing is active, Discord desktop receives the activity for your profile. Optional permissions are requested from the popup. Uninstalling the extension removes its local data. Remove the Windows helper separately. See the [privacy policy](docs/store/PRIVACY.md).
