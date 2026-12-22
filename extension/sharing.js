/* The worker owns the two optional sessions. No content script can open a
 * native port, choose a receiver or supply a Discord activity string. */
((root) => {
  "use strict";
  const HOST = "com.quietfoxlabs.calmskip";
  // Public Discord application identity. This is shared by all installations.
  const discordApplicationId = "1584788920166785047";
  const commands = new Set(["GET_SHARING", "FIND_TVS", "CAST_TAB", "PAIR_TV", "STOP_CAST",
    "SHARE_DISCORD", "STOP_DISCORD"]);
  const appPattern = /^[1-9]\d{16,19}$/;
  const same = (a, b) => a && b && a.slug === b.slug && a.season === b.season && a.episode === b.episode;
  const supportedErrors = new Set(["app", "discord", "idle", "rejected", "discovery", "expired", "sender",
    "pairing", "media", "timeout", "disconnected", "invalid", "missing", "blocked", "launch", "closed", "protocol"]);

  // Only return stable codes. A browser error may contain a local path.
  function nativeError(message) {
    if (/not found|not registered/i.test(message)) return "missing";
    if (/forbidden|not allowed|denied|blocked/i.test(message)) return "blocked";
    if (/start|launch/i.test(message)) return "launch";
    if (/exited|closed/i.test(message)) return "closed";
    if (/communicating|protocol/i.test(message)) return "protocol";
    return "helper";
  }

  function createSharing(api, Core) {
    const sessions = { cast: null, discord: null };
    const errors = { cast: "", discord: "" };
    let closeCapture = Promise.resolve();
    const requested = { cast: 0, discord: 0 };

    const current = s => sessions[s.kind] === s;
    const parse = url => Core.parseEpisodeUrl(url);
    const permission = kind => kind === "cast" ? ["nativeMessaging", "tabCapture", "offscreen"] : ["nativeMessaging"];

    function badge() {
      const tv = sessions.cast, discord = sessions.discord;
      const text = tv?.phase === "casting" ? "TV" : discord ? "ON" : "";
      api.action?.setBadgeText({ text }).catch(() => {});
      if (text) api.action?.setBadgeBackgroundColor({ color: "#13665d" }).catch(() => {});
    }

    function stop(kind, reason = "") {
      const s = sessions[kind];
      sessions[kind] = null;
      errors[kind] = reason;
      if (!s) return;
      clearTimeout(s.timer);
      if (s.source) s.source.disconnect();
      if (s.opening) {
        closeCapture = s.opening.catch(() => {}).then(() => api.offscreen.closeDocument()).catch(() => {});
      }
      // Give the host time to clear Discord and release its sender on exit.
      if (s.port) {
        try {
          s.port.postMessage({ type: "stop" });
          const fallback = setTimeout(() => s.port.disconnect(), 2500);
          fallback.unref?.();
          s.port.onDisconnect.addListener(() => clearTimeout(fallback));
        } catch { /* Already disconnected. */ }
      }
      badge();
    }

    function post(s, msg) {
      if (!current(s)) return;
      try { s.port.postMessage(msg); }
      catch { stop(s.kind, "helper"); }
    }

    function snapshot() {
      const d = sessions.discord, t = sessions.cast;
      return {
        ok: true,
        discord: d ? { phase: d.phase, tabId: d.tabId, linked: Boolean(d.link), ...d.show } : null,
        cast: t ? { phase: t.phase, tabId: t.tabId, linked: Boolean(t.link), names: t.names, name: t.name, audio: t.audio } : null,
        errors: { ...errors },
      };
    }

    async function verify(tabId, kind, expected, requireActive = true) {
      if (!await api.permissions.contains({ permissions: permission(kind) })) throw new Error("Allow access from the CalmSkip popup first.");
      const tab = await api.tabs.get(tabId);
      const show = parse(tab.url);
      if (!show || !same(show, expected) || tab.incognito || (requireActive && !tab.active)) {
        throw new Error("Reopen CalmSkip on the episode you want to share in a regular window.");
      }
      return show;
    }

    function scheduleTimeout(s, ms) {
      clearTimeout(s.timer);
      s.timer = setTimeout(() => { if (current(s)) stop(s.kind, "timeout"); }, ms);
      s.timer.unref?.();
    }

    async function openCapture(s, msg) {
      if (![msg.width, msg.height].every(n => Number.isInteger(n) && n >= 16 && n % 2 === 0) ||
          msg.width > 1920 || msg.height > 1080) throw new Error("Invalid receiver size");
      s.phase = "preparing";
      s.size = { width: msg.width, height: msg.height };
      s.audio = msg.audio === true;
      scheduleTimeout(s, 13000);
      await closeCapture;
      await verify(s.tabId, "cast", s.show);
      if (!current(s)) return;
      if (await api.offscreen.hasDocument()) await api.offscreen.closeDocument();
      if (!current(s)) return;
      s.opening = api.offscreen.createDocument({
        url: "cast.html", reasons: ["USER_MEDIA"],
        justification: "Stream only the selected TheCalm tab and its audio to the AirPlay display you chose.",
      });
      await s.opening;
    }

    async function attachSource(s, port) {
      await verify(s.tabId, "cast", s.show);
      if (!current(s)) return;
      const id = await api.tabCapture.getMediaStreamId({ targetTabId: s.tabId });
      await verify(s.tabId, "cast", s.show);
      if (current(s)) port.postMessage({ type: "start", streamId: id, ...s.size, audio: s.audio });
    }

    function sourceConnected(port) {
      if (port.name !== "calmskip-tab") return;
      const s = sessions.cast;
      if (!s || s.phase !== "preparing" || s.source || port.sender?.id !== api.runtime.id ||
          port.sender.url !== api.runtime.getURL("cast.html") || port.sender.tab) {
        port.disconnect();
        return;
      }
      s.source = port;
      port.onDisconnect.addListener(() => { if (current(s)) stop("cast", "capture"); });
      port.onMessage.addListener(msg => {
        if (!current(s)) return;
        if (msg?.type === "error") {
          stop("cast", ["codec", "capture", "overload", "audio"].includes(msg.code) ? msg.code : "capture");
        } else if (msg?.type === "video" || (msg?.type === "audio" && s.audio)) {
          if (typeof msg.data !== "string" || msg.data.length > 2800000 || !Number.isSafeInteger(msg.at)) return stop("cast", "media");
          post(s, { type: msg.type, data: msg.data, at: msg.at });
          if (msg.type === "video") s.videoSent = true;
        }
      });
      attachSource(s, port).catch(error => {
        if (current(s)) stop("cast", /invoked|activeTab/i.test(error.message) ? "invoke" : "capture");
      });
    }

    async function fromNative(s, msg) {
      if (!current(s)) return;
      if (msg?.type === "error") return stop(s.kind, supportedErrors.has(msg.code) ? msg.code : "helper");
      if (s.kind === "discord") {
        if (msg?.type === "ready" && s.phase === "connecting") {
          clearTimeout(s.timer);
          await verify(s.tabId, "discord", s.show, false);
          if (!current(s)) return;
          s.phase = "waiting";
          if (current(s)) await api.tabs.sendMessage(s.tabId, { type: "REPORT_NOW" });
        } else if (msg?.type === "presence" && ["waiting", "playing", "paused", "buffering"].includes(msg.phase)) {
          s.phase = msg.phase;
        }
        return;
      }
      if (msg?.type === "devices" && s.phase === "finding" && Array.isArray(msg.names)) {
        s.names = msg.names.slice(0, 32).map(n => typeof n === "string" ? n.slice(0, 80) : "AirPlay display");
        if (!s.names.length) return stop("cast", "empty");
        s.phase = "found";
        scheduleTimeout(s, 90000);
      } else if (msg?.type === "pin" && s.phase === "connecting") {
        s.phase = "pin";
        scheduleTimeout(s, 120000);
      } else if (msg?.type === "ready" && s.phase === "connecting") {
        await openCapture(s, msg);
      } else if (msg?.type === "drain" && s.source) {
        if (s.videoSent && s.phase === "preparing") {
          s.phase = "casting";
          clearTimeout(s.timer);
          badge();
        }
        s.source.postMessage({ type: "drain" });
      }
    }

    function attach(s, port) {
      const { kind } = s;
      s.port = port;
      port.onDisconnect.addListener(() => {
        const message = api.runtime.lastError?.message || "";
        if (current(s)) stop(kind, s.link ? "" : nativeError(message));
      });
      port.onMessage.addListener(msg => {
        if (!current(s)) return;
        if (s.link && msg?.type === "end-link") return stop(kind);
        if (s.link && msg?.type === "return-to-player") {
          verify(s.tabId, kind, s.show, false).then(() => {
            if (current(s)) return api.tabs.update(s.tabId, { active: true });
          }).catch(() => { if (current(s)) stop(kind); });
          return;
        }
        fromNative(s, msg).catch(() => { if (current(s)) stop(kind, kind === "cast" ? "capture" : "player"); });
      });
      post(s, kind === "cast" ? { type: "discover" } : { type: "discord", appId: discordApplicationId });
    }

    // Some Chromium workers see the new permission in permissions.contains()
    // while their already-bound runtime object still lacks connectNative.
    // Only that first session needs a fresh, extension-owned connection tab.
    async function openLink(s) {
      const tab = await api.tabs.get(s.tabId);
      if (!current(s)) return;
      return api.tabs.create({ url: api.runtime.getURL("connection.html#" + s.kind),
        active: false, openerTabId: s.tabId, windowId: tab.windowId });
    }

    async function linkConnected(port) {
      const sender = port.sender;
      const s = [sessions.discord, sessions.cast].find(item => item?.link &&
        sender?.url === api.runtime.getURL("connection.html#" + item.kind));
      if (!s || s.port || sender.id !== api.runtime.id || !Number.isInteger(sender.tab?.id) ||
          sender.tab.incognito || sender.frameId !== 0) return port.disconnect();
      try {
        const target = await s.link;
        if (sender.tab.id !== target?.id) return port.disconnect();
        await verify(s.tabId, s.kind, s.show);
        if (!current(s) || s.port) return port.disconnect();
        attach(s, port);
      } catch {
        port.disconnect();
        if (current(s) && !s.port) stop(s.kind, "player");
      }
    }

    function start(kind, tabId, show) {
      if (sessions[kind]) throw new Error("Stop the current session before starting another.");
      const s = { kind, tabId, show, names: [], phase: kind === "cast" ? "finding" : "connecting" };
      sessions[kind] = s;
      errors[kind] = "";
      scheduleTimeout(s, 15000);
      if (typeof api.runtime.connectNative === "function") {
        try { attach(s, api.runtime.connectNative(HOST)); }
        catch (err) { stop(kind, nativeError(err.message)); }
      } else if (api.tabs.create) {
        s.link = openLink(s);
        s.link.catch(() => { if (current(s)) stop(kind, "connection"); });
      } else stop(kind, "helper");
      badge();
    }

    async function handle(msg) {
      if (msg.type === "GET_SHARING") return snapshot();
      const kind = msg.type.endsWith("DISCORD") ? "discord" : "cast";
      const action = ++requested[kind];
      if (msg.type === "STOP_DISCORD") {
        stop("discord");
      } else if (msg.type === "STOP_CAST") {
        stop("cast");
      } else {
        const show = await verify(msg.tabId, kind, msg.show);
        if (action !== requested[kind]) return snapshot();
        if (kind === "discord") {
          if (!appPattern.test(discordApplicationId) || BigInt(discordApplicationId) > 18446744073709551615n) {
            throw new Error("This CalmSkip build is missing its Discord configuration. Install a complete release.");
          }
          start(kind, msg.tabId, show);
        } else if (msg.type === "FIND_TVS") {
          if (sessions.cast?.phase === "found") stop("cast");
          start(kind, msg.tabId, show);
        } else {
          const s = sessions.cast;
          if (!s || s.tabId !== msg.tabId || !same(s.show, show)) throw new Error("Find your TV again on the current episode.");
          if (msg.type === "CAST_TAB" && s.phase === "found" && Number.isInteger(msg.index) && s.names[msg.index]) {
            s.name = s.names[msg.index];
            s.phase = "connecting";
            scheduleTimeout(s, 40000);
            post(s, { type: "cast", index: msg.index });
          } else if (msg.type === "PAIR_TV" && s.phase === "pin" && typeof msg.code === "string" && /^[^\r\n\0]{1,128}$/.test(msg.code)) {
            s.phase = "connecting";
            scheduleTimeout(s, 40000);
            post(s, { type: "pin", code: msg.code });
          } else throw new Error("Choose a TV or enter the code shown on your TV.");
        }
      }
      return snapshot();
    }

    function clearPresence(s) {
      s.sequence = (s.sequence || 0) + 1;
      s.pendingFrame = undefined;
      if (!s?.sent) return;
      s.sent = false;
      s.phase = "waiting";
      post(s, { type: "clear" });
    }

    async function playback(tab, context, record, selection) {
      const s = sessions.discord;
      if (!s || s.tabId !== tab.id || s.phase === "connecting" || tab.incognito || !same(s.show, context)) return;
      if (!selection?.isActive || selection.activeFrameId !== record.frameId || !record.visible || !record.hasVideo ||
          !record.mediaReady || record.ended || record.currentTime >= record.duration) {
        if (record.frameId === s.pendingFrame || (record.frameId === s.frameId && s.pendingFrame === undefined)) clearPresence(s);
        return;
      }
      const seq = s.sequence = (s.sequence || 0) + 1;
      s.pendingFrame = record.frameId;
      const latest = await api.tabs.get(tab.id).catch(() => null);
      if (!current(s) || seq !== s.sequence) return;
      s.pendingFrame = undefined;
      if (!latest || !same(s.show, context) || !same(parse(latest.url), context)) return;
      if (record.seeking || !Number.isFinite(record.duration) || record.duration <= 60 || record.duration > 86400 ||
          !Number.isFinite(record.currentTime) || record.currentTime < 0 || !Number.isFinite(record.rate) || record.rate < 0.0625 || record.rate > 16) return;
      const phase = record.paused ? "paused" : record.buffering ? "buffering" : "playing";
      if (phase !== "playing" && !s.sent) return;
      s.sent = true;
      s.frameId = record.frameId;
      post(s, { type: "progress", playback: {
        slug: context.slug, season: context.season, episode: context.episode, phase,
        position: record.currentTime, duration: record.duration, rate: record.rate,
      } });
    }

    function revoke(tabId, frameId) {
      const s = sessions.discord;
      if (s?.tabId === tabId && (s.frameId === frameId || s.pendingFrame === frameId)) clearPresence(s);
    }

    function navigate(tabId, url) {
      for (const s of Object.values(sessions)) {
        if (s?.tabId !== tabId) continue;
        const next = parse(url);
        if (!next || s.show.slug !== next.slug) { stop(s.kind); continue; }
        if (same(next, s.show)) continue;
        if (s.kind === "cast" && s.phase !== "casting") { stop("cast"); continue; }
        if (s.kind === "discord") clearPresence(s);
        s.show = next;
      }
    }

    function install() {
      api.runtime.onConnect?.addListener(port => {
        if (port.name === "calmskip-link") return linkConnected(port);
        sourceConnected(port);
      });
      api.tabs.onRemoved?.addListener(id => navigate(id, ""));
      api.tabs.onUpdated?.addListener((id, info) => { if (info.url) navigate(id, info.url); });
      for (const ev of ["onBeforeNavigate", "onCommitted", "onHistoryStateUpdated"]) {
        api.webNavigation?.[ev]?.addListener(({ tabId, frameId, url }) => {
          if (frameId === 0) navigate(tabId, url);
        });
      }
      api.permissions?.onRemoved?.addListener(({ permissions = [], origins = [] }) => {
        if (permission("cast").some(p => permissions.includes(p))) stop("cast");
        if (permissions.includes("nativeMessaging") || origins.length) stop("discord");
      });
    }

    return { handle, install, playback, revoke };
  }

  const sharing = { commands, createSharing, discordApplicationId, nativeHost: HOST, nativeError };
  if (typeof module === "object" && module.exports) module.exports = sharing;
  root.CalmSharing = sharing;
})(globalThis);
