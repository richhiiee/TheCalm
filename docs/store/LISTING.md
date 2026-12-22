# CalmSkip — Chrome Web Store listing

Listing copy for CalmSkip 0.2.2 and its optional Windows helper.

## Name

CalmSkip

## Short description

Skip intros and recaps on TheCalm. Optionally cast to Apple TV or share your progress on Discord with the Windows helper.

## Detailed description

CalmSkip helps you control episode playback on thecalm.site. Skip recaps and intros, undo a skip or move to the next episode when the credits begin.

Watch at your own pace

• Skip supported recaps and intros automatically, or switch to manual buttons.
• Undo a skip or cancel the three-second next-episode countdown.
• Choose which of the three actions run and keep your selected player across episodes.
• Let CalmSkip identify the series, choose a match or correct it yourself.

Open an episode, start playback and click CalmSkip. If the video is embedded on another website, select its host and use Connect player to grant access to that host. CalmSkip reconnects to players you have already approved within TheCalm episode tabs.

New in 0.2.2

• AirPlay mirrors the whole selected tab, including controls, captions, overlays and supported audio, to an Apple TV or compatible display on your network. Your browser still controls playback. Some protected videos and audio formats may not work.
• Discord Rich Presence can show “Watching Prison Break” in the member list and the season, episode and playback progress on your profile. The title follows the show you choose. Review the preview before sharing. Discord activity settings determine who can see it. The CalmSkip Discord app is built in.

Both features are off by default. Start each separately from an episode in a regular browser window. A temporary CalmSkip tab may keep the first connection open. Closing that tab stops the feature. Use Stop casting or Stop sharing at any time. Sharing follows the series in that tab and ends when you leave it or close the tab.

AirPlay and Discord require the separate, unsigned Windows x64 helper. Expand Windows helper setup in CalmSkip for the download and instructions, or visit https://github.com/richhiiee/TheCalm/releases/tag/calmskip-v0.2.2

Skipping works without the helper. Coverage and accuracy depend on IntroDB community timestamps and the video edit. An episode without usable timing data keeps playing normally. Advancing at credits can skip a post-credit scene.

CalmSkip reads the current episode and player to control playback. It sends the IMDb series ID, season and episode to IntroDB for timings. If the series cannot otherwise be identified, it can send the show title derived from the URL to IntroDB for a match. These requests omit cookies, page referrers and full page or player URLs. Preferences, show mappings and cached timings and matches stay on your device. See the privacy policy for sharing and pairing details.

Use your own TheCalm access. CalmSkip does not host, supply or download videos. It has no separate account, advertising or analytics. It is independent of TheCalm, IntroDB, Apple and Discord.

## Other listing fields

| Field | Value |
| --- | --- |
| Language | English |
| Category | Tools |
| Website | https://github.com/richhiiee/TheCalm/releases/tag/calmskip-v0.2.2 |
| Support | https://github.com/richhiiee/TheCalm/issues |
| Privacy policy | https://github.com/richhiiee/TheCalm/blob/calmskip-v0.2.2/docs/store/PRIVACY.md |
| Distribution visibility | Public |

Use the icon and real extension screenshots from the release asset folder. Screenshots should show the extension's actual UI; demonstration fixtures should be labeled as demonstrations. Do not use another service's logo or show artwork as the extension's identity.
