/* global chrome */
"use strict";

function setupSharing(view, request, prettyTitle, formatTime) {
  const $ = id => document.getElementById(id);
  const paneNames = ["tv", "discord"];
  const tvAccess = { permissions: ["nativeMessaging", "tabCapture", "offscreen"] };
  let tvReady = false, helperReady = false, reopen = false;
  const checkAccess = Promise.all([
    chrome.permissions.contains(tvAccess).then(granted => { tvReady = granted; }),
    chrome.permissions.contains({ permissions: ["nativeMessaging"] }).then(granted => { helperReady = granted; }),
  ]).catch(() => {});
  const errors = {
    helper: "Windows helper unavailable. Run Install.cmd from the CalmSkip Windows package, then reopen this popup.",
    missing: "The browser couldn’t find the Windows helper. Run Install.cmd from the extracted folder and try again.",
    blocked: "The browser blocked this copy of CalmSkip. Check the installed extension ID and the browser’s native messaging policy.",
    launch: "Windows couldn’t start the helper. Check that its folder is still in place, then run Install.cmd again.",
    closed: "The Windows helper closed unexpectedly. Try again and check for a helper update if this continues.",
    protocol: "The Windows helper sent an unreadable response. Install the matching helper release and try again.",
    connection: "The browser couldn’t open the temporary connection tab. Reopen CalmSkip on the episode and try again.",
    capture: "The browser couldn’t capture this tab. Click CalmSkip in the toolbar on your episode and try again. Protected video may be unavailable.",
    invoke: "Click the CalmSkip toolbar icon on this episode, then start AirPlay again.",
    audio: "Tab audio could not start. Restart playback and try again.",
    codec: "This browser needs an H.264 video encoder. Update Brave or Chrome and check hardware acceleration.",
    overload: "The TV connection fell behind. Check your Wi-Fi and try again.",
    empty: "No AirPlay displays found. Turn on AirPlay on your TV and connect both devices to the same local network.",
    discovery: "Couldn’t search for AirPlay displays. Check the helper and local network.",
    expired: "The TV list expired. Find TVs again.",
    sender: "Check that CalmSkipAirPlay.exe is beside the Windows helper.",
    pairing: "Couldn’t connect. Check the AirPlay code, TV settings and Wi-Fi, then try again.",
    media: "The TV stopped accepting this stream. Try casting again.",
    disconnected: "AirPlay disconnected. Playback stays on this PC.",
    timeout: "Connection timed out. Try again.",
    app: "Discord couldn’t connect to CalmSkip. Restart Discord desktop and check for a CalmSkip update.",
    rejected: "Discord declined this activity. Restart Discord desktop and try again.",
    discord: "Open the Discord desktop app on this PC and try again.",
    player: "Start the episode and connect its player before sharing.",
    idle: "Sharing stopped after inactivity. Resume playback and share again.",
    invalid: "The helper could not process this request. Check for a matching helper version.",
  };
  let open = "", status = null, timer, busy = false, lastList, pollPlayerAt = 0;
  let generation = 0, issue = "";
  $("helper-id").textContent = chrome.runtime.id;
  $("helper-unpacked").hidden = chrome.runtime.id === "ffikdfibljniiabnkgpihdpdhheammlo";

  function panel(name) {
    open = name;
    $("share-pane").hidden = !open;
    for (const item of paneNames) {
      $(item + "-tab").setAttribute("aria-expanded", String(open === item));
      $(item + "-pane").hidden = open !== item;
    }
    if (open !== "tv") $("tv-code").value = "";
    issue = "";
    render();
    refresh();
  }

  function setMessage(id, text, error) {
    const node = $(id);
    if (node.textContent !== text) node.textContent = text;
    node.classList.toggle("error", Boolean(error));
  }

  function render() {
    const ctx = view.response?.context;
    const t = status?.cast, d = status?.discord;
    const disabled = view.private || !ctx || !status || busy;
    const elsewhere = t && t.tabId !== view.tabId;
    const where = view.private ? "Sharing is disabled in private windows." : !ctx ? "Open a TheCalm episode to start." : "";
    const tvError = (open === "tv" && issue) || errors[status?.errors.cast];
    const discordError = (open === "discord" && issue) || errors[status?.errors.discord];
    $("tv-badge").textContent = t ? (t.phase === "casting" ? "Live" : t.phase === "pin" ? "PIN" : "…") : "Off";
    $("discord-badge").textContent = d ? ({ playing: "Live", paused: "Paused", buffering: "Wait" }[d.phase] || "On") : "Off";
    $("tv-badge").classList.toggle("active", Boolean(t));
    $("discord-badge").classList.toggle("active", Boolean(d));
    if (!open) return;
    const kind = open === "tv" ? "cast" : "discord";
    if (["helper", "missing", "blocked", "launch", "closed", "protocol"].includes(status?.errors[kind])) $("helper-info").open = true;
    const connection = $("connection-note");
    const linked = status?.[kind]?.linked;
    connection.hidden = Boolean(where || (!linked && (helperReady || status?.[kind])));
    connection.textContent = linked ? "Keep the CalmSkip connection tab open for this session. It closes when you stop." :
      "Your browser may open a temporary CalmSkip tab for the first connection.";
    if (open === "tv") {
      const phase = t?.phase;
      const found = phase === "found" && !elsewhere;
      $("tv-selection").hidden = !found;
      if (found && JSON.stringify(t.names) !== lastList) {
        lastList = JSON.stringify(t.names);
        $("tv-list").replaceChildren(...t.names.map((name, i) => new Option(name, String(i))));
      }
      $("tv-pair").hidden = phase !== "pin" || elsewhere;
      if ($("tv-pair").hidden) $("tv-code").value = "";
      $("tv-find").hidden = Boolean(t && !found) || reopen;
      $("tv-find").textContent = found ? "Rescan" : tvReady ? "Find TVs" : "Enable AirPlay";
      $("tv-find").disabled = disabled;
      $("tv-start").hidden = !found;
      $("tv-start").disabled = disabled;
      $("tv-stop").hidden = !t;
      $("tv-stop").textContent = phase === "casting" ? "Stop casting" : "Cancel";
      $("tv-submit").disabled = disabled;
      $("tv-about").hidden = Boolean(t && !found);
      const labels = {
        finding: "Searching your local network…",
        found: "Only choose a TV you recognize. Casting stops when you leave this series.",
        connecting: "Connecting to " + t?.name + "…",
        pin: "Pairing with " + t?.name + ". Your code won’t be saved by CalmSkip.",
        preparing: "Starting this tab on " + t?.name + "…",
        casting: "Casting to " + t?.name + (t?.audio ? " with tab audio." : ". Audio stays on this PC."),
      };
      const hint = elsewhere ? "An AirPlay session is open in another tab." : t ? labels[phase] : where ||
        (tvReady ? "Requires the CalmSkip Windows helper." : "Allow tab capture and access to the Windows helper. Casting starts only after you choose a TV.");
      setMessage("tv-message", reopen ? "AirPlay enabled. Close this popup, then click CalmSkip in the toolbar on your episode and choose AirPlay → Find TVs." : tvError || hint, !reopen && tvError);
      return;
    }
    const preview = ctx && view.player?.videoFound && (!d || d.tabId === view.tabId);
    $("discord-preview").hidden = !preview;
    if (preview) {
      const p = view.player;
      const episode = d || ctx;
      const number = "S" + String(episode.season).padStart(2, "0") + "E" + String(episode.episode).padStart(2, "0");
      const title = "Watching " + prettyTitle(episode.slug);
      $("discord-episode").textContent = title.length > 128 ? title.slice(0, 125).trimEnd() + "..." : title;
      $("discord-position").max = p.duration || 1;
      $("discord-position").value = p.currentTime || 0;
      const phase = d?.phase === "paused" ? "Paused · " : d?.phase === "buffering" ? "Buffering · " : "";
      $("discord-time").textContent = number + " · " + phase + formatTime(p.currentTime) + " / " + formatTime(p.duration);
    }
    $("discord-start").hidden = Boolean(d);
    $("discord-stop").hidden = !d;
    $("discord-start").disabled = disabled || !view.player?.videoFound;
    const labels = {
      connecting: "Connecting to Discord desktop…",
      waiting: "Connected. Start playback to share progress.",
      playing: "Sharing on Discord. Visibility follows your Discord activity settings.",
      paused: "Showing the paused position for up to two minutes.",
      buffering: "Buffering. The Discord timer is paused.",
    };
    const hint = d ? (d.tabId === view.tabId ? labels[d.phase] : "Sharing " + prettyTitle(d.slug) + " from another tab.") :
      where || (!view.player?.videoFound ? "Start playback or connect the embedded player first." : "Requires Discord desktop and the CalmSkip Windows helper.");
    setMessage("discord-message", discordError || hint, discordError);
  }

  function schedule() {
    clearTimeout(timer);
    if (!busy && (status?.cast || status?.discord || (open === "discord" && view.onSite))) {
      timer = setTimeout(refresh, status?.cast && status.cast.phase !== "casting" ? 500 : 1500);
    }
  }

  async function refresh() {
    if (busy) return;
    const seq = ++generation;
    try {
      await checkAccess;
      const result = await request("GET_SHARING");
      if (seq !== generation) return;
      status = result;
      if (!open && status.cast?.phase === "pin") return panel("tv");
      if (open === "discord" && view.onSite && Date.now() >= pollPlayerAt) {
        pollPlayerAt = Date.now() + 1500;
        const response = await chrome.tabs.sendMessage(view.tabId, { type: "GET_PLAYER_STATUS" }, { frameId: 0 });
        if (seq !== generation) return;
        if (response?.player) view.player = response.player;
      }
    } catch { if (seq === generation) issue = "Reopen CalmSkip to refresh the connection."; }
    if (seq === generation) { render(); schedule(); }
  }

  async function run(type, fields = {}, permissions) {
    if (busy && !type.startsWith("STOP_")) return;
    const seq = ++generation;
    clearTimeout(timer);
    busy = true;
    issue = "";
    try {
      // Request access directly on the popup gesture. Never ask on page load.
      if (permissions && !await chrome.permissions.request({ permissions })) {
        issue = "Access declined. Nothing was shared.";
        return;
      }
      if (permissions) helperReady = true;
      // Chromium grants capture for a specific tab on toolbar invocation,
      // and only if tabCapture was already granted at that moment.
      if (type === "ENABLE_AIRPLAY") { reopen = true; return; }
      if (seq !== generation) return;
      const ctx = view.response?.context;
      const show = ctx && { slug: ctx.slug, season: ctx.season, episode: ctx.episode };
      const next = await request(type, { show, ...fields });
      if (seq !== generation) return;
      status = next;
    } catch (err) { if (seq === generation) issue = err.message || "Unable to connect."; }
    finally {
      if (seq === generation) {
        busy = false;
        render();
        schedule();
      }
    }
  }

  for (const name of paneNames) $(name + "-tab").addEventListener("click", () => panel(open === name ? "" : name));
  $("tv-find").addEventListener("click", () => tvReady ? run("FIND_TVS") : run("ENABLE_AIRPLAY", {}, tvAccess.permissions));
  $("tv-start").addEventListener("click", () => run("CAST_TAB", { index: Number($("tv-list").value) }));
  $("tv-stop").addEventListener("click", () => run("STOP_CAST"));
  $("tv-pair").addEventListener("submit", event => {
    event.preventDefault();
    const code = $("tv-code").value;
    $("tv-code").value = "";
    run("PAIR_TV", { code });
  });
  $("discord-start").addEventListener("click", () =>
    run("SHARE_DISCORD", {}, helperReady ? null : ["nativeMessaging"]));
  $("discord-stop").addEventListener("click", () => run("STOP_DISCORD"));
  return { render, refresh };
}
