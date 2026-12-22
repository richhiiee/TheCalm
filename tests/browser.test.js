'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require('playwright');
const { createBackgroundRuntime } = require('../extension/background.js');
const fixture = require('./fixtures/prison-break-s01e18.json');
const nextFixture = require('./fixtures/prison-break-s01e19.json');
const reportedFixture = require('./fixtures/prison-break-s01e21.json');
const saulFixture = require('./fixtures/better-call-saul-s01e01.json');
const simpsonsFixture = require('./fixtures/simpsons-s13e03.json');
const saulSearch = require('./fixtures/introdb-search-better-call-saul.json');
const simpsonsSearch = require('./fixtures/introdb-search-the-simpsons.json');
const ghostsSearch = require('./fixtures/introdb-search-ghosts.json');

const EPISODE_URL = 'https://thecalm.site/shows/prison-break/season-1/episode-18';
const EXTENSION = path.resolve(__dirname, '../extension');
const EXTENSION_ID = 'thecalm-browser-harness';
const POPUP_URL = 'https://extension.thecalm-fixture.test/popup.html';

// Real seekable media, not a stubbed HTMLMediaElement. A silent PCM track
// avoids including or downloading a film. Production media is never captured.
function silence(duration = 2639) {
  const sampleRate = 8000;
  const bytes = duration * sampleRate;
  const wav = Buffer.alloc(44 + bytes, 128);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + bytes, 4);
  wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24); wav.writeUInt32LE(sampleRate, 28);
  wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34);
  wav.write('data', 36); wav.writeUInt32LE(bytes, 40);
  return wav;
}

async function until(predicate, label, timeout = 8000) {
  const start = Date.now();
  let lastError;
  while (Date.now() - start < timeout) {
    try { if (await predicate()) return; } catch (error) { lastError = error; }
    await delay(60);
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? ': ' + lastError.message : ''}`);
}

const runtimeShim = `
(() => {
  const listeners = [];
  const metrics = globalThis.__calmTestMetrics = { fullDomScans: 0, videoScans: 0, messages: {} };
  for (const prototype of [Document.prototype, ShadowRoot.prototype]) {
    const original = prototype.querySelectorAll;
    prototype.querySelectorAll = function (selector) {
      if (selector === '*') metrics.fullDomScans++;
      if (typeof selector === 'string' && /(^|[,\\s])video(?=$|[,\\s])/.test(selector)) metrics.videoScans++;
      return original.call(this, selector);
    };
  }
  const originalWalker = Document.prototype.createTreeWalker;
  Document.prototype.createTreeWalker = function (root, ...options) {
    if (root === this || root === this.documentElement || root === this.body) metrics.fullDomScans++;
    return originalWalker.call(this, root, ...options);
  };
  globalThis.chrome = {
    runtime: {
      id: ${JSON.stringify(EXTENSION_ID)},
      getURL: file => 'chrome-extension://${EXTENSION_ID}/' + file,
      sendMessage: message => {
        metrics.messages[message.type] = (metrics.messages[message.type] || 0) + 1;
        return globalThis.__calmBridge(message);
      },
      onMessage: { addListener: listener => listeners.push(listener) }
    },
    tabs: {
      query: () => globalThis.__calmBridge({ type: '__TEST_QUERY_TABS' }),
      sendMessage: (tabId, message, options) => globalThis.__calmBridge({ type: '__TEST_TAB_MESSAGE', tabId, message, options })
    },
    permissions: {
      request: request => globalThis.__calmBridge({ type: '__TEST_GRANT_PERMISSION', request }),
      contains: request => globalThis.__calmBridge({ type: '__TEST_HAS_PERMISSION', request })
    }
  };
  globalThis.__calmDeliver = message => new Promise(resolve => {
    let responded = false;
    let asynchronous = false;
    const respond = value => { if (!responded) { responded = true; resolve(value); } };
    for (const listener of listeners) {
      if (listener(message, { id: '${EXTENSION_ID}' }, respond) === true) asynchronous = true;
    }
    if (!asynchronous && !responded) resolve(undefined);
  });
})();
`;

// Managed Chromium in this cloud machine blocks installing non-platform
// extensions. This harness executes the real shared/content/popup code against
// real browser media, and the real background dispatcher in Node. Only Chrome
// transport/storage/host-grant APIs and provider HTTP responses are simulated.
// It does not establish that the packaged extension was installed in Chromium.
test('content, popup and background integration with real browser media', { timeout: 180000 }, async t => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    headless: true,
    args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required']
  });
  const context = await browser.newContext();
  let page;
  const frames = new Map();
  const frameDocuments = new WeakMap();
  let nextFrameId = 1;
  let nextDocumentId = 1;
  const storage = {};
  const sessionStorage = {};
  const permissions = new Set();
  const optional = new Set(), requests = [];
  let grantOptional = false, incognito = false;
  const tabUpdated = [];
  const navigationCompleted = [];
  const providerResponses = new Map();
  const providerDelays = new Map();
  const providerErrors = new Set();
  const providerRequests = [];
  const providerRequestDetails = [];
  const episodePages = new Map();
  const searchResponses = new Map([
    ['better call saul', saulSearch], ['the simpsons', simpsonsSearch], ['ghosts', ghostsSearch],
  ]);
  const searchRequests = [];
  let embeddedReportDelay = 0;
  let dropEmbeddedReports = false;
  const noopEvent = { addListener() {} };
  function frameId(frame) {
    if (frame === page.mainFrame()) return 0;
    if (!frames.has(frame)) frames.set(frame, nextFrameId++);
    return frames.get(frame);
  }
  function documentId(frame) {
    if (!frameDocuments.has(frame)) frameDocuments.set(frame, `fixture-document-${nextDocumentId++}`);
    return frameDocuments.get(frame);
  }
  function getFrame(id = 0) {
    return id === 0 ? page.mainFrame() : [...frames].find(([, value]) => value === id)?.[0];
  }
  async function deliver(id, message) {
    const frame = getFrame(id);
    if (!frame || frame.isDetached()) throw new Error('Player frame disappeared.');
    return frame.evaluate(message => globalThis.__calmDeliver(message), message);
  }
  const chromeApi = {
    runtime: { id: EXTENSION_ID, getURL: file => `chrome-extension://${EXTENSION_ID}/${file}`, onMessage: noopEvent,
      connectNative() { throw new Error("Specified native messaging host not found."); } },
    storage: { local: {
      async get(keys) {
        const result = {};
        for (const key of typeof keys === 'string' ? [keys] : keys) if (key in storage) result[key] = structuredClone(storage[key]);
        return result;
      },
      async set(values) { Object.assign(storage, structuredClone(values)); }
    }, session: {
      async get(keys) {
        const result = {};
        for (const key of keys == null ? Object.keys(sessionStorage) : typeof keys === 'string' ? [keys] : keys) {
          if (key in sessionStorage) result[key] = structuredClone(sessionStorage[key]);
        }
        return result;
      },
      async set(values) { Object.assign(sessionStorage, structuredClone(values)); },
      async remove(keys) { for (const key of typeof keys === 'string' ? [keys] : keys) delete sessionStorage[key]; }
    } },
    tabs: {
      async get(id) { assert.equal(id, 1); return { id: 1, url: page.url(), active: true, incognito }; },
      async query() { return [{ id: 1, url: page.url() }]; },
      async sendMessage(id, message, options = {}) {
        assert.equal(id, 1);
        if (options.frameId !== undefined) return deliver(options.frameId, message);
        const values = await Promise.all(page.frames().map(async frame => {
          try { return await deliver(frameId(frame), message); } catch { return undefined; }
        }));
        return values.find(value => value !== undefined);
      },
      onRemoved: noopEvent,
      onUpdated: { addListener(listener) { tabUpdated.push(listener); } }
    },
    permissions: { async contains({ origins = [], permissions: required = [] }) {
      return origins.every(origin => permissions.has(origin)) && required.every(p => optional.has(p));
    } },
    webNavigation: {
      async getAllFrames() {
        return page.frames().map(frame => ({ frameId: frameId(frame), documentId: documentId(frame), parentFrameId: frame.parentFrame() ? frameId(frame.parentFrame()) : -1, url: frame.url() }));
      },
      onCompleted: { addListener(listener) { navigationCompleted.push(listener); } }
    },
    scripting: {
      async executeScript({ target, files, func, args = [] }) {
        const results = [];
        for (const id of target.frameIds) {
          const frame = getFrame(id);
          assert.ok(frame, 'injected frame must exist');
          for (const file of files || []) await frame.addScriptTag({ path: path.join(EXTENSION, file) });
          const result = func ? await frame.evaluate(`(${func.toString()})(...${JSON.stringify(args)})`) : undefined;
          results.push({ frameId: id, documentId: documentId(frame), result });
        }
        return results;
      }
    }
  };
  globalThis.chrome = chromeApi;
  require('../extension/players.js');
  const runtime = createBackgroundRuntime(chromeApi, async url => {
    const requestUrl = new URL(url);
    const query = requestUrl.searchParams;
    if (requestUrl.pathname === '/trpc/metadata.searchMedia') {
      const search = JSON.parse(query.get('input')).query;
      searchRequests.push(search);
      return new Response(JSON.stringify(searchResponses.get(search) || { result: { data: [] } }), { status: 200 });
    }
    const episode = Number(query.get('episode'));
    const imdbId = query.get('imdb_id');
    const season = Number(query.get('season'));
    providerRequests.push(episode);
    providerRequestDetails.push({ imdbId, season, episode });
    if (providerDelays.has(episode)) await delay(providerDelays.get(episode));
    if (providerErrors.has(episode)) return new Response('Temporary provider outage', { status: 503 });
    const data = providerResponses.get(`${imdbId}:${season}:${episode}`) || (imdbId === 'tt0455275' ? providerResponses.get(episode) : undefined);
    return data ? new Response(JSON.stringify(data), { status: 200 }) : new Response(JSON.stringify({ error: 'No segments found' }), { status: 404 });
  });
  runtime.install();
  const popupSender = { id: EXTENSION_ID, url: chromeApi.runtime.getURL('popup.html') };
  async function message(type, extra = {}) { return runtime.dispatch({ type, tabId: 1, ...extra }, popupSender); }
  async function playerStatus() {
    const response = await deliver(0, { type: 'GET_PLAYER_STATUS' });
    return response.player || response;
  }
  async function currentTime(target = page.mainFrame()) { return target.locator('video').evaluate(video => video.currentTime); }
  async function seek(time, playing = true, target = page.mainFrame()) {
    await target.evaluate(async ({ time, playing }) => {
      const video = document.querySelector('video');
      if (video.readyState === 0) await new Promise(resolve => video.addEventListener('loadedmetadata', resolve, { once: true }));
      video.currentTime = time;
      if (playing) await video.play(); else video.pause();
    }, { time, playing });
  }
  try {
    const html = await fs.readFile(path.join(__dirname, 'fixtures/episode.html'), 'utf8');
    function episodeHtml(slug, title, season, episode, metadata = []) {
      const scripts = metadata.map(data => `<script type="application/ld+json">${JSON.stringify(data)}</script>`).join('');
      return html.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, scripts)
        .replace(/<title>.*?<\/title>/, `<title>${title} — Season ${season}, Episode ${episode}</title>`)
        .replace(/<h1>.*?<\/h1>/, `<h1>${title} — Season ${season}, Episode ${episode}</h1>`)
        .replace('src="/fixture-media.wav"', `src="/fixture-media.wav${slug === 'better-call-saul' ? '?saul' : ''}"`)
        .replace('/shows/prison-break/season-1/episode-19', `/shows/${slug}/season-${season}/episode-${episode + 1}`);
    }
    function forgetShow(slug) {
      if (storage.showMappings) delete storage.showMappings[slug];
      if (storage.showIdentityCache) delete storage.showIdentityCache[slug];
    }
    const shared = await fs.readFile(path.join(EXTENSION, 'shared.js'), 'utf8');
    const content = await fs.readFile(path.join(EXTENSION, 'content.js'), 'utf8');
    const media = silence();
    const differentMedia = silence(2700);
    const shortCreditMedia = silence(2600);
    const saulMedia = silence(3182);
    async function mediaRoute(route) {
      const url = new URL(route.request().url());
      const body = url.searchParams.has('saul') ? saulMedia : url.searchParams.has('short-credits') ? shortCreditMedia : url.searchParams.has('different') ? differentMedia : media;
      const match = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range || '');
      const start = match ? Number(match[1]) : 0;
      const end = match && match[2] ? Math.min(Number(match[2]), body.length - 1) : body.length - 1;
      await route.fulfill({
        status: match ? 206 : 200,
        headers: {
          'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-length': String(end - start + 1),
          ...(match ? { 'content-range': `bytes ${start}-${end}/${body.length}` } : {})
        },
        body: body.subarray(start, end + 1)
      });
    }
    const homepage = '<!doctype html><html><body><h1>TheCalm home fixture</h1><div id="ticker">0</div>' + '<div class="card"><span>Show</span></div>'.repeat(10000) + '</body></html>';
    await context.route('https://thecalm.site/**', route => {
      const pathname = new URL(route.request().url()).pathname;
      return pathname === '/fixture-media.wav' ? mediaRoute(route) : route.fulfill({ status: 200, contentType: 'text/html', body: episodePages.get(pathname) || (pathname === '/' ? homepage : html) });
    });
    await context.route('https://player.thecalm-fixture.test/**', route => {
      const url = new URL(route.request().url());
      // A navigation in the player document keeps the parent's iframe src
      // unchanged. Playwright bypasses route handlers for HTTP redirect hops,
      // so use the equivalent final-document navigation entirely in fixtures.
      if (url.pathname === '/redirect') return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><script>location.replace("/embed-final?episode=21")</script>' });
      return url.pathname === '/fixture-media.wav' ? mediaRoute(route) : route.fulfill({ status: 200, contentType: 'text/html', body: html.replace(/<a id="next-episode"[\s\S]*?<\/a>/, '') });
    });
    await context.route('https://ads.thecalm-fixture.test/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><html><body>Unrelated ad frame</body></html>' }));
    await context.route('https://extension.thecalm-fixture.test/**', async route => {
      const filename = new URL(route.request().url()).pathname.replace(/^\/+/, '');
      if (!['popup.html', 'popup.css', 'popup.js', 'popup-sharing.js', 'shared.js', ...[16, 32, 48, 128].map(size => `icons/icon-${size}.png`)].includes(filename)) return route.abort();
      await route.fulfill({ contentType: filename.endsWith('.png') ? 'image/png' : filename.endsWith('.html') ? 'text/html' : filename.endsWith('.css') ? 'text/css' : 'application/javascript', body: await fs.readFile(path.join(EXTENSION, filename)) });
    });
    await context.exposeBinding('__calmBridge', async (source, request) => {
      if (request.type === '__TEST_DOCUMENT_COMPLETE') {
        // Chrome keeps a documentId across pushState/replaceState. Only an
        // actual document load creates a new owner for frame associations.
        frameDocuments.set(source.frame, `fixture-document-${nextDocumentId++}`);
        await Promise.all(navigationCompleted.map(listener => listener({ tabId: 1, frameId: frameId(source.frame), documentId: documentId(source.frame), url: source.frame.url() })));
        return;
      }
      if (request.type === '__TEST_QUERY_TABS') return [{ id: 1, url: page.url(), incognito }];
      if (request.type === '__TEST_TAB_MESSAGE') return chromeApi.tabs.sendMessage(request.tabId, request.message, request.options);
      if (request.type === '__TEST_HAS_PERMISSION') return chromeApi.permissions.contains(request.request);
      if (request.type === '__TEST_GRANT_PERMISSION') {
        if (request.request.permissions) {
          requests.push(request.request.permissions);
          if (grantOptional) for (const p of request.request.permissions) optional.add(p);
          return grantOptional;
        }
        for (const origin of request.request.origins) permissions.add(origin);
        return true;
      }
      const sender = new URL(source.frame.url()).hostname === 'extension.thecalm-fixture.test' ? popupSender : {
        id: EXTENSION_ID, url: source.frame.url(), frameId: frameId(source.frame), tab: { id: 1, url: page.url() }
      };
      if (request.type === 'REPORT_STATUS' && sender.frameId > 0 && dropEmbeddedReports) return { ok: false, error: 'Simulated dropped status telemetry' };
      if (request.type === 'REPORT_STATUS' && sender.frameId > 0 && embeddedReportDelay) await delay(embeddedReportDelay);
      return runtime.dispatch(request, sender);
    });
    await context.addInitScript({ content: runtimeShim + `\nwindow.addEventListener('load', () => { globalThis.__calmBridge({ type: '__TEST_DOCUMENT_COMPLETE' }).catch(() => {}); }, { once: true });\nif (location.hostname === 'thecalm.site' && window === window.top) document.addEventListener('DOMContentLoaded', () => {\n${shared}\n${content}\n}, { once: true });` });
    page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame()) for (const listener of tabUpdated) listener(1, { url: frame.url() });
    });
    await t.test('non-episode pages do no player discovery or metadata polling during text mutations', async () => {
      await page.goto('https://thecalm.site/');
      await page.evaluate(() => {
        const ticker = document.getElementById('ticker');
        let count = 0;
        window.__calmTextStorm = setInterval(() => { ticker.textContent = String(++count); }, 25);
      });
      await delay(2200);
      const metrics = await page.evaluate(() => {
        clearInterval(window.__calmTextStorm);
        return structuredClone(window.__calmTestMetrics);
      });
      assert.equal(metrics.fullDomScans, 0, 'browsing a large homepage must not walk every element');
      assert.equal(metrics.videoScans, 0, 'non-episode pages must not scan for players');
      assert.equal(metrics.messages.GET_CONTEXT || 0, 0, 'homepage must not poll episode metadata');
      assert.equal(metrics.messages.REPORT_STATUS || 0, 0, 'homepage must not emit player telemetry');
    });

    await page.goto(EPISODE_URL);
    await until(() => page.locator('video').evaluate(video => video.duration === 2639), 'real media metadata');
    await until(async () => (await playerStatus()).videoFound, 'content video detection');

    await t.test('fresh settings skip automatically and show a brief toast without a skip-button click', async () => {
      const initial = await message('GET_CONTEXT');
      assert.equal(initial.settings.enabled, true, 'automatic skipping must be the first-run default');
      const imported = await message('IMPORT_TIMINGS', { data: fixture });
      assert.equal(imported.ok, true, JSON.stringify(imported));
      assert.equal(imported.context.episode, 18);
      assert.equal(imported.timings.segments.intro.start, 269);
      await seek(0.1);
      await until(async () => (await currentTime()) >= 52, 'default automatic recap skip');
      assert.ok(await currentTime() < 55, 'skip must seek to the actual recap endpoint');
      const overlay = page.locator('#thecalm-skip-overlay');
      const panel = overlay.locator('section');
      await until(async () => (await overlay.locator('[role="status"]').innerText()).includes('Skipped recap'), 'post-skip recap toast');
      assert.equal(await overlay.locator('#skip-segment').count(), 0, 'automatic skip must not require a skip-button click');
      await panel.screenshot({ path: '/tmp/thecalm-auto-skip-toast.png' });
      await page.locator('video').evaluate(video => video.pause());
      await until(() => panel.isHidden(), 'toast to dismiss after a few seconds', 4500);
      assert.equal((await playerStatus()).canUndo, true, 'undo must remain available after the brief toast disappears');
      const undone = await message('UNDO_SKIP');
      assert.equal(undone.ok, true, JSON.stringify(undone));
      assert.ok(await currentTime() < 3, 'popup undo still restores the pre-skip position after toast dismissal');
    });

    await t.test('an explicit pause of automatic skipping leaves playback unchanged', async () => {
      const paused = await message('SET_SETTINGS', { settings: { enabled: false } });
      assert.equal(paused.ok, true, JSON.stringify(paused));
      assert.equal(paused.settings.enabled, false);
      await page.locator('video').evaluate(video => { video.pause(); video.load(); });
      await until(() => page.locator('video').evaluate(video => video.duration === 2639), 'fresh media after explicit pause');
      await seek(0.1); await delay(400);
      assert.ok(await currentTime() < 3, 'explicitly paused automatic skipping must not skip the recap');
      await until(async () => (await playerStatus()).safety.ok, 'matching duration check');
    });

    await t.test('sharing is opt-in, previews the player and handles permission denial and a missing helper', async () => {
      const popup = await context.newPage();
      popup.on('pageerror', error => errors.push(error.message));
      const label = (selector, text) => popup.locator(selector).filter({ hasText: text }).waitFor({ timeout: 5000 });
      try {
        await popup.goto(POPUP_URL);
        await popup.locator('#discord-tab').click();
        await label('#discord-episode', 'Watching Prison Break');
        await label('#discord-time', 'S01E18 · ');
        await label('#discord-time', '43:59');
        assert.equal(await popup.locator('#discord-position').evaluate(el => el.max), 2639);
        assert.deepEqual(requests, []);
        assert.equal(await popup.locator('#discord-pane input').count(), 0, 'the shared app needs no ID or secret');
        await popup.locator('#discord-start').click();
        await label('#discord-message', 'Access declined');
        assert.deepEqual(requests, [['nativeMessaging']]);
        await popup.locator('#tv-tab').click();
        await label('#tv-find:enabled', 'Enable AirPlay');
        await popup.locator('#tv-find').click();
        await label('#tv-message', 'Access declined');
        assert.deepEqual(requests[1], ['nativeMessaging', 'tabCapture', 'offscreen']);
        assert.equal(optional.size, 0);
        grantOptional = true;
        await popup.locator('#tv-find').click();
        await label('#tv-message', 'Close this popup');
        await popup.reload();
        await popup.locator('#tv-tab').click();
        await label('#tv-find:enabled', 'Find TVs');
        await popup.locator('#tv-find').click();
        await label('#tv-message', 'couldn’t find the Windows helper');
        assert.ok(await popup.locator('#helper-info').evaluate(el => el.open));
        const download = popup.locator('#helper-info a');
        assert.equal(await download.getAttribute('href'), 'https://github.com/richhiiee/TheCalm/releases/tag/calmskip-v0.2.2');
        assert.equal(await download.getAttribute('rel'), 'noopener noreferrer');
        assert.match(await popup.locator('#helper-info').innerText(), /optional and unsigned/);
        await popup.locator('#discord-tab').click();
        assert.doesNotMatch(await popup.locator('#discord-pane').innerText(), /Developer Portal|Application ID/);
        await popup.locator('#discord-start').click();
        await label('#discord-message', 'couldn’t find the Windows helper');
        assert.equal(requests.length, 3, 'do not request existing permissions again');
        incognito = true;
        await popup.reload();
        await popup.locator('#tv-tab').click();
        await label('#tv-find:disabled', 'Find TVs');
        await popup.locator('#discord-tab').click();
        assert.ok(await popup.locator('#discord-start').isDisabled());
      } finally {
        optional.clear();
        incognito = grantOptional = false;
        await popup.close();
        await page.bringToFront();
      }
    });

    await t.test('popup displays the imported timings and enables automatic mode', async () => {
      const popup = await context.newPage();
      popup.on('pageerror', error => errors.push(error.message));
      await popup.goto(POPUP_URL);
      await until(async () => (await popup.locator('body').innerText()).includes('4:29'), 'popup timing display');
      assert.match(await popup.locator('body').innerText(), /0:52/);
      if (process.env.CALM_SCREENSHOT) await popup.locator('body').screenshot({ path: process.env.CALM_SCREENSHOT });
      await popup.close(); await page.bringToFront();
      const enabled = await message('SET_SETTINGS', { settings: { enabled: true } });
      assert.equal(enabled.ok, true, JSON.stringify(enabled));
    });

    await t.test('automatic recap and intro skips preserve story content and support undo', async () => {
      await until(async () => (await currentTime()) >= 52, 'recap skip');
      assert.ok(await currentTime() < 55);
      await seek(110); await delay(400);
      const coldOpen = await currentTime();
      assert.ok(coldOpen >= 110 && coldOpen < 113, `cold-open story must remain: ${coldOpen}`);
      await seek(269.1);
      await until(async () => (await currentTime()) >= 302, 'intro skip');
      assert.ok(await currentTime() < 305);
      const undone = await message('UNDO_SKIP');
      assert.equal(undone.ok, true, JSON.stringify(undone));
      await until(async () => (await currentTime()) < 273, 'undo restore');
      await delay(500);
      assert.ok(await currentTime() < 274, 'undo suppresses immediate re-skip');
    });

    await t.test('playing episodes ignore text-only mutation storms without repeated full-page scans', async () => {
      await seek(110);
      await page.evaluate(() => {
        const container = document.createElement('div');
        container.hidden = true;
        for (let i = 0; i < 10000; i++) container.append(document.createElement('span'));
        const ticker = document.createElement('div');
        ticker.id = 'performance-ticker';
        document.body.append(container, ticker);
      });
      // Let the one structural mutation settle before measuring text updates.
      await delay(500);
      await page.evaluate(() => {
        const metrics = window.__calmTestMetrics;
        metrics.fullDomScans = 0; metrics.videoScans = 0; metrics.messages = {};
        const ticker = document.getElementById('performance-ticker');
        let count = 0;
        window.__calmTextStorm = setInterval(() => { ticker.textContent = String(++count); }, 25);
      });
      await delay(2200);
      const metrics = await page.evaluate(() => {
        clearInterval(window.__calmTextStorm);
        return structuredClone(window.__calmTestMetrics);
      });
      assert.equal(metrics.fullDomScans, 0, 'text changes must not trigger whole-document shadow-root walks');
      assert.ok(metrics.videoScans <= 2, `media discovery must remain bounded during ticker updates: ${metrics.videoScans}`);
      assert.ok((metrics.messages.REPORT_STATUS || 0) <= 1, 'status telemetry must be throttled during ordinary playback');
      assert.equal(metrics.messages.GET_CONTEXT || 0, 0, 'playing pages must not poll their unchanged timing context');
    });

    await t.test('a different credit-tail duration does not block an otherwise valid automatic intro skip', async () => {
      await page.locator('video').evaluate(video => { video.pause(); video.src = '/fixture-media.wav?different=1'; video.load(); });
      await until(() => page.locator('video').evaluate(video => video.duration === 2700), 'different release metadata');
      await seek(269.1);
      await until(async () => (await currentTime()) >= 302, 'intro skip despite differing credit tail');
      assert.ok(await currentTime() < 305, 'known intro ranges should not depend on exact total runtime');
    });

    await t.test('intro-only metadata skips automatically without an unrelated outro requirement', async () => {
      const introOnly = structuredClone(fixture);
      introOnly.recap = null; introOnly.outro = null;
      introOnly.no_recap = true; introOnly.no_outro = true;
      const imported = await message('IMPORT_TIMINGS', { data: introOnly });
      assert.equal(imported.ok, true, JSON.stringify(imported));
      await page.locator('video').evaluate(video => { video.pause(); video.load(); });
      await until(() => page.locator('video').evaluate(video => video.duration === 2700), 'intro-only media reload');
      await seek(269.1);
      await until(async () => (await currentTime()) >= 302, 'intro-only automatic skip');
      assert.ok(await currentTime() < 305);
      await message('IMPORT_TIMINGS', { data: fixture });
    });

    await t.test('scrubbing back into story cancels a pending credits advance', async () => {
      await page.locator('video').evaluate(video => { video.pause(); video.src = '/fixture-media.wav'; video.load(); });
      await until(() => page.locator('video').evaluate(video => video.duration === 2639), 'original release metadata');
      await seek(2599.1);
      await page.locator('#thecalm-skip-overlay').locator('#cancel-next').waitFor({ state: 'visible' });
      await seek(110);
      await delay(3300);
      assert.equal(page.url(), EPISODE_URL, 'scrubbing to story must cancel pending next episode');
      const position = await currentTime();
      assert.ok(position >= 110 && position < 116, `story playback must continue: ${position}`);
      assert.equal(await page.locator('#thecalm-skip-overlay').locator('#cancel-next').isVisible(), false, 'cancelled countdown controls must be hidden');
    });

    await t.test('disabling only auto-next cancels a pending credits advance', async () => {
      await page.locator('video').evaluate(video => { video.pause(); video.load(); });
      await until(() => page.locator('video').evaluate(video => video.duration === 2639), 'reloaded release metadata');
      await seek(2599.1);
      await page.locator('#thecalm-skip-overlay').locator('#cancel-next').waitFor({ state: 'visible' });
      const changed = await message('SET_SETTINGS', { settings: { autoNext: false } });
      assert.equal(changed.ok, true, JSON.stringify(changed));
      assert.equal(changed.settings.enabled, true, 'other automatic skipping stays enabled');
      await delay(3300);
      assert.equal(page.url(), EPISODE_URL, 'turning off auto-next must cancel pending navigation');
      assert.equal(await page.locator('#thecalm-skip-overlay').locator('#cancel-next').isVisible(), false, 'disabled countdown controls must be hidden');
      await message('SET_SETTINGS', { settings: { autoNext: true } });
    });

    await t.test('credits countdown can be cancelled and next episode follows an actual link', async () => {
      await page.locator('video').evaluate(video => { video.pause(); video.src = '/fixture-media.wav'; video.load(); });
      await until(() => page.locator('video').evaluate(video => video.duration === 2639), 'original release metadata');
      await seek(2599.1);
      await page.locator('#thecalm-skip-overlay').locator('#cancel-next').click();
      await delay(3300);
      assert.equal(page.url(), EPISODE_URL, 'cancelled countdown must keep the episode');
      // Replacing the media creates a fresh playback session for another attempt.
      await page.locator('video').evaluate(video => { video.pause(); video.load(); });
      await until(() => page.locator('video').evaluate(video => video.duration === 2639), 'reloaded media');
      await seek(2599.1);
      await page.waitForURL('**/season-1/episode-19', { timeout: 10000 });
      await until(async () => { const state = await message('GET_CONTEXT'); return state.context?.episode === 19 && !state.timings; }, 'cleared timing context');
      await seek(1); await delay(500);
      assert.ok(await currentTime() < 4, 'missing episode metadata must not auto skip');
    });

    await t.test('credits advance automatically when the stored credit tail extends beyond the video', async () => {
      await page.goto(EPISODE_URL);
      await message('IMPORT_TIMINGS', { data: fixture });
      await message('SET_SETTINGS', { settings: { enabled: true, autoNext: true } });
      await page.locator('video').evaluate(video => { video.pause(); video.src = '/fixture-media.wav?short-credits=1'; video.load(); });
      await until(() => page.locator('video').evaluate(video => video.duration === 2600), 'shortened credit-tail media');
      await seek(2599.1);
      await until(() => page.locator('video').evaluate(video => video.ended), 'natural video end during the next-episode countdown');
      assert.equal(page.url(), EPISODE_URL, 'the natural ending occurs before the three-second countdown completes');
      await page.waitForURL('**/season-1/episode-19', { timeout: 10000 });
      assert.equal(new URL(page.url()).pathname, '/shows/prison-break/season-1/episode-19');
    });

    await t.test('automatic credits advance activates the site next-episode button without a viewer click', async () => {
      await page.goto(EPISODE_URL);
      await message('IMPORT_TIMINGS', { data: fixture });
      await message('SET_SETTINGS', { settings: { enabled: true, autoNext: true } });
      await until(() => page.locator('video').evaluate(video => video.duration === 2639), 'button-based episode media');
      await page.evaluate(() => {
        document.querySelector('#next-episode').remove();
        sessionStorage.setItem('fixture-next-clicks', '0');
        const next = document.createElement('button');
        next.type = 'button'; next.setAttribute('aria-label', 'Next episode');
        next.textContent = 'Play next episode';
        next.addEventListener('click', () => {
          sessionStorage.setItem('fixture-next-clicks', String(Number(sessionStorage.getItem('fixture-next-clicks')) + 1));
          location.assign('/shows/prison-break/season-1/episode-19');
        });
        document.body.append(next);
      });
      await seek(2599.1);
      await page.waitForURL('**/season-1/episode-19', { timeout: 10000 });
      assert.equal(await page.evaluate(() => sessionStorage.getItem('fixture-next-clicks')), '1', 'the actual site control must receive one programmatic click');
    });

    await t.test('credits follow the exact next episode after the site opens an episode chooser', async () => {
      await page.goto(EPISODE_URL);
      await message('IMPORT_TIMINGS', { data: fixture });
      await until(() => page.locator('video').evaluate(video => video.duration === 2639), 'chooser-based episode media');
      await page.evaluate(() => {
        document.querySelector('#next-episode').remove();
        const next = document.createElement('button');
        next.type = 'button'; next.textContent = 'Next episode';
        next.addEventListener('click', () => {
          const chooser = document.createElement('div');
          chooser.setAttribute('role', 'dialog');
          chooser.innerHTML = '<a href="/shows/prison-break/season-1/episode-17">Previous episode</a>' +
            '<a href="/shows/another-show/season-1/episode-19">Another show</a>' +
            '<a href="/shows/prison-break/season-1/episode-19">Episode 19</a>';
          document.body.append(chooser);
        }, { once: true });
        document.body.append(next);
      });
      await seek(2599.1);
      await page.waitForURL('**/season-1/episode-19', { timeout: 10000 });
      assert.equal(new URL(page.url()).pathname, '/shows/prison-break/season-1/episode-19', 'the chooser must resolve to this show\'s exact following episode');
    });

    await t.test('credits preserve the active player when the next episode link opens a selection page by default', async () => {
      await page.goto(EPISODE_URL + '?pl=0');
      await message('IMPORT_TIMINGS', { data: fixture });
      await until(() => page.locator('video').evaluate(video => video.duration === 2639), 'episode with selected player');
      await seek(2599.1);
      await page.waitForURL('**/season-1/episode-19?pl=0', { timeout: 10000 });
      assert.equal(new URL(page.url()).searchParams.get('pl'), '0', 'the selected player must carry forward instead of returning to the chooser');
    });

    await t.test('credits continue through a full-page episode list to the next episode player', async () => {
      await page.goto(EPISODE_URL + '?pl=0');
      await message('IMPORT_TIMINGS', { data: fixture });
      await until(() => page.locator('video').evaluate(video => video.duration === 2639), 'full-page chooser media');
      await page.evaluate(() => {
        document.querySelector('#next-episode').remove();
        const next = document.createElement('button');
        next.type = 'button'; next.textContent = 'Next episode';
        next.addEventListener('click', () => location.assign('/shows/prison-break/season-1'));
        document.body.append(next);
      });
      await seek(2599.1);
      await page.waitForURL('**/season-1/episode-19?pl=0', { timeout: 10000 });
      assert.equal(new URL(page.url()).pathname, '/shows/prison-break/season-1/episode-19', 'the episode list must not require another viewer click');
    });

    await t.test('turning off auto-next while an episode chooser loads cancels the pending navigation', async () => {
      await page.goto(EPISODE_URL);
      await message('IMPORT_TIMINGS', { data: fixture });
      await until(() => page.locator('video').evaluate(video => video.duration === 2639), 'delayed chooser media');
      await page.evaluate(() => {
        document.querySelector('#next-episode').remove();
        window.fixtureChooserOpened = false;
        const next = document.createElement('button');
        next.type = 'button'; next.textContent = 'Next episode';
        next.addEventListener('click', () => {
          window.fixtureChooserOpened = true;
          setTimeout(() => {
            const link = document.createElement('a');
            link.href = '/shows/prison-break/season-1/episode-19';
            link.textContent = 'Episode 19';
            document.body.append(link);
          }, 500);
        });
        document.body.append(next);
      });
      await seek(2599.1);
      await until(() => page.evaluate(() => window.fixtureChooserOpened), 'opening delayed chooser');
      await message('SET_SETTINGS', { settings: { autoNext: false } });
      await delay(900);
      assert.equal(page.url(), EPISODE_URL, 'a chooser that finishes after auto-next is disabled must not advance');
      await message('SET_SETTINGS', { settings: { autoNext: true } });
    });

    await t.test('credits automatically leave native video fullscreen before opening the next episode', async () => {
      await page.goto(EPISODE_URL);
      await message('IMPORT_TIMINGS', { data: fixture });
      await message('SET_SETTINGS', { settings: { enabled: true, autoNext: true } });
      await until(() => page.locator('video').evaluate(video => video.duration === 2639), 'fullscreen episode media');
      await page.evaluate(() => {
        // Managed headless Chromium cannot validate OS fullscreen presentation.
        // Control only the DOM fullscreen state while keeping real media/events.
        const video = document.querySelector('video');
        sessionStorage.setItem('fixture-fullscreen-exits', '0');
        Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => video });
        document.exitFullscreen = async () => {
          sessionStorage.setItem('fixture-fullscreen-exits', String(Number(sessionStorage.getItem('fixture-fullscreen-exits')) + 1));
          delete document.fullscreenElement;
        };
        document.dispatchEvent(new Event('fullscreenchange'));
      });
      await seek(2599.1);
      await page.waitForURL('**/season-1/episode-19', { timeout: 10000 });
      assert.equal(await page.evaluate(() => sessionStorage.getItem('fixture-fullscreen-exits')), '1', 'navigation must exit native video fullscreen');
    });

    await t.test('credits do not invent a next episode when no episode control or link exists', async () => {
      await page.goto(EPISODE_URL);
      await message('IMPORT_TIMINGS', { data: fixture });
      await message('SET_SETTINGS', { settings: { enabled: true, autoNext: true } });
      await until(() => page.locator('video').evaluate(video => video.duration === 2639), 'finale-like episode media');
      await page.evaluate(() => {
        document.querySelectorAll('a[href]').forEach(link => link.remove());
        window.fixtureCarouselClicks = 0;
        const unrelated = document.createElement('button');
        unrelated.type = 'button'; unrelated.textContent = 'Next';
        unrelated.setAttribute('aria-label', 'Next carousel item');
        unrelated.addEventListener('click', () => window.fixtureCarouselClicks++);
        document.body.append(unrelated);
      });
      await seek(2599.1);
      await delay(4500);
      assert.equal(page.url(), EPISODE_URL, 'absence of a supported next episode must leave the current page intact');
      assert.equal(await page.evaluate(() => window.fixtureCarouselClicks), 0, 'an unrelated Next button must not be activated');
      assert.ok(await currentTime() >= 2599, 'credits should continue when no next episode can be identified');
    });

    await t.test('SPA episode metadata cannot control the old media source, even with identical durations', async () => {
      await page.evaluate(() => window.fixture.navigate(18));
      await until(async () => (await message('GET_CONTEXT')).context?.episode === 18, 'SPA return to cached episode');
      await page.locator('video').evaluate(video => { video.load(); });
      await until(() => page.locator('video').evaluate(video => video.duration === 2639), 'episode 18 media reload');
      await until(async () => (await playerStatus()).safety.ok, 'episode 18 media binding');
      await seek(110);
      // A client-side URL update leaves episode 18's existing video playing.
      await page.evaluate(() => history.pushState({}, '', '/shows/prison-break/season-1/episode-19'));
      const episode19 = structuredClone(fixture);
      episode19.episode = 19;
      const imported = await message('IMPORT_TIMINGS', { data: episode19 });
      assert.equal(imported.ok, true, JSON.stringify(imported));
      await until(async () => {
        const response = await message('GET_CONTEXT');
        return response.context?.episode === 19 && response.timings?.episode === 19;
      }, 'valid same-duration episode 19 timings');
      await delay(400);
      const staleState = await playerStatus();
      assert.equal(staleState.safety.ok, false, 'matching duration must not approve an old episode media binding');
      assert.match(staleState.safety.reason, /episode.*player.*load/i);
      await seek(269.1); await delay(600);
      assert.ok(await currentTime() < 273, 'new metadata must not skip the old episode source');
      await page.locator('video').evaluate(video => { video.pause(); video.load(); });
      await until(() => page.locator('video').evaluate(video => video.duration === 2639), 'new episode source reload');
      await until(async () => (await playerStatus()).safety.ok, 'new episode media binding');
      await seek(269.1);
      await until(async () => (await currentTime()) >= 302, 'new source restored automatic skipping');
      assert.ok(await currentTime() < 305);
    });

    await t.test('the following episode automatically uses its own recap and intro markers', async () => {
      providerResponses.set(19, nextFixture);
      delete storage.timingCache['tt0455275:1:19'];
      await page.goto(EPISODE_URL);
      await message('IMPORT_TIMINGS', { data: fixture });
      await until(() => page.locator('video').evaluate(video => video.duration === 2639), 'episode 18 before automatic advance');
      await seek(2599.1);
      await page.waitForURL('**/season-1/episode-19', { timeout: 10000 });
      await until(async () => (await message('GET_CONTEXT')).timings?.episode === 19, 'episode 19 provider response');
      await seek(0.1);
      await until(async () => (await currentTime()) >= nextFixture.recap.end_sec, 'episode 19 automatic recap');
      assert.ok(await currentTime() < nextFixture.recap.end_sec + 3, 'the new recap ends at 60 seconds, not the previous episode\'s 52');
      await seek(fixture.intro.start_sec + 0.1); await delay(400);
      assert.ok(await currentTime() < fixture.intro.start_sec + 3, 'the previous episode\'s intro must not skip story in the new episode');
      await seek(nextFixture.intro.start_sec + 0.1);
      await until(async () => (await currentTime()) >= nextFixture.intro.end_sec, 'episode 19 automatic intro');
      assert.ok(await currentTime() < nextFixture.intro.end_sec + 3, 'the new intro must use its own endpoint');
    });

    await t.test('a new SPA media source may finish loading before its episode timings arrive', async () => {
      await page.goto(EPISODE_URL);
      await message('IMPORT_TIMINGS', { data: fixture });
      await until(async () => (await playerStatus()).safety.ok, 'old episode media binding before race');
      delete storage.timingCache['tt0455275:1:19'];
      providerDelays.set(19, 1600);
      try {
        await page.evaluate(async () => {
          history.pushState({}, '', '/shows/prison-break/season-1/episode-19');
          const video = document.querySelector('video');
          video.pause();
          const metadata = new Promise(resolve => video.addEventListener('loadedmetadata', resolve, { once: true }));
          video.src = '/fixture-media.wav?episode=19';
          video.load();
          await metadata;
        });
        await until(async () => (await message('GET_CONTEXT')).timings?.episode === 19, 'slow episode 19 timings');
        await until(async () => (await playerStatus()).safety.ok, 'new source binding after slow context');
        await seek(nextFixture.intro.start_sec + 0.1);
        await until(async () => (await currentTime()) >= nextFixture.intro.end_sec, 'automatic skip after fast media / slow metadata race');
        assert.ok(await currentTime() < nextFixture.intro.end_sec + 3);
      } finally {
        providerDelays.delete(19);
      }
    });

    await t.test('automatic skipping recovers from a temporary timestamp outage without a popup refresh', async () => {
      const episode20 = structuredClone(nextFixture);
      episode20.episode = 20;
      providerResponses.set(20, episode20);
      providerErrors.add(20);
      try {
        await page.goto('https://thecalm.site/shows/prison-break/season-1/episode-20');
        await until(() => page.locator('video').evaluate(video => video.duration === 2639), 'media during provider outage');
        await seek(nextFixture.intro.start_sec + 0.1);
        await until(() => providerRequests.includes(20), 'first failed timestamp request');
        await delay(300);
        assert.ok(await currentTime() < nextFixture.intro.start_sec + 3, 'an unavailable provider must not invent markers');
        providerErrors.delete(20);
        await until(async () => (await currentTime()) >= nextFixture.intro.end_sec, 'automatic timestamp retry after provider recovery', 10000);
        assert.ok(await currentTime() < nextFixture.intro.end_sec + 3);
      } finally {
        providerErrors.delete(20);
      }
    });

    await t.test('the reported episode 21 fetches and automatically skips its actual markers on a fresh page', async () => {
      providerResponses.set(21, reportedFixture);
      await page.goto('https://thecalm.site/shows/prison-break/season-1/episode-21?pl=0');
      await until(() => page.locator('video').evaluate(video => video.duration === 2639), 'reported episode 21 media');
      await seek(0.1);
      await until(async () => (await currentTime()) >= reportedFixture.recap.end_sec, 'reported episode 21 automatic recap');
      assert.ok(await currentTime() < reportedFixture.recap.end_sec + 3, 'the reported episode recap ends at 85 seconds');
      await seek(reportedFixture.intro.start_sec + 0.1);
      await until(async () => (await currentTime()) >= reportedFixture.intro.end_sec, 'reported episode 21 automatic intro');
      assert.ok(await currentTime() < reportedFixture.intro.end_sec + 3, 'the reported episode intro ends at 247 seconds');
    });

    await t.test('embedded media requires a matching host grant and supports child-frame skipping', async embedded => {
      await page.evaluate(() => window.fixture.navigate(18));
      await message('IMPORT_TIMINGS', { data: fixture });
      await page.evaluate(() => {
        document.querySelector('video').remove();
        const iframe = document.createElement('iframe');
        iframe.id = 'movie-player';
        iframe.src = 'https://player.thecalm-fixture.test/embed';
        iframe.width = '720'; iframe.height = '480';
        const ad = document.createElement('iframe');
        ad.id = 'larger-ad-frame';
        ad.src = 'https://ads.thecalm-fixture.test/ad';
        ad.width = '1100'; ad.height = '700';
        document.body.append(iframe, ad);
      });
      await until(() => page.frames().some(frame => frame.url().startsWith('https://player.thecalm-fixture.test/')), 'embedded player frame');
      const child = page.frames().find(frame => frame.url().startsWith('https://player.thecalm-fixture.test/'));
      await until(() => child.locator('video').evaluate(video => video.duration === 2639), 'embedded real media');
      const origins = await message('PLAYER_ORIGINS');
      assert.equal(origins.ok, true, JSON.stringify(origins));
      assert.ok(origins.playerOrigins.some(item => item.origin === 'https://player.thecalm-fixture.test'), 'a larger unrelated iframe must not exclude the actual movie player');
      await seek(269.1, true, child); await delay(500);
      assert.ok(await currentTime(child) < 272, 'unconnected embed must remain untouched');
      const denied = await message('CONNECT_PLAYER', { origins: ['https://player.thecalm-fixture.test'] });
      assert.equal(denied.ok, false, 'actual host access must be granted first');
      const unrelated = await message('CONNECT_PLAYER', { origins: ['https://unrelated.example'] });
      assert.equal(unrelated.ok, false, 'arbitrary host requests must be rejected');
      permissions.add('https://player.thecalm-fixture.test/*');
      const connected = await message('CONNECT_PLAYER', { origins: ['https://player.thecalm-fixture.test'] });
      assert.equal(connected.ok, true, JSON.stringify(connected));
      assert.equal(connected.connectedFrames, 1);
      await until(async () => (await currentTime(child)) >= 302, 'embedded intro skip');
      assert.ok(await currentTime(child) < 306);
      const undone = await message('UNDO_SKIP');
      assert.equal(undone.ok, true, JSON.stringify(undone));
      await delay(400);
      assert.ok(await currentTime(child) < 275, 'top popup undo must reach child media');

      await child.evaluate(() => history.pushState({}, '', '/embed?stream=switched'));
      assert.equal(await page.locator('#movie-player').getAttribute('src'), 'https://player.thecalm-fixture.test/embed', 'the parent source attribute remains unchanged after child navigation');
      await child.locator('video').evaluate(video => { video.pause(); video.load(); });
      await until(() => child.locator('video').evaluate(video => video.duration === 2639), 'media after embedded URL update');
      await seek(269.1, true, child);
      await until(async () => (await currentTime(child)) >= 302, 'automatic skip after embedded player changes its own URL');
      assert.ok(await currentTime(child) < 306, 'verified parent/frame association must survive an internal player URL change');

      await embedded.test('cosmetic iframe mutations do not repeatedly reconnect a playing player', async () => {
        await seek(110, true, child);
        await delay(400); // Settle the prior frame load before measuring style changes.
        const before = await page.evaluate(() => window.__calmTestMetrics.messages.PLAYER_FRAMES_CHANGED || 0);
        await page.evaluate(() => {
          const iframe = document.getElementById('movie-player');
          let count = 0;
          window.__calmFrameStyleStorm = setInterval(() => {
            iframe.style.transform = `translateX(${++count % 2}px)`;
            iframe.classList.toggle('cosmetic-player-class');
          }, 25);
        });
        await delay(1250);
        await page.evaluate(() => clearInterval(window.__calmFrameStyleStorm));
        await delay(350); // Include the final debounced discovery notification.
        const after = await page.evaluate(() => window.__calmTestMetrics.messages.PLAYER_FRAMES_CHANGED || 0);
        assert.ok(after - before <= 1, `unchanged visibility/source must not repeatedly reconnect on cosmetic mutations: ${after - before}`);
        assert.equal(await child.locator('video').evaluate(video => video.paused), false, 'ordinary player animations must leave playback running');
      });

      await child.locator('video').evaluate(video => video.pause());
      await page.locator('#movie-player').evaluate(iframe => { iframe.style.display = 'none'; });
      await delay(2000);
      await child.locator('video').evaluate(video => video.load());
      await until(() => child.locator('video').evaluate(video => video.duration === 2639), 'hidden embedded media reload');
      await seek(269.1, true, child); await delay(2200);
      assert.ok(await currentTime(child) < 275, 'a known frame association must not authorize a now-hidden parent iframe');
      await page.locator('#movie-player').evaluate(iframe => { iframe.style.display = ''; });
      await until(async () => (await currentTime(child)) >= 302, 'automatic skip recovers when the verified parent iframe becomes visible');

      // Slow bridge responses must recover rather than leaving a connected
      // player indefinitely inactive after its short active-player lease expires.
      embeddedReportDelay = 2200;
      try {
        await delay(1800); // Let the old short authorization lease expire first.
        await child.locator('video').evaluate(video => { video.pause(); video.load(); });
        await until(() => child.locator('video').evaluate(video => video.duration === 2639), 'embedded media reload with slow status reports');
        await seek(269.1, true, child);
        await until(async () => (await currentTime(child)) >= 302, 'automatic embedded skip after delayed status report', 12000);
        assert.ok(await currentTime(child) < 310);
      } finally {
        embeddedReportDelay = 0;
      }

      // Automatic seeks are authorized at the action boundary. Status messages
      // are only telemetry and must not be a prerequisite for valid playback.
      dropEmbeddedReports = true;
      try {
        await delay(1800);
        await child.locator('video').evaluate(video => { video.pause(); video.load(); });
        await until(() => child.locator('video').evaluate(video => video.duration === 2639), 'embedded media while status reports are dropped');
        await seek(269.1, true, child);
        await until(async () => (await currentTime(child)) >= 302, 'automatic skip independent of dropped status telemetry');
        assert.ok(await currentTime(child) < 307, 'a valid action must not wait for an expiring telemetry lease');
      } finally {
        dropEmbeddedReports = false;
      }
    });

    await t.test('a reused embedded player binds the following episode when media loads before its delayed context', async () => {
      const child = page.frames().find(frame => frame.url().startsWith('https://player.thecalm-fixture.test/'));
      assert.ok(child, 'the already connected player frame must be reused');
      const childFrameId = frameId(child);
      await child.locator('video').evaluate(video => video.pause());
      delete storage.timingCache['tt0455275:1:19'];
      providerDelays.set(19, 1600);
      try {
        await page.evaluate(() => {
          history.pushState({}, '', '/shows/prison-break/season-1/episode-19');
          window.dispatchEvent(new PopStateEvent('popstate'));
        });
        await child.evaluate(async () => {
          const video = document.querySelector('video');
          const metadata = new Promise(resolve => video.addEventListener('loadedmetadata', resolve, { once: true }));
          video.src = '/fixture-media.wav?episode=19';
          video.load();
          await metadata;
        });
        await until(async () => (await message('GET_CONTEXT')).timings?.episode === 19, 'embedded episode 19 delayed timestamps');
        await until(async () => {
          const player = (await deliver(childFrameId, { type: 'GET_PLAYER_STATUS_DIRECT' })).player;
          return player.episodeKey === 'prison-break:1:19:tt0455275' && player.safety.ok;
        }, 'reused child new media binding');
        await seek(0.1, true, child);
        await until(async () => (await currentTime(child)) >= nextFixture.recap.end_sec, 'reused embedded player automatic recap');
        assert.ok(await currentTime(child) < nextFixture.recap.end_sec + 3);
        await seek(nextFixture.intro.start_sec + 0.1, true, child);
        await until(async () => (await currentTime(child)) >= nextFixture.intro.end_sec, 'reused embedded player automatic intro');
        assert.ok(await currentTime(child) < nextFixture.intro.end_sec + 3);
      } finally {
        providerDelays.delete(19);
      }
    });

    await t.test('a new following-episode document reconnects its granted player and skips without another host prompt', async () => {
      const connectsBefore = permissions.size;
      await page.goto('https://thecalm.site/shows/prison-break/season-1/episode-19?pl=0');
      await page.evaluate(() => {
        document.querySelector('video').remove();
        const iframe = document.createElement('iframe');
        iframe.id = 'movie-player';
        iframe.src = 'https://player.thecalm-fixture.test/embed?episode=19';
        iframe.width = '720'; iframe.height = '480';
        document.body.append(iframe);
      });
      await until(() => page.frames().some(frame => frame.url().includes('/embed?episode=19')), 'following-episode new iframe document');
      const child = page.frames().find(frame => frame.url().includes('/embed?episode=19'));
      await until(() => child.locator('video').evaluate(video => video.duration === 2639), 'new iframe real media');
      await seek(0.1, true, child);
      await until(async () => (await currentTime(child)) >= nextFixture.recap.end_sec, 'automatically reconnected following-episode recap');
      assert.ok(await currentTime(child) < nextFixture.recap.end_sec + 3);
      await seek(nextFixture.intro.start_sec + 0.1, true, child);
      await until(async () => (await currentTime(child)) >= nextFixture.intro.end_sec, 'automatically reconnected following-episode intro');
      assert.ok(await currentTime(child) < nextFixture.intro.end_sec + 3);
      assert.equal(permissions.size, connectsBefore, 'the existing grant must be sufficient for the next document');
    });

    await t.test('a previously granted player is detected after its iframe redirects on a fresh episode page', async () => {
      await page.goto('https://thecalm.site/shows/prison-break/season-1/episode-21?pl=0');
      await page.evaluate(() => {
        document.querySelector('video').remove();
        const hidden = document.createElement('iframe');
        hidden.id = 'hidden-same-host-player';
        hidden.src = 'https://player.thecalm-fixture.test/unselected';
        hidden.style.display = 'none';
        const iframe = document.createElement('iframe');
        iframe.id = 'movie-player';
        iframe.src = 'https://player.thecalm-fixture.test/redirect?episode=21';
        iframe.width = '720'; iframe.height = '480';
        document.body.append(hidden, iframe);
      });
      await until(() => page.frames().some(frame => frame.url().endsWith('/embed-final?episode=21')), 'redirected player document');
      const child = page.frames().find(frame => frame.url().endsWith('/embed-final?episode=21'));
      assert.equal(await page.locator('#movie-player').getAttribute('src'), 'https://player.thecalm-fixture.test/redirect?episode=21', 'the original iframe source must differ from the final document URL');
      await until(() => child.locator('video').evaluate(video => video.duration === 2639), 'redirected player real media');
      await seek(0.1, true, child);
      await until(async () => (await currentTime(child)) >= reportedFixture.recap.end_sec, 'redirected player automatic recap');
      assert.ok(await currentTime(child) < reportedFixture.recap.end_sec + 3);
      await until(async () => (await playerStatus()).videoFound, 'popup player detection after redirect');
      await seek(reportedFixture.intro.start_sec + 0.1, true, child);
      await until(async () => (await currentTime(child)) >= reportedFixture.intro.end_sec, 'redirected player automatic intro');
      assert.ok(await currentTime(child) < reportedFixture.intro.end_sec + 3);
      const hidden = page.frames().find(frame => frame.url().endsWith('/unselected'));
      assert.ok(hidden, 'a different same-host frame must be present');
      await until(() => hidden.locator('video').evaluate(video => video.duration === 2639), 'unselected same-host media');
      await seek(reportedFixture.intro.start_sec + 0.1, true, hidden);
      await delay(500);
      assert.ok(await currentTime(hidden) < reportedFixture.intro.start_sec + 3, 'visibility and frame identity must keep the unselected same-host player untouched');
    });

    await t.test('Better Call Saul identifies automatically without page metadata and skips its actual intro', async () => {
      const route = '/shows/better-call-saul/season-1/episode-1';
      episodePages.set(route, episodeHtml('better-call-saul', 'Better Call Saul', 1, 1));
      providerResponses.set('tt3032476:1:1', saulFixture);
      forgetShow('better-call-saul');
      const searchesBefore = searchRequests.filter(query => query === 'better call saul').length;
      await page.goto('https://thecalm.site' + route + '?pl=0');
      await until(async () => (await message('GET_CONTEXT')).context?.imdbId === 'tt3032476', 'automatic Better Call Saul series identification');
      await until(async () => (await playerStatus()).safety.ok, 'Better Call Saul player and timings');
      const resolved = await message('GET_CONTEXT');
      assert.equal(resolved.context.season, 1);
      assert.equal(resolved.context.episode, 1);
      assert.equal(resolved.timings.segments.intro.start, 360.5);
      assert.equal(resolved.timings.segments.intro.end, 375);
      assert.ok(providerRequestDetails.some(request => request.imdbId === 'tt3032476' && request.season === 1 && request.episode === 1), 'timestamps must be fetched for the series and episode actually being watched');
      await seek(0.1); await delay(250);
      assert.ok(await currentTime() < 3, 'an unmarked opening must not invent a recap skip');
      await seek(269.1); await delay(250);
      assert.ok(await currentTime() < 272, 'Prison Break intro markers must not affect this show');
      await seek(360.7);
      await until(async () => (await currentTime()) >= 375, 'Better Call Saul automatic intro skip');
      assert.ok(await currentTime() < 378, 'the actual first-episode intro ends at 6:15');
      assert.equal(searchRequests.filter(query => query === 'better call saul').length, searchesBefore + 1, 'media events and popup requests should reuse one automatic series lookup');
    });

    await t.test('The Simpsons resolves its series while an episode without timings stays unchanged', async () => {
      const route = '/shows/the-simpsons/season-13/episode-3';
      episodePages.set(route, episodeHtml('the-simpsons', 'The Simpsons', 13, 3));
      providerResponses.set('tt0096697:13:3', simpsonsFixture);
      forgetShow('the-simpsons');
      await page.goto('https://thecalm.site' + route + '?pl=1');
      await until(async () => (await message('GET_CONTEXT')).context?.imdbId === 'tt0096697', 'automatic Simpsons series identification');
      const resolved = await message('GET_CONTEXT');
      assert.equal(resolved.status, 'missing', 'missing community timings must be distinguished from an unidentified show');
      assert.equal(resolved.context.season, 13);
      assert.equal(resolved.context.episode, 3);
      assert.equal(resolved.timings.hasData, false);
      await seek(0.1); await delay(400);
      assert.ok(await currentTime() < 3, 'an identified episode without ranges must not fabricate a skip');
      const popup = await context.newPage();
      try {
        await popup.goto(POPUP_URL);
        await until(async () => (await popup.locator('#episode-title').innerText()) === 'The Simpsons', 'Simpsons popup title');
        assert.match(await popup.locator('#status').innerText(), /no.*timing/i);
        assert.equal(await popup.locator('#mapping-area').isVisible(), false, 'a known series should not ask for a manual IMDb ID just because timing coverage is missing');
        await popup.locator('#discord-tab').click();
        await popup.locator('#discord-episode').filter({ hasText: 'Watching The Simpsons' }).waitFor({ timeout: 4000 });
        await popup.locator('#discord-time').filter({ hasText: 'S13E03 · ' }).waitFor({ timeout: 4000 });
        assert.ok(await popup.locator('#discord-start').isEnabled(), 'presence needs playback, independent of skip coverage');
      } finally { await popup.close(); await page.bringToFront(); }
    });

    await t.test('ambiguous series matches wait for the chosen show instead of guessing a remake', async () => {
      const route = '/shows/ghosts/season-1/episode-1';
      episodePages.set(route, episodeHtml('ghosts', 'Ghosts', 1, 1));
      forgetShow('ghosts');
      const requestsBefore = providerRequestDetails.length;
      await page.goto('https://thecalm.site' + route);
      await until(async () => (await message('GET_CONTEXT')).identificationStatus === 'ambiguous', 'ambiguous Ghosts series result');
      const unresolved = await message('GET_CONTEXT');
      assert.equal(unresolved.status, 'unidentified');
      assert.equal(unresolved.context.imdbId, null);
      assert.equal(providerRequestDetails.length, requestsBefore, 'no remake should be sent to the timing provider before the viewer chooses');
      const popup = await context.newPage();
      try {
        await popup.goto(POPUP_URL);
        await until(() => popup.locator('#show-match').isVisible(), 'series choice for ambiguous search');
        await popup.locator('#show-match').selectOption('tt11379026');
        await popup.locator('#use-show-match').click();
        await until(async () => (await message('GET_CONTEXT')).context?.imdbId === 'tt11379026', 'selected 2021 Ghosts series');
        assert.equal(storage.showMappings.ghosts, 'tt11379026', 'a deliberate show choice must persist for later episodes');
      } finally { await popup.close(); await page.bringToFront(); }
    });

    await t.test('primary graph metadata resolves series references and ignores episode and recommendation IMDb IDs', async () => {
      const route = '/shows/better-call-saul/season-1/episode-1';
      const url = 'https://thecalm.site' + route;
      const metadata = { '@context': 'https://schema.org', '@graph': [
        { '@type': 'WebPage', '@id': url + '#page', url, mainEntity: { '@id': '#episode' } },
        { '@type': ['CreativeWork', 'TVEpisode'], '@id': '#episode', url, episodeNumber: 1, sameAs: 'https://www.imdb.com/title/tt9000001/', partOfSeries: { '@id': '#series' } },
        { '@type': ['CreativeWork', 'TVSeries'], '@id': '#series', name: 'Better Call Saul', url: 'https://thecalm.site/shows/better-call-saul', identifier: [{ '@type': 'PropertyValue', propertyID: 'IMDb', value: 'tt3032476' }] },
        { '@type': 'ItemList', '@id': '#recommendations', itemListElement: [{ '@id': '#other-series' }] },
        { '@type': 'TVSeries', '@id': '#other-series', name: 'Prison Break', url: 'https://thecalm.site/shows/prison-break', sameAs: 'https://www.imdb.com/title/tt0455275/' },
      ] };
      episodePages.set(route, episodeHtml('better-call-saul', 'Better Call Saul', 1, 1, [metadata]));
      forgetShow('better-call-saul');
      const requestsBefore = providerRequestDetails.length;
      searchResponses.set('better call saul', { result: { data: [] } });
      try {
        await page.goto(url);
        await until(async () => (await message('GET_CONTEXT')).context?.imdbId === 'tt3032476', 'series identity from primary structured metadata');
        assert.ok(providerRequestDetails.slice(requestsBefore).every(request => request.imdbId === 'tt3032476'), 'only the primary series, never an episode ID or recommendation, may supply timings');
        await seek(360.7);
        await until(async () => (await currentTime()) >= 375, 'automatic skip from graph-based series metadata');
      } finally { searchResponses.set('better call saul', saulSearch); }
    });

    await t.test('recommendation-only metadata and a standalone episode IMDb ID cannot identify another series', async () => {
      const examples = [
        { slug: 'recommendation-example', title: 'Recommendation Example', metadata: { '@context': 'https://schema.org', '@graph': [
          { '@type': 'WebPage', mainEntity: { '@id': '#recommendations' } },
          { '@id': '#recommendations', '@type': 'ItemList', itemListElement: [{ '@id': '#prison-break' }] },
          { '@id': '#prison-break', '@type': 'TVSeries', name: 'Prison Break', url: 'https://thecalm.site/shows/prison-break', sameAs: 'https://www.imdb.com/title/tt0455275/' },
        ] } },
        { slug: 'episode-only-example', title: 'Episode Only Example', metadata: { '@context': 'https://schema.org', '@type': 'TVEpisode', name: 'Episode one', sameAs: 'https://www.imdb.com/title/tt9000001/' } },
      ];
      for (const example of examples) {
        const route = `/shows/${example.slug}/season-1/episode-1`;
        episodePages.set(route, episodeHtml(example.slug, example.title, 1, 1, [example.metadata]));
        const requestsBefore = providerRequestDetails.length;
        await page.goto('https://thecalm.site' + route);
        const unresolved = await message('GET_CONTEXT');
        assert.equal(unresolved.context.imdbId, null, `${example.title} must not adopt an unrelated or episode-specific IMDb ID`);
        assert.equal(unresolved.status, 'unidentified');
        assert.equal(providerRequestDetails.length, requestsBefore, 'unresolved metadata must not trigger a timing lookup for the wrong identity');
      }
    });

    await t.test('late primary series metadata recovers an unidentified show without reloading the episode', async () => {
      const route = '/shows/better-call-saul/season-1/episode-1';
      episodePages.set(route, episodeHtml('better-call-saul', 'Better Call Saul', 1, 1));
      forgetShow('better-call-saul');
      searchResponses.set('better call saul', { result: { data: [] } });
      try {
        await page.goto('https://thecalm.site' + route);
        await until(async () => (await message('GET_CONTEXT')).status === 'unidentified', 'unidentified episode before late metadata');
        await until(async () => (await playerStatus()).videoFound, 'playing element before late metadata');
        await page.evaluate(() => {
          const script = document.createElement('script');
          script.type = 'application/ld+json';
          script.textContent = JSON.stringify({ '@context': 'https://schema.org', '@type': 'TVSeries', name: 'Better Call Saul', url: 'https://thecalm.site/shows/better-call-saul', sameAs: 'https://www.imdb.com/title/tt3032476/' });
          document.head.append(script);
        });
        await until(async () => (await message('GET_CONTEXT')).context?.imdbId === 'tt3032476', 'late primary metadata identification');
        await seek(360.7);
        await until(async () => (await currentTime()) >= 375, 'automatic skip after late metadata recovery');
        assert.ok(await currentTime() < 378);
      } finally { searchResponses.set('better call saul', saulSearch); }
    });

    await t.test('the popup can correct a saved show identity without discarding an explicit mapping automatically', async () => {
      const route = '/shows/better-call-saul/season-1/episode-1';
      episodePages.set(route, episodeHtml('better-call-saul', 'Better Call Saul', 1, 1));
      forgetShow('better-call-saul');
      storage.showMappings = { ...storage.showMappings, 'better-call-saul': 'tt0455275' };
      await page.goto('https://thecalm.site' + route);
      assert.equal((await message('GET_CONTEXT')).context.imdbId, 'tt0455275', 'a saved viewer choice must not be silently replaced by a title search');
      const popup = await context.newPage();
      try {
        await popup.goto(POPUP_URL);
        await popup.locator('#change-show').click();
        await until(() => popup.locator('#mapping-area').isVisible(), 'editable saved show mapping');
        assert.equal(await popup.locator('#imdb-id').inputValue(), 'tt0455275', 'the existing mapping must be visible before correction');
        await popup.locator('#imdb-id').fill('tt3032476');
        await popup.locator('#save-mapping').click();
        await until(async () => (await message('GET_CONTEXT')).context?.imdbId === 'tt3032476', 'corrected Better Call Saul mapping');
        assert.equal(storage.showMappings['better-call-saul'], 'tt3032476');
      } finally { await popup.close(); await page.bringToFront(); }
      await seek(360.7);
      await until(async () => (await currentTime()) >= 375, 'automatic intro skip after correcting a saved identity');
    });

    await t.test('changing shows ignores stale metadata and replaces both identity and media timings', async () => {
      episodePages.set(new URL(EPISODE_URL).pathname, html.replace('</head>', '<meta name="imdb_id" content="tt0455275"></head>'));
      await page.goto(EPISODE_URL);
      await message('IMPORT_TIMINGS', { data: fixture });
      await until(async () => (await playerStatus()).safety.ok, 'Prison Break before changing shows');
      forgetShow('better-call-saul');
      await page.evaluate(async () => {
        history.pushState({}, '', '/shows/better-call-saul/season-1/episode-1?pl=0');
        for (const script of document.querySelectorAll('script[type="application/ld+json"]')) script.remove();
        document.title = 'Better Call Saul — Season 1, Episode 1';
        document.querySelector('h1').textContent = document.title;
        const video = document.querySelector('video');
        video.pause();
        const metadata = new Promise(resolve => video.addEventListener('loadedmetadata', resolve, { once: true }));
        video.src = '/fixture-media.wav?saul'; video.load();
        await metadata;
      });
      await until(async () => (await message('GET_CONTEXT')).context?.imdbId === 'tt3032476', 'new show identity after SPA transition');
      assert.equal(await page.locator('meta[name="imdb_id"]').getAttribute('content'), 'tt0455275', 'the old unscoped IMDb meta node must remain in the DOM during this transition');
      await until(async () => (await playerStatus()).safety.ok, 'new show source and timings');
      await seek(269.1); await delay(300);
      assert.ok(await currentTime() < 272, 'the old show\'s intro must not skip story after changing series');
      await seek(360.7);
      await until(async () => (await currentTime()) >= 375, 'new show intro after SPA transition');
      assert.ok(await currentTime() < 378);
    });

    assert.deepEqual(errors, [], 'real browser pages should not report script errors');
  } finally {
    await context.close(); await browser.close();
    delete globalThis.chrome; delete globalThis.CalmPlayers;
  }
});
