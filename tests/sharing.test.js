"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: flush } = require("node:timers/promises");
const { createBackgroundRuntime } = require("../extension/background");
const Core = require("../extension/shared");
const { commands, createSharing, discordApplicationId } = require("../extension/sharing");

const url = "https://thecalm.site/shows/prison-break/season-1/episode-18?pl=2&token=private";
const show = Core.parseEpisodeUrl(url);
const client = "1584788920166785047";
const base = { hasVideo: true, visible: true, paused: false, currentTime: 111.5, duration: 2600, rate: 1,
  mediaReady: true, episodeKey: "prison-break:1:18:tt0455275", playerURL: "https://secret.example/", label: "private" };

function event() {
  const list = [];
  return { addListener(fn) { list.push(fn); }, fire(...args) { for (const fn of list) fn(...args); } };
}
function port(name, sender) {
  return { onMessage: event(), onDisconnect: event(), name, sender, sent: [], stopped: false,
    postMessage(message) { this.sent.push(message); },
    disconnect() { this.stopped = true; },
    async receive(message) { this.onMessage.fire(message); await flush(); },
  };
}
function fixture() {
  const data = { settingsSchemaVersion: 2 }, ports = [], capture = [], notices = [];
  const state = { allowed: true, visible: true, selected: 0 };
  const tab = { id: 10, url, active: true };
  const popup = { id: "calm", url: "chrome-extension://calm/popup.html" };
  const sender = (frameId = 0) => ({ id: popup.id, frameId, tab: { ...tab }, url: frameId ? "https://embed.test/f" : tab.url });
  const api = {
    runtime: { id: "calm", getURL: s => "chrome-extension://calm/" + s, onMessage: event(), onConnect: event(),
      connectNative(name) { assert.equal(name, "com.quietfoxlabs.calmskip"); const p = port(name); ports.push(p); return p; } },
    storage: { local: {
      async get(keys) { return Object.fromEntries([keys].flat().filter(k => Object.hasOwn(data, k)).map(k => [k, data[k]])); },
      async set(values) { Object.assign(data, values); },
      async remove(key) { delete data[key]; },
    } },
    tabs: {
      onUpdated: event(), onRemoved: event(),
      async get(id) { return id === tab.id ? { ...tab } : { id, url: "https://elsewhere.example/", active: true }; },
      async sendMessage(id, m) { notices.push(m); return { activeFrameId: state.selected, isActive: state.selected === m.frameId }; },
    },
    permissions: { async contains() { return state.allowed; }, onRemoved: event() },
    webNavigation: { onBeforeNavigate: event(), onCommitted: event(), onHistoryStateUpdated: event() },
    tabCapture: { async getMediaStreamId({ targetTabId }) { capture.push(["capture", targetTabId]); return "private-stream-id"; } },
    offscreen: {
      async hasDocument() { return false; }, async createDocument(info) { capture.push(["open", info.url]); },
      async closeDocument() { capture.push(["close"]); },
    },
  };
  const runtime = createBackgroundRuntime(api, async () => { throw new Error("No lookup expected"); },
    { players: { async isVisibleFrame() { return state.visible; } } });
  runtime.install();
  const action = (type, extras = {}, from = popup) => runtime.dispatch({ type, tabId: tab.id, show, ...extras }, from);
  const get = () => action("GET_SHARING");
  const report = (overrides = {}, frame = 0) => action("REPORT_STATUS", { playback: { ...base, ...overrides } }, sender(frame));
  const openDiscord = async () => {
    assert.equal((await action("SHARE_DISCORD")).discord.phase, "connecting");
    const p = ports.at(-1);
    await p.receive({ type: "ready" });
    return p;
  };
  const openTV = async () => {
    assert.equal((await action("FIND_TVS")).cast.phase, "finding");
    const p = ports.at(-1);
    await p.receive({ type: "devices", names: ["Bedroom", "Lab TV"] });
    return p;
  };
  return { action, get, report, openDiscord, openTV, data, notices, state, tab, api, capture, ports, sender };
}

test("an ordinary episode and even granted content frames cannot issue sharing commands", async () => {
  const h = fixture();
  await h.report();
  for (const type of commands) {
    for (const id of [0, 7]) {
      const result = await h.action(type, { appId: client }, h.sender(id));
      assert.equal(result.ok, false);
      assert.match(result.error, /popup/);
    }
  }
  assert.equal(h.ports.length, 0);
  assert.deepEqual(h.capture, []);
  assert.deepEqual(h.data, { settingsSchemaVersion: 2 });
});

test("private, unrelated, inactive, stale or unpermitted tabs may not start either session", async () => {
  for (const bad of [{ incognito: true }, { active: false }, { url: "https://example.org" },
    { url: url.replace("episode-18", "episode-19") }, { url: "https://thecalm.site/" }]) {
    const h = fixture();
    Object.assign(h.tab, bad);
    assert.equal((await h.action("FIND_TVS")).ok, false);
    assert.equal((await h.action("SHARE_DISCORD", { appId: client })).ok, false);
    assert.equal(h.ports.length, 0);
  }
  const h = fixture();
  h.state.allowed = false;
  assert.equal((await h.action("FIND_TVS")).ok, false);
  assert.equal((await h.action("SHARE_DISCORD", { appId: client })).ok, false);
  assert.equal(h.ports.length, 0);
});

test("a clean installation connects via the official CalmSkip ID without asking the user for credentials", async () => {
  const h = fixture();
  assert.equal(discordApplicationId, client);
  assert.match(client, /^[1-9]\d{16,19}$/);
  assert.ok(BigInt(client) <= 18446744073709551615n);
  await h.action("SHARE_DISCORD");
  const p = h.ports[0];
  assert.deepEqual(p.sent, [{ type: "discord", appId: client }]);
  await h.report();
  assert.equal(p.sent.length, 1);
  await p.receive({ type: "error", code: "app", data: "discard" });
  assert.equal((await h.get()).errors.discord, "app");
  await h.openDiscord();
  assert.equal(h.notices.at(-1).type, "REPORT_NOW");
  assert.deepEqual(h.data, { settingsSchemaVersion: 2 });
});

test("neither an old preview's saved ID nor a popup field can override the public application", async () => {
  const h = fixture();
  h.data.discordApplicationId = "123456789012345678";
  assert.equal((await h.get()).appId, undefined);
  await h.action("SHARE_DISCORD", { appId: "213456789012345678", token: "ignored" });
  const p = h.ports[0];
  assert.deepEqual(p.sent, [{ type: "discord", appId: client }]);
  await p.receive({ type: "ready" });
  assert.equal(h.data.discordApplicationId, "123456789012345678");
  assert.equal(commands.has("FORGET_DISCORD"), false);
});

test("only a verified playing source can publish and untrusted metadata is never sent", async () => {
  const h = fixture(), p = await h.openDiscord();
  for (const input of [{ paused: true }, { visible: false }, { seeking: true }, { hasVideo: false }, { mediaReady: false },
    { duration: null }, { currentTime: Infinity }, { rate: 0 }, { ended: true }, { episodeKey: "stale" }]) await h.report(input);
  await h.report({}, 5);
  assert.equal(p.sent.length, 1);
  await h.report({ rate: 1.5 });
  assert.deepEqual(p.sent.at(-1), { type: "progress", playback: { ...show, phase: "playing", position: 111.5, duration: 2600, rate: 1.5 } });
  assert.equal((await h.get()).discord.phase, "waiting");
  await p.receive({ type: "presence", phase: "playing" });
  assert.equal((await h.get()).discord.phase, "playing");
  await h.report({ paused: true });
  assert.equal(p.sent.at(-1).playback.phase, "paused");
  await h.report({ buffering: true });
  assert.equal(p.sent.at(-1).playback.phase, "buffering");
  await h.report({ ended: true });
  assert.deepEqual(p.sent.at(-1), { type: "clear" });
  assert.deepEqual(h.data, { settingsSchemaVersion: 2 });
  await h.action("STOP_DISCORD");
  await h.report();
  assert.deepEqual(p.sent.at(-1), { type: "stop" });
});

test("a hidden or revoked embedded frame promptly clears its own presence", async () => {
  const h = fixture(), p = await h.openDiscord();
  h.state.selected = 8;
  await h.report({}, 8);
  assert.equal(p.sent.at(-1).type, "progress");
  h.state.visible = false;
  await h.report({}, 8);
  assert.equal(p.sent.at(-1).type, "clear");
  h.state.visible = true;
  await h.report({}, 8);
  h.state.allowed = false;
  await h.report({}, 8);
  assert.equal(p.sent.at(-1).type, "clear");
  h.api.permissions.onRemoved.fire({ origins: ["https://embed.test/*"] });
  assert.equal((await h.get()).discord, null);
});

test("Discord follows a real episode change and ignores the previous source and other tabs", async () => {
  const h = fixture(), p = await h.openDiscord();
  await h.report();
  h.api.tabs.onRemoved.fire(12);
  h.tab.url = url.replace("episode-18", "episode-19");
  h.api.tabs.onUpdated.fire(10, { url: h.tab.url });
  assert.equal(p.sent.at(-1).type, "clear");
  await h.report();
  assert.equal(p.sent.at(-1).type, "clear");
  await h.report({ episodeKey: "prison-break:1:19:tt0455275" });
  assert.equal(p.sent.at(-1).playback.episode, 19);
  assert.equal((await h.get()).discord.episode, 19, "popup preview follows the active episode");
  h.api.webNavigation.onHistoryStateUpdated.fire({ tabId: 10, frameId: 0, url: url.replace("prison-break", "other") });
  assert.equal(p.sent.at(-1).type, "stop");
  assert.equal((await h.get()).discord, null);
});

test("late frame checks cannot lose embedded playback or restore a revoked episode", async () => {
  const h = fixture();
  const worker = createSharing(h.api, Core);
  worker.install();
  await worker.handle({ type: "SHARE_DISCORD", tabId: 10, show });
  const p = h.ports[0];
  await p.receive({ type: "ready" });
  let resolve;
  h.api.tabs.get = () => new Promise(done => { resolve = done; });
  const update = () => worker.playback(h.tab, show, { ...base, frameId: 8 }, { activeFrameId: 8, isActive: true });
  const first = update();
  await worker.playback(h.tab, show, { ...base, hasVideo: false, frameId: 0 }, { activeFrameId: 8, isActive: false });
  resolve(h.tab);
  await first;
  assert.equal(p.sent.at(-1).type, "progress");
  const late = update();
  worker.revoke(10, 8);
  resolve(h.tab);
  await late;
  assert.equal(p.sent.at(-1).type, "clear");
  const stale = update();
  h.api.webNavigation.onBeforeNavigate.fire({ tabId: 10, frameId: 0, url: url.replace("episode-18", "episode-19") });
  resolve(h.tab);
  await stale;
  assert.equal(p.sent.at(-1).type, "clear");
});

test("a stop cancels a pending permission check and a late native event cannot restart sharing", async () => {
  const h = fixture();
  let done;
  h.api.permissions.contains = () => new Promise(resolve => { done = resolve; });
  const waiting = h.action("FIND_TVS");
  await h.action("STOP_CAST");
  done(true);
  await waiting;
  assert.equal(h.ports.length, 0);
  h.api.permissions.contains = async () => true;
  const p = await h.openTV();
  await h.action("CAST_TAB", { index: 1 });
  await h.action("STOP_CAST");
  await p.receive({ type: "ready", width: 1280, height: 720, audio: true });
  assert.deepEqual(h.capture, []);
});

test("AirPlay requires a current receiver choice and successful pairing before capture", async () => {
  const h = fixture(), p = await h.openTV();
  for (const index of [-1, 2, 0.5, "1", "https://example.org"]) assert.equal((await h.action("CAST_TAB", { index })).ok, false);
  assert.deepEqual(p.sent, [{ type: "discover" }]);
  await h.action("CAST_TAB", { index: 1, url: "ignored", address: "elsewhere" });
  assert.deepEqual(p.sent.at(-1), { type: "cast", index: 1 });
  await p.receive({ type: "pin" });
  assert.equal((await h.action("PAIR_TV", { code: "123\n4" })).ok, false);
  await h.action("PAIR_TV", { code: "1234" });
  assert.deepEqual(h.capture, []);
  assert.ok(!JSON.stringify(await h.get()).includes("1234"));
  assert.ok(!JSON.stringify(h.data).includes("1234"));
  await p.receive({ type: "ready", width: 1920, height: 1080, audio: true });
  assert.equal((await h.get()).cast.phase, "preparing");
  const imposter = port("calmskip-tab", h.sender());
  h.api.runtime.onConnect.fire(imposter);
  assert.equal(imposter.stopped, true);
  const source = port("calmskip-tab", { id: "calm", url: h.api.runtime.getURL("cast.html") });
  h.api.runtime.onConnect.fire(source);
  await flush();
  assert.deepEqual(h.capture, [["open", "cast.html"], ["capture", 10]]);
  assert.deepEqual(source.sent[0], { type: "start", streamId: "private-stream-id", width: 1920, height: 1080, audio: true });
  await source.receive({ type: "video", data: "YWJj", at: 12345678, url: "ignored" });
  assert.deepEqual(p.sent.at(-1), { type: "video", data: "YWJj", at: 12345678 });
  await p.receive({ type: "drain" });
  assert.equal((await h.get()).cast.phase, "casting");
  h.api.webNavigation.onBeforeNavigate.fire({ tabId: 10, frameId: 4, url: "https://player.test" });
  assert.equal(source.stopped, false);
  h.api.webNavigation.onBeforeNavigate.fire({ tabId: 10, frameId: 0, url: "https://example.org/" });
  await flush();
  assert.equal(source.stopped, true);
  assert.deepEqual(h.capture.at(-1), ["close"]);
  assert.equal((await h.get()).cast, null);
  assert.equal(p.sent.at(-1).type, "stop");
});

test("no receiver, broken native port, permission loss and closed tab are recoverable", async () => {
  const h = fixture();
  await h.action("FIND_TVS");
  await h.ports[0].receive({ type: "devices", names: [] });
  assert.equal((await h.get()).errors.cast, "empty");
  const p = await h.openTV();
  p.onDisconnect.fire();
  assert.equal((await h.get()).errors.cast, "helper");
  await h.openTV();
  await h.openDiscord();
  h.api.permissions.onRemoved.fire({ permissions: ["tabCapture"] });
  assert.equal((await h.get()).cast, null);
  assert.ok((await h.get()).discord);
  h.api.tabs.onRemoved.fire(10);
  assert.equal((await h.get()).discord, null);
});

function justGranted() {
  const h = fixture(), tabs = [], activations = [];
  delete h.api.runtime.connectNative;
  h.tab.windowId = 42;
  h.api.tabs.create = async spec => { tabs.push(spec); return { id: tabs.length + 90 }; };
  h.api.tabs.update = async (id, props) => activations.push({ id, ...props });
  const connect = async (kind, id, fields = {}) => {
    const link = port("calmskip-link", { id: "calm", url: h.api.runtime.getURL("connection.html#" + kind),
      frameId: 0, tab: { id }, ...fields });
    h.api.runtime.onConnect.fire(link);
    await flush();
    return link;
  };
  return { ...h, tabs, activations, connect };
}

test("a fresh native grant opens an inactive connection only for an authorized popup start", async () => {
  const h = justGranted();
  assert.equal((await h.get()).discord, null);
  assert.equal((await h.connect("discord", 91)).stopped, true);
  assert.equal((await h.action("SHARE_DISCORD", {}, h.sender(0))).ok, false);
  h.state.allowed = false;
  assert.equal((await h.action("SHARE_DISCORD")).ok, false);
  assert.equal(h.tabs.length, 0);
  h.state.allowed = true;
  assert.equal((await h.action("SHARE_DISCORD")).discord.linked, true);
  assert.deepEqual(h.tabs, [{ active: false, windowId: 42, openerTabId: 10, url: "chrome-extension://calm/connection.html#discord" }]);
  for (const fields of [{ id: "other" }, { frameId: 5 }, { tab: { id: 93 } }, { url }, { tab: { id: 91, incognito: true } }]) {
    const fake = await h.connect("discord", 91, fields);
    assert.equal(fake.stopped, true);
    assert.deepEqual(fake.sent, []);
  }
  const link = await h.connect("discord", 91);
  assert.deepEqual(link.sent, [{type:"discord", appId: client}]);
  assert.equal((await h.connect("discord", 91)).stopped, true);
  await link.receive({type:"ready"});
  await h.report();
  assert.equal(link.sent.at(-1).playback.episode, 18);
  await link.receive({type:"return-to-player"});
  assert.deepEqual(h.activations, [{id:10,active:true}]);
  await link.receive({type:"end-link"});
  assert.equal(link.sent.at(-1).type, "stop");
  assert.equal((await h.get()).discord, null);
  assert.equal((await h.connect("discord", 91)).stopped, true);
});

test("a late connection cannot resurrect a stopped session or start on a different series", async () => {
  for (const action of ["stop", "navigate", "revoked", "private"]) {
    const h = justGranted();
    await h.action("SHARE_DISCORD");
    if (action === "stop") await h.action("STOP_DISCORD");
    if (action === "navigate") h.tab.url = url.replace("prison-break", "another-series");
    if (action === "revoked") h.state.allowed = false;
    if (action === "private") h.tab.incognito = true;
    const link = await h.connect("discord", 91);
    assert.equal(link.stopped, true);
    assert.deepEqual(link.sent, []);
    assert.equal((await h.get()).discord, null);
  }
});

test("the temporary AirPlay and Discord connections are bound to their own tabs", async () => {
  const h = justGranted();
  await h.action("FIND_TVS");
  await h.action("SHARE_DISCORD");
  assert.equal((await h.connect("cast", 92)).stopped, true);
  const t = await h.connect("cast", 91), d = await h.connect("discord", 92);
  assert.deepEqual(t.sent, [{type:"discover"}]);
  assert.deepEqual(d.sent, [{type:"discord",appId:client}]);
  await d.receive({type:"ready"});
  await t.receive({type:"devices",names:["Lab TV"]});
  assert.equal((await h.get()).cast.phase, "found");
  t.onDisconnect.fire();
  assert.equal((await h.get()).cast, null);
  assert.equal((await h.get()).discord.phase, "waiting");
  h.api.permissions.onRemoved.fire({ permissions: ["nativeMessaging"] });
  assert.equal(d.sent.at(-1).type, "stop");
  assert.equal((await h.get()).discord, null);
});

test("native errors explain setup failures without exposing browser paths", async () => {
  for (const [message, code] of [["Specified native messaging host not found.", "missing"],
    ["Access to the specified native messaging host is forbidden.", "blocked"],
    ["Failed to start native messaging host.", "launch"], ["Native host has exited.", "closed"],
    ["Error when communicating with the native messaging host.", "protocol"]]) {
    const h = fixture();
    await h.action("SHARE_DISCORD");
    h.api.runtime.lastError = { message: message + " /local/path" };
    h.ports[0].onDisconnect.fire();
    assert.equal((await h.get()).errors.discord, code);
    assert.ok(!JSON.stringify(await h.get()).includes("/local/path"));
  }
  const h = justGranted();
  h.api.tabs.create = async () => { throw new Error("/local/path"); };
  await h.action("SHARE_DISCORD");
  await flush();
  assert.equal((await h.get()).errors.discord, "connection");
});
