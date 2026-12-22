"use strict";
// Local Windows smoke test. Only a test copy gets pre-granted optional APIs,
// a popup driver and an isolated native messaging registration. No requests go
// to a real receiver, Discord, TheCalm or IntroDB.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const { spawn, execFileSync } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const { chromium } = require("playwright");
const episode = require("./fixtures/prison-break-s01e18.json");
const following = require("./fixtures/prison-break-s01e19.json");
const root = path.resolve(__dirname, "..");
const native = path.join(root, ".cache", "native");
const executable = process.env.CHROMIUM_PATH;
const interactiveGrant = process.env.CALMSKIP_INTERACTIVE_GRANT === "1";
const appId = "1584788920166785047";
const pageUrl = "https://thecalm.site/shows/prison-break/season-1/episode-18?private=must-not-leave";
const read = file => fs.readFileSync(file, "utf8");
const write = (file, value) => fs.writeFileSync(file, value);
const exec = (exe, args, cwd, input) => execFileSync(exe, args, { cwd, input, encoding: "utf8", windowsHide: true, timeout: 45000 });

async function until(check, name, ms = 12000) {
  const end = Date.now() + ms;
  let last;
  do {
    try { if (await check()) return; } catch (error) { last = error.message; }
    await delay(100);
  } while (Date.now() < end);
  throw new Error("Timed out waiting for " + name + (last ? " (" + last + ")" : ""));
}

function endpoint(server, messages) {
  server.on("connection", socket => {
    let pending = Buffer.alloc(0);
    socket.on("error", () => {});
    socket.on("data", chunk => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 8) {
        const op = pending.readUInt32LE(), n = pending.readUInt32LE(4);
        if (pending.length < 8 + n) break;
        const msg = JSON.parse(pending.subarray(8, 8 + n));
        messages.push(msg);
        pending = pending.subarray(8 + n);
        if (op === 0 || op === 1) {
          const data = Buffer.from(JSON.stringify(op === 0 ? { evt: "READY" } : { evt: null, cmd: msg.cmd, nonce: msg.nonce }));
          const header = Buffer.alloc(8);
          header.writeUInt32LE(1); header.writeUInt32LE(data.length, 4);
          socket.write(Buffer.concat([header, data]));
        }
      }
    });
  });
}

function unpackRelease(dir, store = false) {
  const staging = path.join(dir, "release");
  // Exercise the shared application in the release ZIP without changing
  // the developer's output directory or touching an installed copy.
  for (const file of ["extension", "scripts/package.js", "scripts/privacy.js", "docs/store/PRIVACY.md",
    "native/start.html", "native/package.py", "dist/Windows helper"]) {
    fs.cpSync(path.join(root, file), path.join(staging, file), { recursive: true });
  }
  execFileSync(process.execPath, ["scripts/package.js", "--windows"], {
    cwd: staging, windowsHide: true, timeout: 45000, env: { ...process.env, CALMSKIP_DISCORD_APP_ID: "123456789012345678" },
  });
  const version = JSON.parse(read(path.join(staging, "extension/manifest.json"))).version;
  const archive = path.join(staging, "dist", "CalmSkip-" + version + (store ? "-Windows-Helper.zip" : "-Windows.zip"));
  const args = ["-m", "zipfile", "-e", archive, dir];
  try { exec("py", ["-3", ...args], dir); }
  catch (err) { if (err.code !== "ENOENT") throw err; exec("python3", args, dir); }
  const start = read(path.join(dir, "Start here.html"));
  assert.doesNotMatch(start, /New Application|Developer Portal|Application ID/);
  assert.ok(start.includes("CalmSkip app is built in"));
  assert.doesNotMatch(start, /<!--(store|development)-->|\{\{VERSION\}\}/);
  for (const [, link] of start.matchAll(/(?:src|href)="([^"]+)"/g)) {
    if (!link.startsWith("https:")) assert.ok(fs.existsSync(path.join(dir, link)), link);
  }
  if (store) {
    assert.match(start, /Chrome Web Store/);
    assert.doesNotMatch(start, /Load unpacked|Developer mode|local preview|unpacked extension/i);
    assert.ok(!fs.existsSync(path.join(dir, "extension")));
    assert.ok(fs.existsSync(path.join(dir, "privacy.html")));
    assert.ok(start.includes("releases/tag/calmskip-v" + version));
    return;
  }
  const script = read(path.join(dir, "extension/sharing.js"));
  assert.ok(script.includes(appId));
  assert.equal(script, read(path.join(staging, "extension/sharing.js")).replaceAll("\r\n", "\n"));
  assert.doesNotMatch(read(path.join(dir, "extension/popup.html")), /discord-id|Developer Portal|Application ID/);
  assert.ok(!fs.existsSync(path.join(dir, "Windows helper/com.quietfoxlabs.calmskip.json")));
  assert.ok(!fs.existsSync(path.join(dir, "Windows helper/receiver.exe")));
}

function testCopy(dir, host, pipe, receiverPort, freshGrant) {
  unpackRelease(dir);
  const src = path.join(dir, "source"), ext = path.join(dir, "extension"), bin = path.join(dir, "Windows helper");
  fs.cpSync(path.join(root, "native/bridge"), src, { recursive: true });
  for (const cmd of ["Install.cmd", "Uninstall.cmd"]) {
    const file = read(path.join(bin, cmd));
    assert.match(file, /^@echo off\r\nsetlocal\r\n/);
    assert.ok(!file.includes("\\r\\n"));
  }
  function replace(file, marker, value) {
    const body = read(file);
    assert.ok(body.includes(marker), "test isolation marker missing in " + file);
    write(file, body.replace(marker, value));
  }
  replace(path.join(src, "discord.go"), "discord-ipc-%d", pipe + "-%d");
  replace(path.join(src, "airplay.go"), "devices, err := discover(ctx, path)",
    'devices, err := []receiver{{Name:"Lab TV",IP:"127.0.0.1",Port:' + receiverPort + ',ID:"02:00:00:11:22:33"}},error(nil)');
  replace(path.join(src, "airplay.go"), '"-cred-backend", "keyring"', '"-creds", "test-credentials.json"');
  // Inspect a single synthetic keyframe and the peak of the test tone at the
  // browser-to-host boundary. This instrumentation never ships in the helper.
  replace(path.join(src, "airplay.go"), "var header [13]byte", `
    if msg.Type=="video" {
      if _,err:=os.Stat("fixture.h264");os.IsNotExist(err){ _=os.WriteFile("fixture.h264",msg.Data,0600) }
    } else if msg.Type=="audio" {
      if _,err:=os.Stat("tone.ok");os.IsNotExist(err){
        for i:=0;i+1<len(msg.Data);i+=2 {
          if int16(binary.LittleEndian.Uint16(msg.Data[i:]))>32 { _=os.WriteFile("tone.ok",[]byte("ok"),0600); break }
        }
      }
    }
    var header [13]byte`);
  const bridge = path.join(bin, "CalmSkipBridge.exe");
  exec("go", ["build", "-mod=readonly", "-buildvcs=false", "-trimpath", "-ldflags", "-X main.hostName=" + host, "-o", bridge, "."], src);
  const manifestPath = path.join(ext, "manifest.json");
  const manifest = JSON.parse(read(manifestPath));
  if (interactiveGrant && freshGrant) {
    write(path.join(ext, "check.html"), '<!doctype html><title>CalmSkip first-use QA</title><h1>CalmSkip first-use QA</h1>' +
      '<p>Temporary profile with a synthetic episode and local test receiver.</p><button>Grant optional permissions</button><p id="result"></p><script src="check.js"></script>');
    write(path.join(ext, "check.js"), '(' + function () {
      document.querySelector("button").onclick = async () => {
        const ok = await chrome.permissions.request({ permissions: chrome.runtime.getManifest().optional_permissions });
        document.getElementById("result").textContent = ok ? "Granted" : "Declined";
      };
    }.toString() + ')()');
  } else {
    manifest.permissions.push(...manifest.optional_permissions);
    delete manifest.optional_permissions;
  }
  manifest.host_permissions.push("https://player.thecalm-fixture.test/*");
  write(manifestPath, JSON.stringify(manifest));
  replace(path.join(ext, "sharing.js"), "com.quietfoxlabs.calmskip", host);
  // A pre-granted test profile normally skips the first-use path. Recreate
  // the missing worker function seen immediately after a real Brave grant.
  if (freshGrant && !interactiveGrant) replace(path.join(ext, "sharing.js"), 'if (typeof api.runtime.connectNative === "function")', 'if (false)');
  replace(path.join(ext, "popup.html"), "</head>", '<script src="driver.js" defer></script></head>');
  write(path.join(ext, "driver.js"), '(' + function () {
    chrome.runtime.onMessage.addListener((msg, sender, respond) => {
      if (!msg.qa || sender.tab) return;
      if (msg.close) { respond({}); window.close(); return; }
      for (const [id, text] of Object.entries(msg.fill || {})) {
        const el = document.getElementById(id);
        el.value = text;
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }
      if (msg.click) document.getElementById(msg.click).click();
      respond({ text: document.body.innerText, tv: document.getElementById("tv-message").textContent,
        discord: document.getElementById("discord-message").textContent,
        tvPhase: document.getElementById("tv-badge").textContent,
        discordPhase: document.getElementById("discord-badge").textContent });
    });
  }.toString() + ')()');
  return { bridge, bin, ext };
}

function wav() {
  const rate = 8000, bytes = rate * 300;
  const data = Buffer.alloc(bytes + 44, 128);
  data.write("RIFF"); data.writeUInt32LE(bytes + 36, 4); data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate, 28);
  data.writeUInt16LE(1, 32); data.writeUInt16LE(8, 34);
  data.write("data", 36); data.writeUInt32LE(bytes, 40);
  for (let i = 0; i < bytes; i++) data[44 + i] += Math.round(3 * Math.sin(2 * Math.PI * 220 * i / rate));
  return data;
}

test("store helper allows only the published ID even with an unpacked copy nearby",
  { timeout: 45000, skip: process.platform !== "win32" }, async () => {
    const dir = fs.mkdtempSync(path.join(native, "store-"));
    const host = "com.quietfoxlabs.calmskip_qa_" + randomUUID().replaceAll("-", "");
    const bin = path.join(dir, "Windows helper");
    const exe = path.join(bin, "CalmSkipBridge.exe");
    const manifest = path.join(bin, host + ".json");
    const shell = path.join(process.env.SystemRoot, "System32", "cmd.exe");
    const install = input => exec(shell, ["/d", "/c", "Install.cmd"], bin, input);
    try {
      unpackRelease(dir, true);
      assert.match(read(path.join(bin, "Install.cmd")), /" install-store\r\n/);
      assert.match(install("cancel\r\n"), /Setup cancelled/);
      assert.ok(!fs.existsSync(path.join(bin, "com.quietfoxlabs.calmskip.json")));
      fs.mkdirSync(path.join(dir, "extension"));
      write(path.join(dir, "extension", "manifest.json"), '{"name":"CalmSkip"}');
      exec("go", ["build", "-mod=readonly", "-buildvcs=false", "-trimpath", "-ldflags",
        "-X main.hostName=" + host, "-o", exe, "."], path.join(root, "native/bridge"));
      assert.throws(() => install("a".repeat(32) + "\r\n"));
      assert.ok(!fs.existsSync(manifest));
      const output = install("\r\n");
      assert.match(output, /Helper registered/);
      assert.doesNotMatch(output, /Detected the unpacked/);
      const data = JSON.parse(read(manifest));
      assert.equal(data.name, host);
      assert.equal(data.path, exe);
      assert.deepEqual(data.allowed_origins, ["chrome-extension://ffikdfibljniiabnkgpihdpdhheammlo/"]);
      assert.match(exec(shell, ["/d", "/c", "Uninstall.cmd"], bin, "\r\n"), /unregistered/);
      assert.ok(!fs.existsSync(manifest));
    } finally {
      if (fs.existsSync(manifest)) exec(exe, ["uninstall"], bin);
      assert.equal(path.dirname(dir), native);
      await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 300 });
    }
  });

test("intact Windows ZIP loads with no sharing grants or capture, and cancellation leaves setup untouched",
  { timeout: 45000, skip: process.platform !== "win32" || !executable }, async () => {
    const dir = fs.mkdtempSync(path.join(native, "clean-"));
    let context;
    try {
      unpackRelease(dir);
      const bin = path.join(dir, "Windows helper");
      const shell = path.join(process.env.SystemRoot, "System32", "cmd.exe");
      const result = exec(shell, ["/d", "/c", "Install.cmd"], bin, "cancel\r\n");
      assert.match(result, /Setup cancelled/);
      assert.ok(!fs.existsSync(path.join(bin, "com.quietfoxlabs.calmskip.json")));
      const ext = path.join(dir, "extension");
      context = await chromium.launchPersistentContext("", {
        channel: "chromium", executablePath: executable, headless: true,
        args: ["--disable-extensions-except=" + ext, "--load-extension=" + ext, "--disable-background-networking"],
      });
      const worker = context.serviceWorkers().find(w => w.url().endsWith("/background.js")) ||
        await context.waitForEvent("serviceworker", { predicate: w => w.url().endsWith("/background.js"), timeout: 7000 });
      const state = await worker.evaluate(async () => ({
        permissions: await chrome.permissions.getAll(),
        optional: chrome.runtime.getManifest().optional_permissions,
        offscreen: await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] }),
        badge: await chrome.action.getBadgeText({}),
        login: await chrome.storage.local.get("discordApplicationId"),
      }));
      assert.deepEqual(state.optional.sort(), ["nativeMessaging", "offscreen", "tabCapture"]);
      for (const permission of state.optional) assert.ok(!state.permissions.permissions.includes(permission), permission);
      assert.deepEqual(state.offscreen, []);
      assert.equal(state.badge, "");
      assert.deepEqual(state.login, {});
      await worker.evaluate(() => chrome.action.openPopup());
      await until(async () => await worker.evaluate(async () =>
        (await chrome.runtime.getContexts({ contextTypes: ["POPUP"] })).some(c => c.documentUrl.endsWith("/popup.html"))),
      "unaltered popup");
      assert.deepEqual(await worker.evaluate(() => chrome.permissions.getAll()), state.permissions);
    } finally {
      if (context) await context.close();
      assert.equal(path.dirname(dir), native);
      await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 300 });
    }
  });

for (const freshGrant of [false, true]) test((freshGrant ? "First grant" : "Returning user") +
  " → Brave extension → Windows helper → isolated Discord pipe and AirPlay test receiver",
  { timeout: interactiveGrant ? 200000 : 100000, skip: process.platform !== "win32" || !executable }, async t => {
    const session = randomUUID().replaceAll("-", "");
    const dir = fs.mkdtempSync(path.join(native, "installed-"));
    const host = "com.quietfoxlabs.calmskip_qa_" + session, pipe = "calmskip-qa-" + session;
    const messages = [];
    const rpc = net.createServer();
    endpoint(rpc, messages);
    rpc.listen("\\\\.\\pipe\\" + pipe + "-0");
    await once(rpc, "listening");
    const rx = spawn(path.join(native, "receiver.exe"), ["-listen", "127.0.0.1:0", "-profile", "modern",
      "-device-id", "02:00:00:11:22:33", "-decode=false", "-auth", "pin", "-stats-interval", "1s"],
      { cwd: dir, windowsHide: true, env: { ...process.env, DOUBLETAKE_RECEIVER_CODE: "1234" } });
    let info = "", context, setup, ui, registered = false;
    rx.stdout.on("data", data => { info += data; });
    rx.stderr.on("data", data => { info += data; });
    try {
      await until(() => /listening on 127\.0\.0\.1:\d+/.test(info) || rx.exitCode !== null, "receiver readiness", 6000);
      const port = Number(info.match(/listening on 127\.0\.0\.1:(\d+)/)?.[1]);
      assert.ok(port > 0, "receiver startup failed " + info.slice(0, 300));
      setup = testCopy(dir, host, pipe, port, freshGrant);
      const { bin, ext } = setup;
      const registrationPath = path.join(bin, host + ".json");
      const shell = path.join(process.env.SystemRoot, "System32", "cmd.exe");
      assert.match(exec(shell, ["/d", "/c", "Install.cmd"], bin, "cancel\r\n"), /Setup cancelled/);
      assert.ok(!fs.existsSync(registrationPath));
      const installed = exec(shell, ["/d", "/c", "Install.cmd"], bin, "\r\n");
      registered = true;
      assert.match(installed, /Helper registered/);
      const registration = JSON.parse(read(registrationPath));
      const id = new URL(registration.allowed_origins[1]).host;
      assert.match(id, /^[a-p]{32}$/);
      context = await chromium.launchPersistentContext("", {
        channel: "chromium", executablePath: executable, headless: !(interactiveGrant && freshGrant),
        chromiumSandbox: true, ignoreDefaultArgs: ["--mute-audio"],
        args: ["--disable-extensions-except=" + ext, "--load-extension=" + ext, "--allowlisted-extension-id=" + id,
          "--disable-background-networking", "--autoplay-policy=no-user-gesture-required"],
      });
      const worker = context.serviceWorkers().find(w => w.url().endsWith("/background.js")) ||
        await context.waitForEvent("serviceworker", { predicate: w => w.url().endsWith("/background.js"), timeout: 7000 });
      assert.equal(new URL(worker.url()).host, id, "installer ID matches the loaded extension");
      let needsLink = freshGrant;
      if (interactiveGrant && freshGrant) {
        const grant = context.pages()[0] || await context.newPage();
        await grant.goto("chrome-extension://" + id + "/check.html");
        assert.equal(await worker.evaluate(() => chrome.permissions.contains({permissions:["nativeMessaging"]})), false);
        await grant.getByText("Grant optional permissions").click();
        await grant.locator("#result").filter({hasText:"Granted"}).waitFor({timeout:90000});
        assert.equal(await worker.evaluate(() => chrome.permissions.contains({permissions:["nativeMessaging"]})), true);
        needsLink = await worker.evaluate(() => typeof chrome.runtime.connectNative !== "function");
        t.diagnostic("Real runtime grant accepted. Connection tab required: " + needsLink);
        await grant.goto("about:blank");
      }
      await worker.evaluate(([raw, next]) => chrome.storage.local.set({ timingCache: {
        "tt0455275:1:18": { schema: 1, fetchedAt: Date.now(), expiresAt: Date.now() + 3600000, raw, source: "IntroDB" },
        "tt0455275:1:19": { schema: 1, fetchedAt: Date.now(), expiresAt: Date.now() + 3600000, raw: next, source: "IntroDB" },
      } }), [episode, following]);
      if (freshGrant) await worker.evaluate(() => {
        globalThis.qaLink = [];
        chrome.runtime.onConnect.addListener(port => {
          if (port.name === "calmskip-link") globalThis.qaLink.push([port.sender?.url,port.sender?.frameId,port.sender?.tab?.id,port.sender?.id]);
        });
      });
      const media = wav();
      const html = read(path.join(__dirname, "fixtures/episode.html")).replace("</body>",
        "<style>h1{animation:qa 1s linear infinite alternate}@keyframes qa{to{transform:translateX(125px)}}</style></body>");
      const embedded = html.replace(/<video .+<\/video>/,
        '<iframe id="movie-player" src="https://player.thecalm-fixture.test/embed?private=must-not-leave" width="720" height="480"></iframe>');
      await context.route("**/*", async route => {
        const url = new URL(route.request().url());
        if (url.protocol === "chrome-extension:" && url.host === id) return route.continue();
        if (!["thecalm.site", "player.thecalm-fixture.test"].includes(url.hostname)) return route.abort();
        if (url.pathname === "/fixture-media.wav") {
          const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range || "");
          const start = range ? Number(range[1]) : 0;
          const end = range?.[2] ? Math.min(media.length - 1, Number(range[2])) : media.length - 1;
          return route.fulfill({ status: range ? 206 : 200, headers: {
            "content-type": "audio/wav", "accept-ranges": "bytes", "content-length": String(end - start + 1),
            ...(range ? { "content-range": "bytes " + start + "-" + end + "/" + media.length } : {}),
          }, body: media.subarray(start, end + 1) });
        }
        return route.fulfill({ status: 200, contentType: "text/html", body: url.pathname.endsWith("/episode-19") ? embedded : html });
      });
      const page = context.pages()[0];
      await page.goto(pageUrl);
      await page.evaluate(() => window.fixture.seek(75));
      await until(() => page.evaluate(() => document.querySelector("video").currentTime >= 75), "fixture seek");
      await worker.evaluate(() => chrome.action.openPopup());
      ui = (click, fill) => worker.evaluate(req => chrome.runtime.sendMessage(req), { qa: true, click, fill });
      await until(async () => (await ui()).text.includes("Player ready") || (await ui()).text.includes("Player needs review"), "live popup on fixture");
      assert.equal(messages.length, 0);
      await ui("discord-tab");
      assert.doesNotMatch((await ui()).text, /Application ID|Developer Portal/);
      await ui("discord-start");
      await until(async () => (await ui()).discordPhase === "Live", "Discord acknowledgement");
      const connections = () => context.pages().filter(p => p.url().startsWith("chrome-extension://" + id + "/connection.html#"));
      assert.equal(connections().length, needsLink ? 1 : 0);
      if (needsLink) {
        assert.match(await connections()[0].title(), /Discord/);
        assert.equal(await worker.evaluate(async () => (await chrome.tabs.query({active:true,currentWindow:true}))[0].url), pageUrl);
      }
      const first = messages.find(m => m.cmd === "SET_ACTIVITY").args.activity;
      assert.equal(first.type, 3);
      assert.deepEqual(first.assets, { large_image: "calmskip", large_text: "CalmSkip" });
      assert.equal(first.status_display_type, 2);
      assert.equal(first.details, "Watching Prison Break");
      assert.match(first.state, /^S01E18 · 1:\d{2} \/ 5:00/);
      assert.equal(messages[0].client_id, appId);
      assert.ok(!JSON.stringify(messages).includes("must-not-leave"));
      await ui("tv-tab");
      await ui("tv-find");
      await until(async () => (await ui()).text.includes("Lab TV"), "AirPlay device list");
      assert.equal(connections().length, needsLink ? 2 : 0);
      await ui("tv-start");
      await until(async () => (await ui()).tvPhase === "PIN", "TV pairing prompt");
      assert.equal(await worker.evaluate(() => chrome.offscreen.hasDocument()), false);
      await ui("tv-submit", { "tv-code": "1234" });
      // In a visible browser Chromium may dismiss the toolbar popup when
      // the tab capture indicator appears. The badge changes only after
      // the native sender acknowledges video, independently of the popup.
      await until(async () => await worker.evaluate(() => chrome.action.getBadgeText({})) === "TV", "tab audio and video capture");
      // The test fixture is muted outside capture. The browser directs this
      // tab's sound only to the offscreen stream during this check.
      await page.evaluate(() => { document.querySelector("video").muted = false; });
      await until(() => /video=\d{2,}\/\d+B.*audio=\d{2,}\//.test(info), "receiver media traffic");
      const stats = info.split("\n").filter(l => /video=\d{2,}\//.test(l)).at(-1);
      t.diagnostic(stats.match(/video=\d+\/\d+B/)[0] + " " + stats.match(/audio=\d+\/\d+B/)[0]);
      await until(() => fs.existsSync(path.join(bin, "tone.ok")), "non-silent tab PCM", 5000);
      await page.evaluate(() => { document.querySelector("video").muted = true; });
      const sample = fs.readFileSync(path.join(bin, "fixture.h264")).toString("base64");
      const decoded = await page.evaluate(async encoded => {
        let result;
        const decoder = new VideoDecoder({
          output(frame) {
            const canvas = new OffscreenCanvas(160, 90);
            const ctx = canvas.getContext("2d");
            ctx.drawImage(frame, 0, 0, 160, 90);
            result = { width: frame.displayWidth, height: frame.displayHeight,
              visible: ctx.getImageData(0, 0, 160, 90).data.some((v, index) => index % 4 !== 3 && v > 80) };
            frame.close();
          },
          error(err) { result = err.message; },
        });
        decoder.configure({ codec: "avc1.420029" });
        decoder.decode(new EncodedVideoChunk({ type: "key", timestamp: 0, data: Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0)) }));
        await decoder.flush();
        decoder.close();
        return result;
      }, sample);
      assert.deepEqual(decoded, { width: 1920, height: 1080, visible: true });
      t.diagnostic("Decoded a nonblank 1080p H.264 frame and detected the 220 Hz fixture's non-silent audio.");
      await worker.evaluate(async () => {
        if ((await chrome.runtime.getContexts({ contextTypes: ["POPUP"] })).length) {
          await chrome.runtime.sendMessage({ qa: true, close: true });
        }
      });
      await until(async () => !(await worker.evaluate(() => chrome.runtime.getContexts({ contextTypes: ["POPUP"] }))).length,
        "popup dismissal");
      await page.evaluate(() => window.fixture.seek(145, false));
      await until(() => messages.some(msg => msg.args?.activity?.state === "S01E18 · Paused · 2:25 / 5:00" && !msg.args.activity.timestamps),
        "paused progress without a running clock");
      await page.evaluate(() => window.fixture.seek(159));
      await until(() => messages.some(msg => /^S01E18 · 2:(39|4\d)/.test(msg.args?.activity?.state) && msg.args.activity.timestamps),
        "new position after resume");
      await page.evaluate(() => window.fixture.seek(4));
      await until(() => page.evaluate(() => document.querySelector("video").currentTime >= 52), "skip while casting", 4000);
      await until(() => messages.some(msg => /^S01E18 · 0:5\d/.test(msg.args?.activity?.state)), "presence resynced to recap skip");
      await page.goto(pageUrl.replace("episode-18", "episode-19"));
      const player = page.frames().find(frame => frame.url().startsWith("https://player.thecalm-fixture.test/"));
      assert.ok(player, "embedded player");
      await player.evaluate(() => window.fixture.seek(105));
      const nextEpisode = msg => msg.args?.activity?.details === "Watching Prison Break" &&
        msg.args.activity.status_display_type === 2 && msg.args.activity.state.startsWith("S01E19 · ");
      await until(() => messages.some(nextEpisode), "new episode presence");
      const firstNew = messages.findIndex(nextEpisode);
      assert.ok(messages.slice(0, firstNew).some(msg => msg.args?.activity === null), "old activity cleared before switching");
      const live = () => messages.slice(firstNew).filter(nextEpisode);
      await until(() => live().length >= 3, "two periodic progress updates with the popup closed", 39000);
      assert.notEqual(live().at(-1).args.activity.state, live()[0].args.activity.state);
      assert.ok(!JSON.stringify(messages).includes("must-not-leave"));
      t.diagnostic("Embedded episode 19 advanced on Discord while casting continued with the popup closed.");
      await worker.evaluate(() => chrome.action.openPopup());
      await until(async () => (await ui()).tvPhase === "Live", "active TV controls after reopening");
      await ui("tv-tab");
      await ui("tv-stop");
      await until(async () => !await worker.evaluate(() => chrome.offscreen.hasDocument()), "capture teardown");
      await until(() => connections().length === (needsLink ? 1 : 0), "only the casting connection closes");
      await ui("discord-tab");
      await until(async () => /Watching Prison Break[\s\S]*S01E19 · /.test((await ui()).text), "current episode in the Discord preview");
      await ui("discord-stop");
      await until(() => messages.at(-1)?.args?.activity === null, "Discord clear");
      await until(() => !connections().length, "temporary connection cleanup");
      assert.deepEqual(await worker.evaluate(() => chrome.storage.local.get("discordApplicationId")), {});
      await ui("discord-start");
      await until(async () => (await ui()).discordPhase === "Live", "second session");
      await page.goto("https://thecalm.site/");
      await until(() => messages.at(-1)?.args?.activity === null, "leaving the episode clears presence");
      await until(() => !connections().length, "leaving the series closes its connection");
      if (needsLink) {
        const priorCount = messages.length;
        const unrelated = await context.newPage();
        await unrelated.goto("chrome-extension://" + id + "/connection.html#discord");
        await unrelated.getByText("No active connection").waitFor({ timeout: 5000 });
        assert.equal(messages.length, priorCount, "opening a connection page cannot start sharing");
        await unrelated.close();
      }
    } catch (err) {
      for (const p of context?.pages() || []) {
        if (p.url().includes("connection.html")) t.diagnostic(await p.locator("body").innerText({ timeout: 800 }).catch(() => "connection page closed"));
      }
      if (freshGrant) t.diagnostic(JSON.stringify(await context?.serviceWorkers().find(w => w.url().endsWith("/background.js"))?.evaluate(() => globalThis.qaLink)) || "No test worker");
      if (ui) {
        const status = await ui().catch(() => null);
        if (status) t.diagnostic(JSON.stringify({ tv: status.tv, discord: status.discord, text: status.text.slice(0, 300) }));
      }
      t.diagnostic(info.split("\n").filter(line => line.includes("video=")).at(-1) || "No receiver stats");
      throw err;
    } finally {
      if (context) await context.close();
      if (rx.exitCode === null && !rx.signalCode) {
        const closed = once(rx, "close");
        rx.kill();
        await closed;
      }
      rpc.close();
      if (registered) {
        try {
          const removed = exec(path.join(process.env.SystemRoot, "System32", "cmd.exe"), ["/d", "/c", "Uninstall.cmd"], setup.bin, "\r\n");
          assert.match(removed, /unregistered/);
          assert.ok(!fs.existsSync(path.join(setup.bin, host + ".json")));
        } finally {
          if (fs.existsSync(path.join(setup.bin, host + ".json"))) exec(setup.bridge, ["uninstall"], setup.bin);
        }
      }
      assert.equal(path.dirname(dir), native);
      await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 300 });
    }
  });
