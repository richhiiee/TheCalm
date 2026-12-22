# CalmSkip privacy policy

CalmSkip 0.2.2 · December 22, 2026

CalmSkip is an independent browser extension for skipping supported recaps and intros and advancing at credits on thecalm.site. This policy covers the extension and its optional Windows helper. TheCalm, IntroDB, Discord, the receiving display, the browser and the Chrome Web Store operate under their own policies.

## Information used to make skipping work

CalmSkip processes the current TheCalm episode's URL, show metadata, IMDb series ID, season and episode numbers, episode links, and embedded player addresses. It reads player visibility, video duration, playback position, play/pause state, and related media events to find the player and decide when to skip. It reads your choices in the extension, such as enabled features, connected player hosts, and an IMDb mapping or timestamp response you enter.

CalmSkip uses this information to operate playback and any sharing you start. The extension does not build or transmit a general browsing history, inspect unrelated pages for content, or log keystrokes or private messages.

## Requests to other websites

**IntroDB** — CalmSkip sends the IMDb series ID, season number, and episode number to `https://api.introdb.app` to request community timestamps. These identifiers reveal which episode's timings are being requested. Requests do not include your TheCalm cookies, login details, full page or player URLs, video/audio, or a stored viewing history. They omit cookies and the page referrer. Like other HTTPS services, IntroDB can receive normal network information, such as the requesting IP address. CalmSkip does not control IntroDB's server logs or retention. Information about the service is available at [introdb.app](https://introdb.app).

**Automatic series identification (v0.1.6 and later)** — When the page does not identify the series and no saved mapping exists, CalmSkip can also send the show title derived from its URL to IntroDB’s metadata search endpoint. This request omits cookies and the page referrer, and does not include the full TheCalm/player URL or its query tokens. Only an unambiguous exact TV-series match is used automatically. Otherwise the user can select the intended series. Version 0.1.5 does not perform this additional title lookup.

**TheCalm** — To find the real next-episode link, CalmSkip can request a same-origin show or season page on TheCalm. The browser may attach your existing TheCalm session cookies to that normal same-origin request. The extension does not read those cookies or send them to IntroDB or the developer. Following an episode or starting its player causes the website's normal navigation and playback requests.

CalmSkip has no developer-operated data collection server. It contains no advertising or analytics service. The developer does not receive your episode requests, player information, or extension settings through the extension.

## Optional sharing on Windows

Both features start off. You choose each one separately in the popup for a regular TheCalm episode tab. The local helper runs on demand. You can close the popup and keep sharing. Sharing follows episode changes within that series in that tab. Use **Stop casting** or **Stop sharing** at any time. Closing the tab or leaving the series ends the session. A full-page episode chooser also ends it.

**AirPlay.** Enabling AirPlay allows the browser to capture the selected tab and use the Windows helper. Find TVs searches the local network for displays. The helper processes nearby receiver names, local IP addresses and device identifiers on this PC to list and connect to displays. Only the display names go to the popup. Discovery does not request GPS coordinates or send the device list to the developer, IntroDB or Discord. After you choose a display and start casting, your TV receives the entire visible tab, including player controls, captions, overlays and any other information shown on that page. It receives tab audio when supported. The helper does not capture your desktop, other tabs, camera or microphone. CalmSkip does not record the stream. Use a display you recognize on a network you trust.

The code or AirPlay password you enter goes to the local sender for pairing. CalmSkip does not save the entered code. The sender can store a pairing record in Windows Credential Manager under doubletake. Removing the extension or unregistering the helper leaves that record in place. You can remove the matching pairing in Credential Manager. Check that it belongs to the intended receiver before removing it.

**Discord Rich Presence.** The popup previews the show and playback position locally. When you choose Share on Discord, the extension supplies CalmSkip’s built-in public application ID and the active player’s series identifier, season, episode, playback state, position, duration and playback rate to the helper. The helper sends the title, episode number, progress, timing information and the name of the shared CalmSkip icon to Discord desktop over a local connection. Each viewer uses their own Discord session. The developer does not receive their viewing activity. Discord may show the activity to other people according to your activity settings and [Discord’s privacy policy](https://discord.com/privacy). No media, page links, player addresses, cookies, login credentials or AirPlay codes go to Discord.

CalmSkip clears the activity when playback ends and stops sharing after about two minutes paused or buffering. A prolonged loss of playback updates also ends sharing. The clear request is best effort if the client disconnects. Discord controls how quickly other people see updates and how it retains or displays activity. No Discord password, client secret or bot token is needed.

## Information kept on your device

- **Sharing settings.** All installations use CalmSkip’s public Discord Application ID. No account credentials or custom app IDs are stored for sharing. Any old ID saved by the 0.2.0 preview is ignored. Active sharing sessions and your TV selection are temporary. The helper registration stays in your Windows account until you run Uninstall.cmd. The pairing record is separate.

- **Preferences and show mappings** — Feature switches and any saved show-to-IMDb mappings remain in the browser's local extension storage until changed or removed.
- **Timestamp cache** — Up to 100 episode timing records are kept locally. Successful results can be reused for 24 hours. Missing results are cached for 15 minutes. Expired records are removed during subsequent cache writes. Failed network requests are not stored as missing data.
- **Automatic show matches (v0.1.6 and later)** — Up to 100 series-identification results are cached locally. Successful matches can be reused for 24 hours. Ambiguous or unmatched titles are cached for 15 minutes. Failed searches are not cached. This cache is separate from explicit show mappings, which remain until changed or removed.
- **Player associations** — Browser-session extension storage holds frame/document identifiers and hashes of verified iframe source addresses so an already connected player can reconnect after the extension worker restarts. Raw iframe URLs and their query parameters are not persisted in these records.
- **Next-episode continuation** — When the website opens a separate episode list, the current tab's TheCalm session storage can briefly hold the originating show, season, episode, numeric player selection, and creation time. This record is valid for 15 seconds and is cleared when consumed or when the extension completes or rejects the continuation. It contains no login details or full player address.
- **Current playback and Undo** — The current player status and Undo position are held in memory for the active page/extension session, rather than saved as a viewing log.

The extension does not use Chrome Sync to upload these records. Browser permissions for connected hosts are managed by the browser.

## Permissions and your choices

CalmSkip needs access to TheCalm episode pages and the IntroDB API. Embedded video players can use different HTTPS hosts, so additional host access is optional and requested for the specific player host you choose with Connect player. This does not grant automatic access to every HTTPS website.

The optional nativeMessaging permission connects to the Windows helper. If the browser needs a fresh connection after you grant access, CalmSkip opens a temporary extension tab in the background for that feature. The tab relays the same data described above to the helper on this PC. It closes when you stop. Closing it yourself stops that session. Opening the connection page by itself cannot start sharing. Only AirPlay also asks for tabCapture and offscreen to process the chosen tab in a hidden extension document. You can turn automatic actions off, disable individual skip types, undo a seek, cancel next episode, or revoke a connected host's access in your browser's extension settings. Removing CalmSkip removes its local extension data through the browser's uninstall process. TheCalm page session storage is controlled separately by the browser and can also be cleared with that site's data.

## Limited use and sharing

CalmSkip uses the information described here only to operate playback and sharing features that you use. It does not sell user data, use it for advertising or credit decisions, or transfer it for unrelated purposes. The recipients are described above.

## Contact and updates

The source and support information are available at [the CalmSkip 0.2.2 release](https://github.com/richhiiee/TheCalm/releases/tag/calmskip-v0.2.2). Privacy questions can be raised through the [project's issue tracker](https://github.com/richhiiee/TheCalm/issues). Issues are public. Keep pairing codes, passwords, cookies, payment details, private messages and private player links out of them.

This copy is included with the extension so you can check the policy for your installed build.
