// Real installed extension in a fresh Chrome profile; the model server is a local test double.
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { buildExtension } from './extension-build.mjs';
const extension = path.resolve('dist/checks/player-extension');
await buildExtension(extension);
const calls = [], errors = [];
// For a failure message: each request's first line, its size and when it came (s since the first).
// Pictures of the popup and settings, for a person to look at (nothing reads them). Not on Windows:
// Chromium there sometimes crashes drawing a large page (renderer access violation on GitHub's
// runners, 2026-12-14, the full-page settings screenshot; see check:chatgpt in the workflow).
async function keepScreenshots(popup, settings) {
  if (process.platform === 'win32') return;
  await popup.locator('body').screenshot({ path: 'dist/checks/popup.png' });
  await settings.screenshot({ path: 'dist/checks/settings.png', fullPage: true });
}
const callList = () => calls.map(c => `${c.cues[0].text}×${c.cues.length}@${((c.at - calls[0].at) / 1000).toFixed(1)}`).join(', ');
let releaseFirst, releasedAt = 0, firstAborted = false, inflight = 0, mostAtOnce = 0;
// The first request is held to check what happens while every slot is out. The extension gives a
// paid request 25 s (background.js), then retries it: the hold ends after 20 s at the latest (a slow
// runner takes longer over the checks below), and they judge only what came while it held.
const HOLD = 20000;
const held = () => calls.filter(c => !releasedAt || c.at < releasedAt);
// describe(): what the page says, for the failure message.
async function waitForCall(count, describe = async () => '') {
  const deadline = Date.now() + 45000; // a slow CI runner (macOS) takes a while to open the page
  while (calls.length < count && Date.now() < deadline) await delay(50);
  if (calls.length < count) assert.fail(`Expected at least ${count} model requests, got ${calls.length}: ${await describe().catch(error => error.message)}`);
}
const vtt = 'WEBVTT\n\n' + Array.from({ length: 600 }, (_, i) => {
  const timestamp = s => `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}.000`;
  return `${timestamp(i * 3)} --> ${timestamp(i * 3 + 3)}\nDialogue ${i}\n`;
}).join('\n');
const server = http.createServer(async (req, res) => {
  if (req.url === '/v1/chat/completions') {
    if (req.headers.authorization === 'Bearer wrong-key') { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end('{"error":{"message":"bad key"}}'); }
    assert.equal(req.headers.authorization, 'Bearer synthetic-api-key');
    assert.equal(req.headers.cookie, undefined, 'API requests must not carry browser login cookies');
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks)), prompt = JSON.parse(body.messages.at(-1).content);
    // Connect in settings sends one test line; only subtitle requests are counted and held.
    const connectionTest = prompt.cues.length === 1 && prompt.cues[0].id === 'test';
    if (!connectionTest) calls.push({ ...prompt, at: Date.now() });
    inflight++; mostAtOnce = Math.max(mostAtOnce, inflight); res.on('close', () => { inflight--; });
    // A little latency, as a real translator has, so requests out at once overlap.
    if (!connectionTest) await new Promise(resolve => setTimeout(resolve, 40));
    if (!connectionTest && calls.length === 1) {
      res.on('close', () => { if (!res.writableEnded) firstAborted = true; });
      await new Promise(resolve => { releaseFirst = () => { releasedAt ||= Date.now(); resolve(); }; setTimeout(releaseFirst, HOLD); });
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ segments: prompt.cues.map(c => ({ id: c.id, text: `Translated ${c.text}` })) }) } }], usage: { prompt_tokens: 30, completion_tokens: 20 } }));
  }
  if (req.url === '/demo') { res.setHeader('Content-Type', 'text/html'); return res.end(`<html><title>Test episode</title><video id="demo-video" width="960" height="540" src="/demo.mp4"><track kind="subtitles" srclang="en" src="/demo.vtt" default></video></html>`); }
  if (req.url === '/demo.vtt') { res.setHeader('Content-Type', 'text/vtt'); return res.end(vtt); }
  if (req.url === '/demo.mp4') { res.setHeader('Content-Type', 'video/mp4'); return res.end(await readFile(new URL('../tests/fixtures/demo.mp4', import.meta.url))); }
  res.writeHead(404); res.end();
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
await writeFile(path.join(extension, 'browser-test-clock.js'), `globalThis.__testPlayback = { time: 900, paused: false, seeking: false }; Object.defineProperties(HTMLMediaElement.prototype, { duration: { configurable: true, get: () => 1800 }, currentTime: { configurable: true, get: () => globalThis.__testPlayback.time, set: time => { globalThis.__testPlayback.time = time; } }, paused: { configurable: true, get: () => globalThis.__testPlayback.paused }, seeking: { configurable: true, get: () => globalThis.__testPlayback.seeking }, play: { configurable: true, value: async () => { globalThis.__testPlayback.paused = false; } }, pause: { configurable: true, value: () => { globalThis.__testPlayback.paused = true; } } });`);
const context = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
// A loaded CI runner (macOS, Windows) is several times slower than a desktop.
context.setDefaultTimeout(60000);
context.on('console', message => {
  if (/Content Security Policy/i.test(message.text())) errors.push(message.text());
});
try {
  let worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const id = new URL(worker.url()).hostname;
  await worker.evaluate(() => chrome.scripting.registerContentScripts([{ id: 'test-clock', matches: ['http://127.0.0.1/*'], js: ['browser-test-clock.js'], runAt: 'document_start', world: 'ISOLATED', persistAcrossSessions: false }]));
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
  const settings = await context.newPage(); await settings.goto(`chrome-extension://${id}/settings.html#custom`);
  await settings.locator('#baseUrl').fill(base + '/v1'); await settings.locator('#model').fill('fixture-model');
  await settings.locator('#key').fill('synthetic-api-key');
  await settings.getByRole('button', { name: 'Connect', exact: true }).click();
  await settings.getByText('Connected. Now using Other or local server.').waitFor();
  // The key is saved encrypted: nothing in extension storage holds it in plain text.
  const stored = async () => JSON.stringify(await worker.evaluate(async () => ({ local: await chrome.storage.local.get(null), session: await chrome.storage.session.get(null) })));
  assert.doesNotMatch(await stored(), /synthetic-api-key/);
  assert.match(await stored(), /"sealed"/);
  const savedKey = () => settings.evaluate(async () => (await chrome.runtime.sendMessage({ type: 'profiles' })).data.custom);
  assert.equal((await savedKey()).keyHint, '-key');
  await settings.locator('#keySaved', { hasText: '•••• -key' }).waitFor();
  // A key that fails its test line is reported and never replaces the working one.
  await settings.locator('#changeKey').click();
  await settings.locator('#key').fill('wrong-key'); await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await settings.locator('#result[data-tone=error]', { hasText: 'the key was not accepted' }).waitFor();
  assert.equal((await savedKey()).keyHint, '-key'); assert.doesNotMatch(await stored(), /wrong-key/);
  assert.equal(await settings.locator('[data-provider=custom] .state').innerText(), 'In use');
  await context.addCookies([{ name: 'browserSession', value: 'must-not-be-forwarded', url: base }]);
  // One request at a time first, so the held request and the seeks around it are deterministic;
  // concurrency is checked after it (Settings → Requests at once).
  // A click on the name beside a list or a slider, or on the empty space after it, does nothing.
  const namesAreText = async (page, ids) => {
    for (const name of ids) {
      const label = page.locator(`label[for=${name}]`); await label.scrollIntoViewIfNeeded(); const box = await label.boundingBox();
      for (const x of [box.x + 5, box.x + box.width - 3]) {
        await page.evaluate(() => document.activeElement.blur()); await page.mouse.click(x, box.y + box.height / 2);
        assert.notEqual(await page.evaluate(() => document.activeElement.id), name, `A click on the name of ${name} must not reach it`);
      }
    }
  };
  await namesAreText(settings, ['target', 'concurrency', 'fontSize', 'subtitleOffset', 'display', 'background']);
  // The palette: a swatch and any other color are saved and drawn; a preset's own color stays that preset; Esc closes it.
  {
    const page = await context.newPage(); await page.goto(`chrome-extension://${id}/settings.html`);
    const saved = () => page.evaluate(async () => (await chrome.storage.local.get('preferences')).preferences?.translationColor);
    const until = async color => { for (let i = 0; i < 50 && await saved() !== color; i++) await page.waitForTimeout(100); assert.equal(await saved(), color); };
    const drawn = () => page.evaluate(() => document.querySelector('#preview #smart-subtitles').style.getPropertyValue('--translated-color'));
    await page.locator('#translationColorMore').click();
    const pink = await page.locator('#translationColorPalette [title="Light pink"]').getAttribute('value');
    await page.locator('#translationColorPalette [title="Light pink"]').click(); await until(pink); assert.equal(await drawn(), pink);
    assert.equal(await page.locator('#translationColor input:checked').count(), 0); assert.equal(await page.locator('#translationColorMore').getAttribute('data-on'), 'true');
    await page.locator('#translationColorAny').fill('#123456'); await until('#123456'); assert.equal(await drawn(), '#123456');
    await page.locator('#translationColorPalette [title="White"]').click(); await until('white'); await page.locator('#translationColor [value=white]:checked').waitFor();
    assert.equal(await page.locator('#resetLook').isVisible(), false);
    for (const [key, value] of [['fontFamily', 'serif'], ['fontWeight', 'bold'], ['textEdge', 'outline']]) {
      await page.selectOption(`#${key}`, value); const stored = () => page.evaluate(async key => (await chrome.storage.local.get('preferences')).preferences?.[key], key);
      for (let i = 0; i < 50 && await stored() !== value; i++) await page.waitForTimeout(100); assert.equal(await stored(), value);
      await page.evaluate(key => chrome.runtime.sendMessage({ type: 'saveSettings', settings: { [key]: 'constructor' } }), key); assert.equal(await stored(), value);
    }
    await page.locator('#resetLook').click(); await page.locator('#resetLook', { hasText: 'Undo' }).waitFor(); assert.equal(await page.locator('#fontFamily').inputValue(), 'standard');
    await page.locator('#translationColorPalette [title="Deep blue"]').click(); await page.locator('#subtitlesResult', { hasText: 'hard to read' }).waitFor();
    const blue = await saved(); await page.locator('#resetLook').click(); await until('white'); await page.locator('#resetLook', { hasText: 'Undo' }).click(); await until(blue);
    await page.locator('#resetLook', { hasText: 'Reset look' }).click(); await until('white'); await page.locator('#translationColorMore').focus();
    await page.locator('#translationColorPalette .swatches [tabindex="0"]').focus(); await page.keyboard.press('ArrowRight'); assert.equal(await page.evaluate(() => document.activeElement.title), 'Gray, 93% light');
    await page.keyboard.press('Escape'); await page.locator('#translationColorPalette').waitFor({ state: 'hidden' });
    await page.evaluate(() => chrome.runtime.sendMessage({ type: 'saveSettings', settings: { translationColor: 'red;}' } })); assert.equal(await saved(), 'white');
    await page.close();
  }
  // Each translator's setup opens right under its own line, as wide as it; the clicked line stays under the pointer
  // and the other column does not move. (Gemini's setup once stood under Claude's line.)
  {
    const page = await context.newPage();
    for (const width of [1440, 1200, 900, 400]) {
      await page.setViewportSize({ width, height: 900 }); await page.goto(`chrome-extension://${id}/settings.html`);
      const providers = await page.locator('.option').evaluateAll(rows => rows.map(r => r.dataset.provider));
      for (const provider of [...providers, ...providers.toReversed()]) {
        const row = page.locator(`[data-provider=${provider}]`); if (await row.getAttribute('aria-expanded') === 'true') continue;
        await row.scrollIntoViewIfNeeded(); const before = await row.boundingBox();
        const beside = () => page.evaluate(x => [...document.querySelectorAll('.option')].filter(r => Math.abs(r.getBoundingClientRect().x - x) > 1).map(r => r.getBoundingClientRect().top + scrollY), before.x);
        const others = width >= 1100 && await row.evaluate(r => !!r.closest('#apiKinds .column')?.querySelector('[aria-expanded=true]')) ? await beside() : null;
        await page.mouse.click(before.x + before.width / 2, before.y + before.height / 2);
        const now = await page.evaluate(() => { const box = e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom }; }, open = document.querySelectorAll('.option[aria-expanded=true]'); return { open: [...open].map(r => r.dataset.provider), row: box(open[0]), detail: box(document.querySelector('#detail')), scrolled: scrollY }; });
        const at = `${provider} at ${width}`;
        assert.deepEqual(now.open, [provider], at);
        assert.ok(Math.abs(now.detail.x - now.row.x) < 1 && Math.abs(now.detail.right - now.row.right) < 1 && Math.abs(now.detail.y - now.row.bottom) < 1, `Setup under its own line: ${at} ${JSON.stringify(now)}`);
        if (others) assert.deepEqual(await beside(), others, `The other column stays: ${at}`);
      }
    }
    await page.close();
  }
  await settings.selectOption('#concurrency', '1'); await settings.locator('#targetResult', { hasText: 'One request at a time.' }).waitFor();
  const page = await context.newPage(); await page.goto(base + '/demo');
  const setPlayback = (time, paused = false, seeking = false) => worker.evaluate(async playback => { const [tab] = await chrome.tabs.query({ url: 'http://127.0.0.1/*' }); await chrome.scripting.executeScript({ target: { tabId: tab.id }, args: [playback], func: playback => { globalThis.__testPlayback = playback; } }); }, { time, paused, seeking });
  const snapshot = () => settings.evaluate(async () => {
    const tabs = await chrome.tabs.query({ url: 'http://127.0.0.1/*' });
    return chrome.tabs.sendMessage(tabs[0].id, { type: 'snapshot' });
  });
  await waitForCall(1, async () => JSON.stringify(await page.evaluate(() => ({ ...document.querySelector('#smart-subtitles')?.dataset }))));
  // Translation starts at the viewer's place: a video opened halfway through starts there.
  // The test clock opens the demo at 900 s (browser-test-clock.js), on line 300.
  assert.equal(calls[0].cues[0].text, 'Dialogue 300', 'starts at the line on screen');
  await setPlayback(1500); await page.waitForTimeout(500);
  await setPlayback(5, true, true); await page.waitForTimeout(500);
  // The only slot is held: the line on screen after the seek goes as one request more.
  assert.equal(calls[1]?.cues[0].text, 'Dialogue 500', 'the line on screen after a seek is sent at once');
  const seekCalls = held().length; assert.ok(seekCalls <= 3, `one request more per seek at most (${seekCalls}: ${callList()})`);
  assert.equal(firstAborted, false, 'a seek must not abort the current API request');
  assert.equal((await snapshot()).translation.working, true);
  // Export is a snapshot: unfinished translations keep every original, without spending quota.
  const partialPopup = await context.newPage(); await partialPopup.goto(`chrome-extension://${id}/popup.html`);
  await page.bringToFront();
  await partialPopup.waitForFunction(() => !document.querySelector('#export').disabled);
  const partialDownload = partialPopup.waitForEvent('download');
  await partialPopup.evaluate(() => document.querySelector('#export').click());
  const partial = await partialDownload;
  assert.equal(partial.suggestedFilename(), 'Test episode - en.txt');
  const partialBytes = await readFile(await partial.path());
  assert.deepEqual([...partialBytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'TXT is UTF-8 with BOM');
  const partialText = partialBytes.toString('utf8');
  assert.equal(partialText, '\uFEFF' + Array.from({ length: 600 }, (_, i) => `Dialogue ${i}`).join(' ') + '\r\n');
  assert.ok(partialText.indexOf('Dialogue 0 ') < partialText.indexOf('Dialogue 599\r\n'));
  assert.equal(held().length, seekCalls, `exporting does not request translations (${callList()})`);
  await partialPopup.close();
  // Settings persist independently and never restart an in-flight translation.
  assert.equal(await settings.locator('#exportTimestamps').isChecked(), false);
  assert.equal(await settings.locator('#exportTranslation').isChecked(), false);
  await settings.locator('#exportTranslation').check();
  await settings.waitForFunction(() => document.querySelector('#exportResult').textContent.includes('The translation: included'));
  await settings.reload();
  // The page fills its controls once the saved settings have been read (slow on a loaded computer).
  await settings.waitForFunction(() => document.querySelector('#exportTranslation').checked, null, { timeout: 15000 });
  assert.equal(await settings.locator('#exportTimestamps').isChecked(), false);
  assert.equal(held().length, seekCalls, `no requests while the only slot is held (${callList()})`);
  assert.equal(firstAborted, false);
  if (releasedAt) console.log(`Slow runner: the held request was let go after ${HOLD / 1000} s, before the checks around it ended; requests after it were not judged.`);
  await settings.selectOption('#concurrency', '4'); await settings.locator('#targetResult', { hasText: 'Up to 4 requests at once.' }).waitFor();
  releaseFirst();
  // A paid translator goes 10 minutes ahead of where the viewer is: at 0:05 to 10:05, at 10:00
  // to 20:00 (3 minutes back), at 20:00 to the end. The whole track is then translated.
  // Settled: nothing out and the count unchanged for a second (the status may still be the last place's).
  const settled = async () => {
    const count = () => page.evaluate(() => { const d = document.querySelector('#smart-subtitles')?.dataset; return d?.running === '0' ? Number(d.translated) : -1; });
    for (let last = -2, since = Date.now(), end = Date.now() + 60000; Date.now() < end; await delay(200)) {
      const now = await count(); if (now !== last) { last = now; since = Date.now(); } else if (now >= 0 && Date.now() - since >= 1000) return;
    }
    throw new Error(`translation did not settle: ${JSON.stringify(await page.evaluate(() => { const d = document.querySelector('#smart-subtitles')?.dataset || {}; return { running: d.running, translated: d.translated, status: d.status, detail: d.detail, failure: d.failure, error: d.error, at: d.at }; }))}`);
  };
  const through = async (paused, ...times) => { for (const time of times) { await setPlayback(time, paused); await page.waitForFunction(t => document.querySelector('#smart-subtitles')?.dataset.at === String(t), time); await settled(); } };
  await setPlayback(5, true); await page.waitForFunction(() => document.querySelector('#smart-subtitles')?.dataset.at === '5'); await settled();
  const early = await page.evaluate(() => Number(document.querySelector('#smart-subtitles').dataset.translated));
  assert.ok(early < 600, `at 0:05 a paid translator stops 10 minutes ahead (${early} lines)`);
  await through(true, 600, 1200);
  await page.waitForFunction(() => Number(document.querySelector('#smart-subtitles')?.dataset.translated) === 600, null, { timeout: 60000 });
  const once = list => { assert.equal(new Set(list).size, list.length, 'each line once'); assert.deepEqual([...list].sort(), Array.from({ length: 600 }, (_, i) => `Dialogue ${i}`).sort()); };
  once(calls.flatMap(p => p.cues.map(c => c.text)));
  assert.ok(mostAtOnce >= 2 && mostAtOnce <= 4, `up to 4 requests at once (most: ${mostAtOnce})`);
  assert.ok(calls.every(p => p.cues.length <= 12), 'requests stay bounded');
  // Context carries the translations accepted by the time a batch goes out (with 4 at once, a
  // neighbour still out has its English only), always the right ones, and no times.
  const carried = calls.flatMap(p => [...p.before, ...p.after].filter(c => c.translation !== undefined));
  assert.ok(carried.length > 0, 'carry accepted earlier translations into later batches');
  assert.ok(carried.every(c => c.translation === `Translated ${c.text}`), 'context translations belong to their lines');
  assert.ok(calls.every(p => [...p.before, ...p.after].every(c => c.start === undefined)), 'context lines are sent without times');
  let before = calls.length; await page.reload(); await setPlayback(900);
  await page.waitForFunction(() => Number(document.querySelector('#smart-subtitles')?.dataset.translated) === 600, null, { timeout: 60000 });
  assert.equal(calls.length, before, 'reloading reuses IndexedDB translations');
  assert.equal((await snapshot()).cache.restored, 600, 'the entire cached track is restored before the translation queue runs');
  await setPlayback(1500);
  await page.waitForFunction(() => document.querySelector('#smart-subtitles')?.dataset.subtitleTime === '1500');
  assert.equal(calls.length, before, 'seeking does not restart completed translation');
  const info = await snapshot(); assert.equal(info.translation.error, ''); assert.equal(info.health.ok, true, `self-checks after seeks: ${JSON.stringify(info.health)}`);
  // Stop the real worker. Completed windows must remain available after it wakes again.
  const cdp = await context.newCDPSession(settings); await cdp.send('ServiceWorker.enable'); await cdp.send('ServiceWorker.stopAllWorkers');
  await page.reload(); worker = context.serviceWorkers().find(w => !w.isClosed?.()) || await context.waitForEvent('serviceworker'); await setPlayback(900); await page.waitForFunction(() => Number(document.querySelector('#smart-subtitles')?.dataset.translated) === 600, null, { timeout: 60000 });
  assert.equal((await savedKey()).keyHint, '-key', 'the saved key still decrypts after the worker restarts');
  assert.equal(calls.length, before, 'a worker restart reuses the entire saved track');
  const builtin = await settings.evaluate(async () => ({ exposed: typeof Translator === 'function', availability: typeof Translator === 'function' ? await Translator.availability({ sourceLanguage: 'en', targetLanguage: 'es' }) : 'unavailable' }));
  console.log('Native browser Translator:', builtin);
  const popup = await context.newPage(); await popup.goto(`chrome-extension://${id}/popup.html`);
  await popup.locator('#target option').first().waitFor({ state: 'attached' }); await namesAreText(popup, ['target', 'provider', 'fontSize', 'playbackRate', 'repeatLine']);
  await popup.locator('#provider').waitFor(); await mkdir('dist/checks', { recursive: true });
  await page.bringToFront();
  await popup.waitForFunction(() => !document.querySelector('#export').disabled);
  const fullDownload = popup.waitForEvent('download');
  await popup.evaluate(() => document.querySelector('#export').click());
  const full = await fullDownload;
  await full.saveAs('dist/checks/export-bilingual.txt');
  const fullText = (await readFile(await full.path())).toString('utf8');
  // The language to translate into starts as the browser's own (Spanish when that is English).
  const target = await settings.evaluate(async () => (await chrome.runtime.sendMessage({ type: 'settings' })).data.target);
  assert.equal(full.suggestedFilename(), `Test episode - en-${target}.txt`);
  assert.doesNotMatch(fullText, /-->|lines translated/);
  assert.match(fullText, /Dialogue 0\r\nTranslated Dialogue 0/);
  assert.match(fullText, /Dialogue 599\r\nTranslated Dialogue 599/);
  assert.doesNotMatch(fullText, /Not translated yet/);
  assert.equal(calls.length, before, 'export uses the current track and saved translations');
  // Changing either setting updates an already-open popup and the next download.
  for (const [timestamps, translation] of [[true, true], [true, false], [false, false]]) {
    await settings.locator('#exportTimestamps').setChecked(timestamps);
    await settings.waitForFunction(v => chrome.runtime.sendMessage({ type: 'settings' }).then(r => r.data.exportTimestamps === v), timestamps);
    await settings.locator('#exportTranslation').setChecked(translation);
    await popup.waitForFunction(v => document.querySelector('#export').getAttribute('aria-label') === (v ? 'Download original and translation (.txt)' : 'Download original subtitles (.txt)'), translation);
    await page.bringToFront();
    const downloaded = popup.waitForEvent('download');
    await popup.evaluate(() => document.querySelector('#export').click());
    const file = await downloaded, text = (await readFile(await file.path())).toString('utf8');
    assert.equal(text.includes('[00:00:00.000 --> 00:00:03.000]'), timestamps);
    assert.equal(text.includes('Translated Dialogue 0'), translation);
    assert.equal(calls.length, before, 'export settings must reuse translations');
    await popup.waitForFunction(() => !document.querySelector('#export').disabled);
  }
  await popup.waitForFunction(() => document.querySelector('#toast').textContent.startsWith('Downloading'));
  await keepScreenshots(popup, settings);
  // Translate this video again: the button only asks, in the card (Cancel keeps everything); the
  // confirmation clears its saved lines and the whole track is translated once more, from the first line.
  await popup.waitForFunction(() => !document.querySelector('#retranslate').disabled);
  await popup.locator('#retranslate').click();
  await popup.locator('#confirm').waitFor();
  assert.match(await popup.locator('#confirmText').innerText(), /Delete this video’s 600 saved translated lines/);
  await popup.locator('#confirmNo').click(); assert.equal(await popup.locator('#confirm').isVisible(), false);
  assert.equal(calls.length, before, 'asking changes nothing');
  await popup.locator('#retranslate').click(); await popup.locator('#confirmYes').click();
  await popup.waitForFunction(() => document.querySelector('#toast').textContent === 'Deleted 600 translated lines. Translating again from where you are.', null, { timeout: 20000 });
  // At 900 s the translator stays within 10 minutes ahead (to 1500 s) and fills in only the 3
  // minutes before (from 720 s): 260 lines, and nothing more, however long it waits.
  const translatedNow = () => page.evaluate(() => Number(document.querySelector('#smart-subtitles')?.dataset.translated));
  await page.waitForFunction(() => Number(document.querySelector('#smart-subtitles')?.dataset.translated) >= 260, null, { timeout: 60000 });
  // (+ at most one batch that started under the 10-minute limit and takes its whole 30 s.)
  await page.waitForTimeout(1500); assert.ok(await translatedNow() <= 272, `nothing older than 3 minutes before the viewer (${await translatedNow()})`);
  // Jumping to 29:50: the end and the 3 minutes before it (25:00 to 26:50, jumped over, waits);
  // going back to the start, then on, translates everything that is left.
  await setPlayback(1790); await page.waitForFunction(() => Number(document.querySelector('#smart-subtitles')?.dataset.translated) >= 320, null, { timeout: 60000 });
  await through(false, 5, 600, 1500);
  await page.waitForFunction(() => Number(document.querySelector('#smart-subtitles')?.dataset.translated) === 600, null, { timeout: 60000 });
  await setPlayback(900);
  const again = calls.slice(before);
  once(again.flatMap(p => p.cues.map(c => c.text)));
  before = calls.length;
  // Size: one slider, with − and +, sizes both lines, in proportion to the picture (pixels on a 720-pixel-high picture).
  const size = () => page.evaluate(() => parseFloat(document.querySelector('#smart-subtitles').style.getPropertyValue('--subtitle-size')));
  const height = await page.evaluate(() => document.querySelector('#smart-subtitles').getBoundingClientRect().height);
  const sizeIs = async (setting, label) => {
    const want = Math.max(12, setting * height / 720);
    try { await page.waitForFunction(v => Math.abs(parseFloat(document.querySelector('#smart-subtitles').style.getPropertyValue('--subtitle-size')) - v) < 0.6, want, { timeout: 5000 }); }
    catch (e) { throw new Error(`${label}: size ${await size()}, expected ${want}`, { cause: e }); }
  };
  await popup.locator('#fontSize').fill('72'); await sizeIs(72, 'slider');
  await popup.locator('#fontSizeDown').click(); await sizeIs(70, 'the − button');
  await popup.locator('#fontSizeUp').click(); await popup.locator('#fontSizeUp').click(); await sizeIs(74, 'the + button');
  assert.equal(await popup.locator('#fontSizeValue').innerText(), '74');
  await popup.locator('#fontSize').fill('60'); await sizeIs(60, 'slider again');
  // Playback speed: the popup's slider sets the video, survives the player resetting it, and
  // leaves a speed picked in the player's own controls alone until the slider moves again.
  const rate = () => page.evaluate(() => document.querySelector('video').playbackRate);
  // On a timeout, say where the speed stopped: the slider, the saved setting or the video.
  const rateIs = async value => {
    try { await page.waitForFunction(v => document.querySelector('video').playbackRate === v, value, { timeout: 5000 }); }
    catch (e) {
      const stored = await settings.evaluate(async () => (await chrome.storage.local.get('preferences')).preferences?.playbackRate).catch(String);
      const shown = await settings.evaluate(async () => { const [tab] = await chrome.tabs.query({ url: '*://*/demo*' }); const d = await chrome.tabs.sendMessage(tab.id, { type: 'diagnostics' }); return { setting: d.settings?.playbackRate, video: d.video?.playbackRate }; }).catch(e => String(e));
      throw new Error(`speed ${value} not reached: video ${await rate()}, slider ${await popup.locator('#playbackRate').inputValue()}, label ${await popup.locator('#playbackRateValue').innerText()}, saved ${stored}, page ${JSON.stringify(shown)}`, { cause: e });
    }
  };
  assert.equal(await popup.locator('#playbackRateValue').innerText(), '1×'); assert.equal(await rate(), 1);
  await popup.locator('#playbackRate').fill('1.25'); await rateIs(1.25);
  assert.equal(await popup.locator('#playbackRateValue').innerText(), '1.25×');
  await page.evaluate(() => { document.querySelector('video').playbackRate = 1; }); await rateIs(1.25);
  // A change right after the viewer's own click (the player's menu) is theirs and stays; one without (a player resetting) is not.
  await page.mouse.click(2, 2); await page.evaluate(() => { document.querySelector('video').playbackRate = 1.5; }); await delay(1500); assert.equal(await rate(), 1.5, 'the player\'s own speed choice is kept');
  await popup.locator('#playbackRate').fill('0.75'); await rateIs(0.75);
  await popup.locator('#playbackRateUp').click(); await rateIs(0.8);
  await popup.locator('#playbackRateDown').click(); await popup.locator('#playbackRateDown').click(); await rateIs(0.7);
  assert.equal(await popup.locator('#playbackRateValue').innerText(), '0.7×');
  await popup.locator('#playbackRate').fill('2'); await rateIs(2); assert.equal(await popup.locator('#playbackRateUp').isDisabled(), true, '+ stops at 2×');
  const saved = async value => (await settings.evaluate(async v => (await chrome.runtime.sendMessage({ type: 'saveSettings', settings: { playbackRate: v } })).data.playbackRate, value));
  assert.equal(await saved(3.7), 2); assert.equal(await saved(0.53), 0.55); assert.equal(await saved(0.1), 0.5);
  await rateIs(0.5); assert.equal(await saved(1), 1); await rateIs(1);
  // Speed keys use the actual player rate, persist it and update an already open popup.
  await popup.locator('#playbackRate').blur();
  await page.bringToFront();
  const speedKey = async (key, value) => {
    await page.keyboard.press(key);
    try { await rateIs(value); } catch (error) { assert.equal(await rate(), value, `Speed after ${key}: ${error.message}`); }
    await popup.waitForFunction(v => document.querySelector('#playbackRateValue').value === `${Number(v.toFixed(2))}×`, value);
    assert.equal((await snapshot()).settings.playbackRate, value);
  };
  await speedKey('=', 1.05); await speedKey('-', 1);
  await speedKey('Shift+Equal', 1.05);
  await speedKey('NumpadAdd', 1.1); await speedKey('NumpadSubtract', 1.05);
  await speedKey('r', 1);
  await page.mouse.click(2, 2); await page.evaluate(() => { document.querySelector('video').playbackRate = 1.5; });
  await speedKey('-', 1.45);
  await speedKey('r', 1);
  await page.mouse.click(2, 2); await page.evaluate(() => { document.querySelector('video').playbackRate = 1.5; });
  await speedKey('r', 1); // saved 1× must still override a different player rate
  await page.keyboard.press('='); await page.keyboard.press('='); await page.keyboard.press('='); await rateIs(1.15);
  // The keys save one after another; a setting saved before the last of them lands would be overwritten by it.
  await settings.waitForFunction(async () => (await chrome.storage.local.get('preferences')).preferences?.playbackRate === 1.15);
  assert.equal(await saved(2), 2); await rateIs(2); await speedKey('=', 2); await speedKey('-', 1.95);
  assert.equal(await saved(0.5), 0.5); await rateIs(0.5); await speedKey('-', 0.5); await speedKey('=', 0.55);
  await speedKey('r', 1);
  // Typing (including inputs inside shadow DOM), IME and browser shortcuts are left alone.
  await page.evaluate(() => {
    for (const tag of ['input', 'textarea', 'select', 'div']) {
      const element = document.createElement(tag); element.id = `typing-${tag}`;
      if (tag === 'div') element.contentEditable = 'true';
      document.body.append(element);
    }
    const host = document.createElement('div'); host.id = 'typing-shadow'; document.body.append(host);
    host.attachShadow({ mode: 'open' }).append(document.createElement('input'));
  });
  for (const selector of ['#typing-input', '#typing-textarea', '#typing-select', '#typing-div', '#typing-shadow input']) {
    await page.locator(selector).focus(); await page.keyboard.press('=');
  }
  await page.locator('#typing-input').blur();
  const ignoredKeys = await page.evaluate(() => [
    { ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }, { isComposing: true }, { repeat: true },
  ].map(extra => {
    const event = new KeyboardEvent('keydown', { key: '=', code: 'Equal', bubbles: true, cancelable: true, ...extra });
    window.dispatchEvent(event); return event.defaultPrevented;
  }));
  assert.deepEqual(ignoredKeys, Array(6).fill(false));
  await delay(300); assert.equal(await rate(), 1);
  await page.evaluate(() => { document.querySelectorAll('[id^="typing-"]').forEach(element => element.remove()); });
  // A missing subtitle clock does not block speed; ads and the extension's off switch do.
  const playerMode = mode => worker.evaluate(async mode => {
    const [tab] = await chrome.tabs.query({ url: 'http://127.0.0.1/*' });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, args: [mode], func: mode => {
      const site = globalThis.SubtitleSite;
      globalThis.__speedTestSite ||= { adBreak: site.adBreak, subtitleTime: site.subtitleTime };
      site.adBreak = mode === 'ad' ? () => true : globalThis.__speedTestSite.adBreak;
      site.subtitleTime = mode === 'unknown' ? () => NaN : globalThis.__speedTestSite.subtitleTime;
    } });
  }, mode);
  await playerMode('unknown'); await delay(200); await speedKey('=', 1.05);
  await playerMode('ad'); await rateIs(1); await page.keyboard.press('='); await delay(300);
  assert.equal(await rate(), 1); assert.equal((await snapshot()).settings.playbackRate, 1.05);
  await playerMode('normal'); await rateIs(1.05); await speedKey('r', 1);
  await settings.evaluate(async () => chrome.runtime.sendMessage({ type: 'saveSettings', settings: { enabled: false } }));
  await page.keyboard.press('='); await delay(300); assert.equal(await rate(), 1);
  await settings.evaluate(async () => chrome.runtime.sendMessage({ type: 'saveSettings', settings: { enabled: true } }));
  // Shadowing on the demo's lines (each 3 s, back to back): pause near each line's end, A/S/D
  // on the video, and each line played again before moving on.
  await page.bringToFront();
  const playback = () => worker.evaluate(async () => { const [tab] = await chrome.tabs.query({ url: 'http://127.0.0.1/*' }); return (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => globalThis.__testPlayback }))[0].result; });
  const playbackIs = async (time, paused) => { const deadline = Date.now() + 5000; let seen; while (Date.now() < deadline) { seen = await playback(); if (Math.abs(seen.time - time) < 0.001 && seen.paused === paused) return; await delay(50); } assert.fail(`expected ${time} ${paused ? 'paused' : 'playing'}, saw ${JSON.stringify(seen)}`); };
  const shadowing = changes => settings.evaluate(async c => (await chrome.runtime.sendMessage({ type: 'saveSettings', settings: c })).data, changes);
  await shadowing({ pauseAfterLine: true, repeatLine: 1 });
  await setPlayback(901.6); await delay(1200); await setPlayback(902.95); await playbackIs(902.95, true);
  // A player that starts again by itself right after the pause is paused again.
  await setPlayback(902.95); await playbackIs(902.95, true);
  assert.equal((await snapshot()).line.resumedByPlayer, 1);
  // One line at a time: Space after a line plays the next one, Backspace the previous one; Space
  // in the middle of a line is the player's own.
  await page.keyboard.press('Space'); await playbackIs(903, false);
  await page.keyboard.press('Backspace'); await playbackIs(900, false);
  await setPlayback(901); await delay(300); await page.keyboard.press('Space'); await delay(300); await playbackIs(901, false);
  await page.keyboard.press('p'); await delay(500); assert.equal((await snapshot()).settings.pauseAfterLine, false);
  await page.keyboard.press('p'); await delay(500); assert.equal((await snapshot()).settings.pauseAfterLine, true);
  await page.keyboard.press('s'); await playbackIs(900, false);
  await setPlayback(901.6); await delay(1200); await setPlayback(902.95); await playbackIs(902.95, true);
  await page.keyboard.press('d'); await playbackIs(903, false);
  await page.keyboard.press('a'); await playbackIs(900, false);
  await page.keyboard.press('a'); await playbackIs(897, false);
  await shadowing({ pauseAfterLine: false, repeatLine: 2 });
  await setPlayback(901.6); await delay(1200); await setPlayback(902.95); await playbackIs(900, false);
  await setPlayback(901.6); await delay(1200); await setPlayback(902.95); await delay(1200); await playbackIs(902.95, false);
  assert.equal((await shadowing({ repeatLine: 4 })).repeatLine, 2, 'only the offered repeat counts are saved');
  await shadowing({ pauseAfterLine: false, repeatLine: 1 });
  // Use a genuine directory handle; only the chooser is replaced by an origin-private fixture.
  // Handles and files must survive worker restart, and disk data must restore a missing browser cache.
  const fileSystemSupport = await settings.evaluate(() => typeof showDirectoryPicker);
  assert.equal(fileSystemSupport, 'function', 'folder selection is available in the full Settings tab');
  await settings.evaluate(() => { window.showDirectoryPicker = async () => navigator.storage.getDirectory(); });
  await settings.locator('#chooseFolder').click();
  await settings.getByText('Folder connected. Translations are saved there from now on.', { exact: true }).waitFor();
  await page.waitForFunction(() => Number(document.querySelector('#smart-subtitles')?.dataset.translated) === 600);
  const diskData = () => settings.evaluate(async () => {
    const { cacheFolder } = await import('./cache.js');
    const root = await cacheFolder(), dir = await root.getDirectoryHandle('smart-subtitles-db');
    const files = []; for await (const [name] of dir.entries()) files.push(name);
    const read = async prefix => JSON.parse(await (await (await dir.getFileHandle(files.find(name => name.startsWith(prefix)))).getFile()).text());
    return { files, source: await read('source-'), translations: await read('translation-') };
  });
  const disk = await diskData();
  assert.equal(disk.source.cues.length, 600); assert.equal(disk.source.cues[0].text, 'Dialogue 0');
  assert.equal(Object.keys(disk.translations.lines).length, 600);
  assert.equal(disk.translations.identity.target, target);
  assert.doesNotMatch(JSON.stringify(disk), /synthetic-api-key|sealed|Bearer/);
  await settings.evaluate(async () => {
    const { clearCache, cacheFolder } = await import('./cache.js'); await clearCache();
    const dir = await (await cacheFolder()).getDirectoryHandle('smart-subtitles-db');
    const stream = await (await dir.getFileHandle('keep-unrelated.txt', { create: true })).createWritable();
    await stream.write('Keep this file'); await stream.close();
  });
  await cdp.send('ServiceWorker.stopAllWorkers');
  await page.reload();
  worker = context.serviceWorkers().find(w => !w.isClosed?.()) || await context.waitForEvent('serviceworker');
  await page.waitForFunction(() => Number(document.querySelector('#smart-subtitles')?.dataset.translated) === 600, null, { timeout: 10000 });
  assert.equal((await snapshot()).cache.storage, 'folder'); assert.equal((await snapshot()).cache.restored, 600);
  assert.equal(calls.length, before, 'the selected directory and its database restore without a translation request');
  await settings.evaluate(async () => {
    const { cacheFolder } = await import('./cache.js');
    const dir = await (await cacheFolder()).getDirectoryHandle('smart-subtitles-db');
    for await (const [name] of dir.entries()) if (name.startsWith('translation-')) {
      const stream = await (await dir.getFileHandle(name)).createWritable(); await stream.write('{damaged'); await stream.close();
    }
    await chrome.runtime.sendMessage({ type: 'cacheFolderChanged' });
  });
  await page.waitForFunction(() => /folder is damaged/.test(document.querySelector('#smart-subtitles')?.dataset.error || ''));
  assert.equal((await snapshot()).popup.action, 'database', 'database failures lead to folder settings, not account sign-in');
  assert.equal(calls.length, before, 'a damaged database pauses instead of silently buying another translation');
  await settings.evaluate(async disk => {
    const { cacheFolder } = await import('./cache.js');
    const dir = await (await cacheFolder()).getDirectoryHandle('smart-subtitles-db');
    const name = disk.files.find(name => name.startsWith('translation-'));
    const stream = await (await dir.getFileHandle(name)).createWritable(); await stream.write(JSON.stringify(disk.translations)); await stream.close();
    await chrome.runtime.sendMessage({ type: 'cacheFolderChanged' });
  }, disk);
  await page.waitForFunction(() => document.querySelector('#smart-subtitles')?.dataset.translated === '600');
  // Each paid reply's tokens are added to the month (the fixture model has no price: tokens only).
  const spent = await settings.evaluate(async () => (await chrome.runtime.sendMessage({ type: 'spending' })).data.byProvider.custom);
  assert.ok(spent?.requests > 0 && spent.output === spent.requests * 20 && spent.input === spent.requests * 30 && spent.usd === 0 && spent.unpriced === spent.requests, `spending recorded per reply: ${JSON.stringify(spent)}`);
  // Another copy of the extension, newer, on the same page: this one steps aside (hidden, no keys), then takes over again when it goes.
  await page.evaluate(() => { const other = document.createElement('div'); other.id = 'smart-subtitles'; other.dataset.version = '99.0.0'; other.dataset.runtime = 'z'; document.body.append(other); });
  await page.waitForFunction(() => { const ours = [...document.querySelectorAll('#smart-subtitles')].find(e => e.dataset.runtime !== 'z'); return ours?.style.display === 'none' && ours.dataset.status === 'Another copy of Quill Subtitles is on'; });
  await page.evaluate(() => document.querySelector('[data-runtime="z"]').remove());
  await page.waitForFunction(() => { const ours = document.querySelector('#smart-subtitles'); return ours.dataset.status !== 'Another copy of Quill Subtitles is on' && ours.style.display === 'block'; }, null, { timeout: 15000 });
  // Content scripts cannot read provider credentials from extension storage.
  const isolated = await worker.evaluate(async () => { const [tab] = await chrome.tabs.query({ url: 'http://127.0.0.1/*' }); return chrome.scripting.executeScript({ target: { tabId: tab.id }, func: async () => {
    for (const area of ['local', 'session']) { try { await chrome.storage[area].get(null); return false; } catch {} } return true;
  } }); });
  assert.equal(isolated[0].result, true, 'API profiles are restricted to trusted extension contexts');
  const restricted = await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'http://127.0.0.1/*' });
    return chrome.scripting.executeScript({ target: { tabId: tab.id }, func: async () => {
      const results = [];
      for (const message of [{ type: 'profiles' }, { type: 'chatgptAccount', action: 'status' }, { type: 'saveSettings', settings: { provider: 'chatgpt' } }, { type: 'clearCache' }, { type: 'spending' }]) results.push(await chrome.runtime.sendMessage(message));
      return results;
    } });
  });
  assert.ok(restricted[0].result.every(reply => !reply.ok && /Settings page only/.test(reply.error)), 'video content scripts cannot access accounts, keys, or privileged settings');
  // Exceed the old 30,000-line limit and verify the new capacity and its user-facing count.
  await settings.evaluate(async () => {
    const { writeCache } = await import('./cache.js');
    const keys = Array.from({ length: 30500 }, (_, i) => 'capacity-fixture-' + i);
    await writeCache(keys, keys.map(key => ({ sourceIds: [key], text: 'Saved translation', start: 0, end: 1 })));
  });
  const stats = await settings.evaluate(async () => (await chrome.runtime.sendMessage({ type: 'cacheStats' })).data);
  assert.equal(stats.limit, 100000); assert.equal(stats.count, 31100);
  await settings.reload(); await settings.getByText('31,100 lines', { exact: false }).waitFor();
  await settings.locator('#clear').click(); await settings.locator('#cancelClear').click();
  assert.equal((await settings.evaluate(async () => (await chrome.runtime.sendMessage({ type: 'cacheStats' })).data)).count, 31100);
  await settings.locator('#clear').click(); await settings.locator('#confirmClear').click(); await settings.getByText('Saved translations cleared.', { exact: true }).waitFor();
  await waitForCall(before + 1);
  await settings.evaluate(async () => {
    const { cacheFolder } = await import('./cache.js');
    const dir = await (await cacheFolder()).getDirectoryHandle('smart-subtitles-db');
    const kept = await (await (await dir.getFileHandle('keep-unrelated.txt')).getFile()).text();
    if (kept !== 'Keep this file') throw new Error('Clearing translations changed an unrelated file');
  });
  // The test video's page reports how far it got (every 30 s while playing, on a pause, on leaving).
  await setPlayback(1200, true); await page.waitForTimeout(1000);
  const watched = await settings.evaluate(async () => {
    const db = await new Promise(resolve => { const r = indexedDB.open('smart-subtitles'); r.onsuccess = () => resolve(r.result); });
    const all = await new Promise(resolve => { const r = db.transaction('tracks').objectStore('tracks').getAll(); r.onsuccess = () => resolve(r.result); });
    db.close(); return all.map(({ kind, length, furthest, paid }) => ({ kind, length, furthest, paid }));
  });
  assert.ok(watched.some(t => t.kind === 'video' && t.furthest >= 1199 && t.length === 1800 && t.paid), JSON.stringify(watched) + ' ' + 'the page reports its place and length for the clean-up order');
  // A full cache loses whole videos, those least likely to be watched again first: here a Short, then
  // a finished video made by the free translator; an unfinished paid one and lines from before
  // tracks were recorded stay once the cache is back under its target.
  // The test video in another tab may still be saving lines: its track is kept out of the order and
  // the limits are set from what the database holds just before.
  const cleaned = await settings.evaluate(async () => {
    const { writeCache, trackWatched, cleanUp, clearCache } = await import('./cache.js');
    await clearCache();
    const lines = (name, n) => Array.from({ length: n }, (_, i) => `${name}-${i}`), save = (keys, track) => writeCache(keys, keys.map(key => ({ sourceIds: [key], text: 'Saved', start: 0, end: 1 })), track);
    const key = c => c.repeat(64);
    await save(lines('legacy', 20));
    await save(lines('short', 30), { key: key('a'), paid: true }); await trackWatched(key('a'), { kind: 'short', length: 40, at: 40 });
    await save(lines('finished', 30), { key: key('b'), paid: false }); await trackWatched(key('b'), { kind: 'video', length: 2700, at: 2650 });
    await save(lines('midway', 30), { key: key('c'), paid: true }); await trackWatched(key('c'), { kind: 'video', length: 2700, at: 900 });
    const db = await new Promise(resolve => { const r = indexedDB.open('smart-subtitles'); r.onsuccess = () => resolve(r.result); });
    const read = (store, work) => new Promise(resolve => { const r = work(db.transaction(store).objectStore(store)); r.onsuccess = () => resolve(r.result); });
    const mine = new Set(['a', 'b', 'c'].map(key)), keep = new Set((await read('tracks', s => s.getAllKeys())).filter(k => !mine.has(k)));
    const total = await read('lines', s => s.count());
    // 70 out: the Short (30), the finished video (30), then 10 of the oldest lines from before tracks.
    const result = await cleanUp({ limit: total - 1, target: total - 70, now: Date.now() + 30 * 86400_000, keep });
    const tracks = (await read('tracks', s => s.getAllKeys())).filter(k => mine.has(k)).map(k => k[0]);
    const legacy = await Promise.all(['legacy-0', 'legacy-19'].map(k => read('lines', s => s.get(k)).then(Boolean)));
    const midway = await read('lines', s => s.index('track').count(key('c')));
    db.close(); await clearCache();
    return { removed: result.removed, tracks, legacy, midway };
  });
  assert.deepEqual(cleaned, { removed: 70, tracks: ['c'], legacy: [false, true], midway: 30 }, 'the Short and the finished free video go first, whole, then the oldest lines from before tracks');
  await settings.locator('[data-provider=builtin]').click(); await settings.locator('#use').click();
  await settings.getByText('Now using Chrome.').waitFor();
  const chosen = await settings.evaluate(async () => {
    const ask = message => chrome.runtime.sendMessage(message), saved = (await ask({ type: 'profiles' })).data.custom;
    const testing = ask({ type: 'connectProfile', provider: 'custom', profile: { baseUrl: saved.baseUrl, model: saved.model, key: '' } });
    await ask({ type: 'saveSettings', settings: { provider: 'builtin' } });
    const { ok } = await testing, provider = (await ask({ type: 'settings' })).data.provider;
    return { ok, provider };
  });
  assert.deepEqual(chosen, { ok: true, provider: 'builtin' }, 'a translator chosen during a test stays chosen');
  // A provider removed while a newer key for it is being tested stays removed.
  const raced = await settings.evaluate(async () => {
    const ask = message => chrome.runtime.sendMessage(message), saved = (await ask({ type: 'profiles' })).data.custom;
    const testing = ask({ type: 'connectProfile', provider: 'custom', profile: { baseUrl: saved.baseUrl, model: saved.model, key: '' } });
    await ask({ type: 'removeProfile', provider: 'custom' });
    const { ok, code } = await testing; return { ok, code, left: !!(await ask({ type: 'profiles' })).data.custom, provider: (await ask({ type: 'settings' })).data.provider };
  });
  assert.deepEqual(raced, { ok: false, code: 'cancelled', left: false, provider: 'builtin' });
  await popup.reload(); await popup.locator('body:not([inert]) #provider').waitFor();
  assert.equal(await popup.locator('#provider').inputValue(), 'builtin');
  // A choice made with the arrow keys counts once the viewer rests on it: passing over a translator that is not set
  // up opens nothing and saves nothing, and is offered instead.
  const arrowTo = (page, id, value) => page.evaluate(([id, value]) => { const s = document.getElementById(id); s.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' })); s.value = value; s.dispatchEvent(new Event('change')); }, [id, value]);
  const preferences = () => worker.evaluate(async () => (await chrome.storage.local.get('preferences')).preferences), pages = context.pages().length, targetBefore = (await preferences()).target;
  await arrowTo(popup, 'provider', 'openai'); await popup.getByRole('button', { name: 'Set up OpenAI' }).waitFor();
  assert.equal((await preferences()).provider, 'builtin'); assert.equal(context.pages().length, pages, 'no page opened by an arrow key');
  await arrowTo(popup, 'provider', 'builtin'); await popup.getByRole('button', { name: 'Set up OpenAI' }).waitFor({ state: 'hidden' });
  await arrowTo(settings, 'target', 'af'); await arrowTo(settings, 'target', 'fr');
  assert.equal((await preferences()).target, targetBefore, 'a language passed over is not saved');
  await settings.locator('#targetResult', { hasText: 'Translating into French.' }).waitFor(); assert.equal((await preferences()).target, 'fr');
  // An open list: what is picked in it with the keyboard counts at once, and Escape closes the list alone.
  await settings.bringToFront(); await settings.locator('[data-provider=gemini]').click();
  await settings.locator('#modelChoice').click(); assert.equal(await settings.locator('#modelChoice').evaluate(e => e.matches(':open')), true, 'the list opens');
  await settings.keyboard.press('Escape'); await settings.waitForTimeout(150);
  assert.deepEqual(await settings.evaluate(() => [document.getElementById('modelChoice').matches(':open'), document.querySelector('[data-provider=gemini]').getAttribute('aria-expanded')]), [false, 'true'], 'Escape closes the list, not the setup');
  await settings.locator('#fontWeight').click(); await settings.keyboard.press('ArrowDown'); await settings.keyboard.press('Enter');
  assert.equal(await settings.locator('#fontWeight').getAttribute('data-pending'), null, 'a choice in an open list does not wait');
  await settings.waitForFunction(async () => (await chrome.storage.local.get('preferences')).preferences.fontWeight === 'bold');
  await settings.selectOption('#fontWeight', 'semibold');
  // Asking to remove one provider never carries over to the next one's button, nor does its Thinking level.
  await settings.evaluate(() => { const r = document.getElementById('remove'); r.closest('.saved').hidden = false; });
  await settings.locator('[data-provider=claude]').click();
  await settings.locator('#cloudEffort').evaluate(e => { e.value = 'max'; });
  await settings.evaluate(() => { document.getElementById('keySaved').hidden = false; document.getElementById('remove').click(); });
  assert.equal(await settings.locator('#remove').getAttribute('data-confirm'), 'true');
  await settings.locator('[data-provider=openai]').click();
  assert.equal(await settings.locator('#remove').getAttribute('data-confirm'), null); assert.equal(await settings.locator('#cloudEffort').inputValue(), 'low');
  // A server address that is not one is answered in words.
  await settings.locator('[data-provider=custom]').click(); await settings.locator('#baseUrl').fill('foo'); await settings.locator('#connect').click();
  await settings.locator('#result[data-tone=error]', { hasText: 'not a complete address' }).waitFor();
  await keepScreenshots(popup, settings);
  assert.deepEqual(errors, []);
  if (process.env.CHECK_TRACE) (await import("node:fs")).writeFileSync(process.env.CHECK_TRACE, calls.map(p => `${p.cues[0].text.split(" ")[1]}:${p.cues.length}`).join(" "));
  console.log(`Extension passed: direct API, sequential 30-minute track, seeks during an active request, paused playback, cache after reload and worker restart, playback speed, shadowing, popup and settings (${calls.length} bounded model requests, at most ${mostAtOnce} at once; lines per request: ${Object.entries(calls.reduce((h, p) => (h[p.cues.length] = (h[p.cues.length] || 0) + 1, h), {})).map(([n, c]) => `${n}×${c}`).join(" ")}).`);
} finally { releaseFirst?.(); await context.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
