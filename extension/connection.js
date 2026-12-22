/* global chrome, CalmSharing */
// A new extension page sees a fresh grant immediately. It can relay data only
// on a port that the worker accepted for this specific, user-initiated session.
(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const discord = location.hash === "#discord";
  const worker = chrome.runtime.connect({ name: "calmskip-link" });
  let helper, closing = false, accepted = false, lastMessage = Date.now();

  function notify(message) {
    lastMessage = Date.now();
    try { worker.postMessage(message); } catch { finish(); }
  }

  function finish(closeTab = true) {
    if (closing) return;
    closing = true;
    clearInterval(heartbeat);
    if (helper) {
      try { helper.postMessage({ type: "stop" }); } catch { /* Host already closed. */ }
      helper.disconnect();
    }
    worker.disconnect();
    $("title").textContent = "No active connection";
    $("about").textContent = "You can close this tab. To start a new session, open CalmSkip on an episode.";
    $("actions").hidden = true;
    $("state").textContent = "";
    if (accepted && closeTab) window.close();
  }

  // A viewer may take up to two minutes to enter a pairing code. Chrome can
  // suspend a worker with an idle extension port after 30 seconds.
  const heartbeat = setInterval(() => {
    if (accepted && !closing && Date.now() - lastMessage >= 18000) notify({ type: "link-active" });
  }, 20000);

  function error(message) {
    notify({ type: "error", code: CalmSharing.nativeError(message || "") });
  }

  function connect() {
    accepted = true;
    document.title = discord ? "Discord · CalmSkip" : "AirPlay · CalmSkip";
    $("title").textContent = discord ? "Discord Rich Presence" : "AirPlay connection";
    $("about").textContent = "Your browser needs this tab for the first connection to the Windows helper. " +
      "Keep it open in the background. Closing it stops " + (discord ? "sharing on Discord." : "AirPlay.");
    $("actions").hidden = false;
    $("stop").textContent = discord ? "Stop sharing" : "Stop AirPlay";
    $("state").textContent = "Connecting…";
    helper = chrome.runtime.connectNative(CalmSharing.nativeHost);
    helper.onMessage.addListener(msg => {
      if (msg?.type === "presence") $("state").textContent = msg.phase === "playing" ? "Sharing on Discord" :
        msg.phase === "paused" ? "Paused" : msg.phase === "buffering" ? "Buffering" : "Waiting for playback";
      if (msg?.type === "devices") $("state").textContent = "Choose a TV in the CalmSkip popup.";
      if (msg?.type === "pin") $("state").textContent = "Enter the TV code in the CalmSkip popup.";
      if (msg?.type === "ready") $("state").textContent = discord ? "Discord connected" : "AirPlay connected";
      notify(msg);
    });
    helper.onDisconnect.addListener(() => {
      const message = chrome.runtime.lastError?.message;
      helper = null;
      if (!closing) error(message);
    });
  }

  worker.onMessage.addListener(message => {
    if (closing) return;
    if (message?.type === "stop") return finish();
    if (!accepted && (discord ? message?.type !== "discord" || message.appId !== CalmSharing.discordApplicationId :
        location.hash !== "#cast" || message?.type !== "discover")) return finish();
    try {
      if (!accepted) connect();
      helper.postMessage(message);
    } catch (err) { error(err.message); }
  });
  worker.onDisconnect.addListener(() => { void chrome.runtime.lastError; finish(); });
  window.addEventListener("pagehide", () => finish(false), { once: true });
  $("back").addEventListener("click", () => notify({ type: "return-to-player" }));
  $("stop").addEventListener("click", () => notify({ type: "end-link" }));
})();
