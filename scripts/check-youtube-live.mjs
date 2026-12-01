// Real public YouTube + production extension in an isolated test profile. No mocked captions,
// translation API, user profile or credentials. Browser translation may need a language pack.
import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { buildExtension } from './extension-build.mjs';
const extension = path.resolve('dist/checks/youtube-live-extension');
await buildExtension(extension);
await mkdir('dist/checks', { recursive: true });
const videoId = process.argv[2] || '1bx4HoMcoNQ';
if (!/^[\w-]{11}$/.test(videoId)) throw new Error('Supply a YouTube video ID');
const report = { at: new Date().toISOString(), video: videoId, realYouTube: true, mockedServices: false, checks: {}, captionResponses: [] };
const context = await chromium.launchPersistentContext('', { channel: 'chromium', headless: process.env.YOUTUBE_HEADED !== '1',
  ignoreDefaultArgs: ['--disable-component-update', '--disable-background-networking'],
  args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--enable-features=Translate,OptimizationHints', '--component-updater=fast-update'] });
let page;
try {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const id = new URL(worker.url()).hostname;
  const settings = await context.newPage(); await settings.goto(`chrome-extension://${id}/settings.html`);
  page = await context.newPage();
  page.on('response', async response => {
    const url = new URL(response.url()); if (url.pathname !== '/api/timedtext') return;
    const text = await response.text().catch(() => '');
    report.captionResponses.push({ status: response.status(), language: url.searchParams.get('lang'), kind: url.searchParams.get('kind'), format: url.searchParams.get('fmt'),
      parameters: [...url.searchParams.keys()], length: text.length, type: response.headers()['content-type'],
      jsonEvents: /^\s*\{/.test(text) ? (() => { try { return JSON.parse(text).events?.length; } catch { return null; } })() : null });
  });
  await page.goto('https://www.youtube.com/watch?v=' + videoId, { waitUntil: 'domcontentloaded' });
  await page.locator('#movie_player video.html5-main-video').waitFor({ timeout: 30000 });
  const snapshot = () => worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://www.youtube.com/watch*' });
    return chrome.tabs.sendMessage(tab.id, { type: 'snapshot' }, { frameId: 0 });
  });
  await page.waitForFunction(() => !!document.querySelector('#smart-subtitles'), null, { timeout: 15000 });
  report.checks.productionContentScript = true;
  const captions = page.locator('.ytp-subtitles-button');
  await captions.waitFor({ timeout: 15000 });
  // Default acceptance leaves CC off. A separate reproduction may enable it once,
  // matching a viewer who already selected English; never silently toggle it twice.
  if (process.env.YOUTUBE_CC_ON === '1' && await captions.getAttribute('aria-pressed') !== 'true') await captions.click();
  const initialCC = await captions.getAttribute('aria-pressed');
  report.checks.initialCC = initialCC;
  await page.waitForFunction(() => Number(document.querySelector('#smart-subtitles')?.dataset.cues) > 0, null, { timeout: 30000 });
  await page.waitForFunction(() => !document.querySelector('[data-smart-subtitles-caption-loading]'), null, { timeout: 10000 });
  const capturedState = await snapshot();
  const expectedCC = capturedState.capture.nativeLoad?.originalCC;
  if (typeof expectedCC === 'boolean') assert.equal(await captions.getAttribute('aria-pressed'), String(expectedCC), 'capture must restore the preference measured before native loading');
  report.checks.realCaptionCapture = true;
  let state = await snapshot();
  report.cues = state.translation.lines; report.tracks = state.tracks; report.checks.clock = state.clock.policy;
  console.log(`Real YouTube captions captured: ${report.cues} cues.`);
  const start = page.locator('body > div[style*="2147483647"]');
  if (await start.count()) await start.click();
  // First real translation is enough to verify the engine; a fresh Chromium build may be unable
  // to download Chrome's language components. Such a failure is reported, never a synthetic pass.
  await page.waitForFunction(() => Number(document.querySelector('#smart-subtitles')?.dataset.translated) > 0, null, { timeout: 120000 });
  state = await snapshot(); report.translated = state.translation.held;
  report.checks.realTranslation = true;
  await page.keyboard.press('=');
  await page.waitForFunction(() => document.querySelector('#movie_player video').playbackRate === 1.05);
  await page.keyboard.press('0');
  await page.waitForFunction(() => document.querySelector('#movie_player video').playbackRate === 1);
  report.checks.speedKeys = true;
  assert.ok(report.cues > 0 && report.translated > 0);
  console.log('Real YouTube translation and speed keys passed.');
} catch (error) {
  report.error = error.message;
  if (page) {
    report.capture = await (context.serviceWorkers()[0]?.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: 'https://www.youtube.com/watch*' });
      return (await chrome.tabs.sendMessage(tab.id, { type: 'snapshot' }, { frameId: 0 })).capture;
    }).catch(() => null));
    report.pageStatus = await page.locator('.ytp-error').allTextContents().catch(() => []);
    report.captionButton = await page.locator('.ytp-subtitles-button').evaluate(element => ({ pressed: element.getAttribute('aria-pressed'), disabled: element.getAttribute('aria-disabled'), label: element.getAttribute('aria-label') })).catch(() => null);
    report.contentStatus = await page.locator('#smart-subtitles').evaluate(element => ({ ...element.dataset })).catch(() => null);
  }
  console.error('Real YouTube check did not pass:', error.message); process.exitCode = 1;
} finally {
  if (page) await page.screenshot({ path: 'dist/checks/youtube-live.png' }).catch(() => {});
  await writeFile('dist/checks/youtube-live.json', JSON.stringify(report, null, 2));
  await context.close();
}
