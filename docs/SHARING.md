# CalmSkip on Windows

CalmSkip 0.2.2 supports opt-in AirPlay and Discord Rich Presence to TheCalm episode tabs. The built-in playback controls still run on their own. Neither feature starts on installation or when a new episode tab opens.

## Chrome Web Store setup

1. Check that [CalmSkip](https://chromewebstore.google.com/detail/calmskip/ffikdfibljniiabnkgpihdpdhheammlo) is at version 0.2.2 or later in Chrome or Brave on Windows x64. Skipping works without any extra software.
2. From [the release page](https://github.com/richhiiee/TheCalm/releases/tag/calmskip-v0.2.2), download **CalmSkip-0.2.2-Windows-Helper.zip**. The binaries are unsigned. Verify the SHA-256 digest against the release page or [build from source](#build-and-test). Extract the entire ZIP to a folder you will keep.
3. If replacing a helper, stop sharing and run **Uninstall.cmd** in the old folder first. Run **Windows helper → Install.cmd** from the new folder and press Enter. This registers the helper for your Windows account, exclusively for the published extension. To cancel the prompt, type **cancel**.
4. Reopen CalmSkip on a playing episode in a regular window. Connect the embedded player if prompted. Choose **AirPlay** or **Discord** when you want to share. An offline guide is included in **Start here.html**.

## Development builds

For an unpacked development copy, use the combined Windows ZIP built from source. Extract everything together into a permanent folder. Open **Start here.html** for the offline guide.

**Updating the 0.2.0 preview?** Stop both sharing sessions. Run **Uninstall.cmd** from the old helper folder before registering the new one. Disable the old unpacked copy. If an earlier preview saved a custom Discord ID, this version ignores it.

1. Run **Windows helper → Install.cmd**. Check the detected extension path and press Enter. This registers the helper for your Windows account. You can type **cancel** to exit without making changes.
2. Open `brave://extensions` or `chrome://extensions`. Disable any earlier copy of CalmSkip, enable **Developer mode**, choose **Load unpacked** and select the sibling **extension** folder. Pin CalmSkip to your toolbar. A new unpacked copy has separate preferences and player grants from the store copy.
3. Reload the TheCalm episode in a regular window, start playback, and choose **Connect player** for the appropriate embedded host if prompted. To prevent sharing in a private context, both features are disabled on incognito tabs.

The helper is an on-demand [native messaging host](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging). There is no startup job, local web server or background tray application. The two registration entries point to the manifest alongside the helper. The development installer’s allowed origins are the published CalmSkip ID and the detected unpacked folder's ID. If you installed the extension elsewhere, expand **Windows helper setup** in the popup and use the 32-letter extension ID in Install.cmd. The browser extension ID is only needed for a custom unpacked directory.

## Watch on Apple TV

Turn on AirPlay on the Apple TV or compatible mirroring display. Use the same local network as your PC. Avoid guest Wi-Fi that isolates devices.

1. Click the CalmSkip **toolbar icon** while on the episode. Select **AirPlay → Enable AirPlay** and approve the optional permissions. Close the popup and click the toolbar icon again. This second invocation lets the browser authorize [capture of the selected tab](https://developer.chrome.com/docs/extensions/reference/api/tabCapture) after the new permission takes effect.
2. Choose **AirPlay → Find TVs**. Choose a display you recognize. Click **Cast this tab** and enter the on-screen PIN or configured AirPlay password when prompted. Reopen the popup if you closed it during pairing.
3. Control playback from the PC. Fullscreen the video for the best fit. Use **Stop casting** to return playback audio to the PC.

This mirrors the entire tab, including on-page controls, captions, notifications and overlays. The visible area is fitted into H.264 video at up to 1920 × 1080 and 30 frames per second. Tab audio goes to the display when negotiated. This build uses ALAC. An audio-only device, an AAC-ELD-only receiver or a network that blocks local discovery may not work. The browser must have an H.264 encoder. Protected media may appear blank. No player URL or login credentials are supplied to the display. Use only media you are allowed to mirror.

![AirPlay popup with synthetic playback](store/assets/screenshot-03-airplay.png)

## Show progress on Discord

CalmSkip already includes its Discord application. You only need the Windows helper and your usual Discord desktop session. You do not need a developer account, bot invite or token.

1. Open Discord desktop. Start an episode and choose **CalmSkip → Discord**.
2. Review the show, episode and progress. Choose **Share on Discord** and allow the helper connection if prompted.
3. Check your Discord activity privacy settings to control who can see your activity. **Stop sharing** clears it.

The Discord member list can show **Watching Prison Break**. The expanded activity shows the CalmSkip app, **S01E18 · 12:34 / 43:59** and a running timer. Some Discord views add their own activity label. Use the 0.2.2 Windows helper for this wording. The series name comes from the TheCalm episode slug. Timing information comes from the active player, independently of IntroDB coverage. Normal updates arrive about every 15 seconds. Seeks, speed changes, skips and pauses also trigger updates. The helper combines rapid changes and sends progress updates at least five seconds apart. Pausing or buffering removes the running clock. Sharing ends after about two minutes paused or buffering. The helper also stops after prolonged loss of updates. Discord can take time to reflect changes.

![Discord popup with synthetic playback](store/assets/screenshot-04-discord.png)

## Session and privacy controls

**First connection.** After you allow the helper, some browsers need a temporary CalmSkip tab to start the connection. The episode stays in front. Leave the connection tab open while using that feature. Choose **Back to episode** to return to the player. Closing the connection tab ends that session. If you use both features, each can have its own connection tab. These tabs close automatically when the sessions end.

Each feature has one active session per extension instance. Both can run together. A session stays on its original tab while you browse in another. It can follow the next episode of the same series in that tab. Closing the popup does not stop sharing. Closing the tab, leaving that series, visiting a full-page episode chooser or losing required access ends the affected session. Reopen the popup to stop manually. Disabling automatic skips only changes the skip controls.

AirPlay asks for native messaging, tab capture and an offscreen document. Discord asks only for native messaging. Neither needs a desktop, camera or microphone capture grant. The helper uses Discord's local [SET_ACTIVITY RPC](https://docs.discord.com/developers/topics/rpc#set_activity). Review the [privacy policy](store/PRIVACY.md) before sharing.

If the helper is unavailable, check that you extracted the ZIP and left the folder in place. To move or remove it, stop both features and run **Windows helper → Uninstall.cmd** in the old location first. The browser extension and its settings are independent. The AirPlay sender can keep paired device records under **doubletake** in Windows Credential Manager. You can remove the relevant record there separately.

## Build and test

Use Git, Windows PowerShell 5.1 or PowerShell 7, Windows tar, Go 1.26 or newer for windows/amd64, Node 20 or newer and Python 3. The tests also need a local Chromium browser with extension support. The following commands run from the checkout root.

```powershell
npm.cmd ci --no-audit --no-fund
$env:CHROMIUM_PATH = "$env:ProgramFiles\BraveSoftware\Brave-Browser\Application\brave.exe"
$env:CALM_SKIP_PWSH = "powershell.exe"
npm.cmd test
npm.cmd run test:browser
npm.cmd run test:dev-sync
.\native\build.ps1 -Tests
npm.cmd run test:windows
npm.cmd run package:windows
```

The Windows build pins [doubletake v0.7.0](https://github.com/omarroth/doubletake/tree/v0.7.0), checks the revision, and exports a fresh source tree. Use `-Doubletake PATH` for an existing clone at that revision. The sender changes are limited to discovery, passing the pairing prompt to the popup and accepting tab media over standard input. The source archive, notices and license files ship beside the separate sender executable. The local test receiver stays outside the bundle.

The Windows integration tests use a fresh browser profile, a toolbar-grant test flag, random per-user test host registrations, a private Discord test pipe, synthetic pages and a loopback display. They exercise the packaged extension and launchers. The automated checks cover both a returning user and a worker that has not picked up a new helper permission. They do not contact a physical TV or the viewer’s Discord session.

To check an actual browser prompt, set `$env:CALMSKIP_INTERACTIVE_GRANT = "1"` and run `node --test --test-name-pattern="First grant" tests/windows.test.js`. Approve the prompt in the temporary **CalmSkip first-use QA** window. The test checks which path the worker used, verifies playback and closes the test profile. Clear the environment variable after testing.

## Shared Discord identity

Every copy uses the public application ID `1584788920166785047` in `extension/sharing.js`. The icon in General Information and the Rich Presence art asset named `calmskip` use the same [1024-pixel artwork](store/assets/icon-1024.png). The helper references that asset with `large_image`. An individual viewer's Discord account controls their own presence. The shared ID has no login authority. Keep tokens, OAuth secrets and private credentials out of both packages.

The build checks the numeric ID before packaging. Automated tests verify that a previous custom ID, a message from a page, a popup override or the preview's old packaging environment variable cannot override CalmSkip's identity. To re-export the icon only, run `node scripts/export-icons.js --discord-only`.

The browser-only artifact is `dist/thecalm-skip.zip`. The `-Windows-Helper.zip` package contains the store installer and guide. The separate `-Windows.zip` combines the unpacked extension with its development helper and guide. Only the browser ZIP belongs in an extension listing. When editing the policy, run `node scripts/privacy.js` to refresh the bundled static page. See the [store preparation notes](CHROME_WEB_STORE.md) for separate release checks.
