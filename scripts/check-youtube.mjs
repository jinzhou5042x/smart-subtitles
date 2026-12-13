// Installed production extension on synthetic YouTube pages. No live-account claims.
import { chromium } from 'playwright';
import http from 'node:http';
import path from 'node:path';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { buildExtension } from './extension-build.mjs';
const extension = path.resolve('dist/checks/youtube-extension');
await buildExtension(extension); await mkdir('dist/checks', { recursive: true });
const firstId = 'abcdefghijk', secondId = 'zyxwvutsrqp';
const clock = `Object.defineProperties(HTMLMediaElement.prototype, {
  duration: { configurable:true, get(){return 60;} },
  currentTime: { configurable:true, get(){return Number(this.getAttribute('data-time')||0);}, set(v){this.setAttribute('data-time',String(v));} },
  paused: { configurable:true, get(){return this.getAttribute('data-paused')!=='false';} },
  seeking: { configurable:true, get(){return false;} },
  pause: { configurable:true, value(){this.setAttribute('data-paused','true');} },
  play: { configurable:true, value:async function(){this.setAttribute('data-paused','false');} }
});`;
await writeFile(path.join(extension, 'youtube-test-clock.js'), clock);
let calls = 0, malformedServed = false; const prompts = [];
const server = http.createServer(async (req, res) => {
  const chunks = []; for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks));
  const prompt = JSON.parse(body.messages.at(-1).content);
  const connectionTest = prompt.cues[0].id === 'test';
  if (!connectionTest) { calls++; prompts.push(prompt); }
  let returned = prompt.cues;
  if (!connectionTest && !malformedServed) { malformedServed = true; returned = prompt.cues.slice(0, -1); }
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ segments: returned.map(cue => ({ id: cue.id, text: `译文：${cue.text}` })) }) } }] }));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/v1`;
const metadata = id => ({ videoDetails: { videoId: id, lengthSeconds: '60' }, captions: { playerCaptionsTracklistRenderer: { captionTracks: [
  { languageCode: 'en', kind: id === firstId ? 'asr' : undefined, baseUrl: `https://www.youtube.com/api/timedtext?v=${id}&lang=en${id === firstId ? '&kind=asr' : ''}` },
] } } });
// The second video splits its first sentence over two lines, as subtitle files often do.
const original = (id, i) => id !== firstId && i === 0 ? 'What do you think about' : id !== firstId && i === 1 ? 'the second video, line 1?' : `What do you think about ${id === firstId ? 'the first' : 'the second'} video, line ${i}?`;
const payload = id => id === firstId ? JSON.stringify({ events: Array.from({ length: 4 }, (_, i) => ({ tStartMs: i * 3000, dDurationMs: 3500, wWinId: 1, segs: [{ utf8: original(id, i) }] })) })
  : '<?xml version="1.0"?><transcript>' + Array.from({ length: 4 }, (_, i) => `<text start="${i * 3}" dur="3">${original(id, i)}</text>`).join('') + '</transcript>';
function html(id, nativeApi = false) {
  return `<!doctype html><html><head><title>YouTube fixture ${id}</title><style>body{margin:0;background:#111;color:white;font:16px system-ui}#movie_player{position:relative;width:960px;height:600px}video{width:960px;height:540px}button,input{margin:8px}</style></head><body>
  <div id="movie_player" class="html5-video-player"><video class="html5-main-video" src="/test.mp4" data-time="1" data-paused="true"></video>
  <button class="ytp-play-button">Play / pause</button><button class="ytp-subtitles-button" aria-pressed="false">English captions</button></div>
  <button id="next">Next video</button><button id="ad">Toggle ad</button><button id="fullscreen">Fullscreen</button><input id="search" placeholder="Search">
  <script>${clock}
  let currentId=${JSON.stringify(id)}; window.ytInitialPlayerResponse=${JSON.stringify(metadata(id))};
  const player=document.querySelector('#movie_player'), video=player.querySelector('video');
  player.getPlayerResponse=()=>window.ytInitialPlayerResponse;
  player.querySelector('.ytp-play-button').onclick=()=>{player.dataset.playClicks=String(Number(player.dataset.playClicks||0)+1);video.paused?video.play():video.pause();};
  player.querySelector('.ytp-subtitles-button').onclick=async()=>{
    player.dataset.captionClicks=String(Number(player.dataset.captionClicks||0)+1);
    player.querySelector('.ytp-subtitles-button').setAttribute('aria-pressed','true');
    // The fixture player's issued request; production code neither creates nor alters this token.
    await fetch(window.ytInitialPlayerResponse.captions.playerCaptionsTracklistRenderer.captionTracks[0].baseUrl+'&pot=fixture-player-issued&fmt=json3');
  };
  if (${nativeApi}) {
    let nativeTrack={};
    player.getOption=(module,option)=>option==='track'?nativeTrack:window.ytInitialPlayerResponse.captions.playerCaptionsTracklistRenderer.captionTracks;
    player.setOption=(module,option,value)=>{
      if(option==='track')nativeTrack=value;
      player.dataset.nativeLoads=String(Number(player.dataset.nativeLoads||0)+1);
      player.querySelector('.ytp-subtitles-button').setAttribute('aria-pressed','true');
      void fetch(nativeTrack.baseUrl+'&pot=fixture-player-issued&fmt=json3');
    };
    player.unloadModule=()=>{nativeTrack={};player.querySelector('.ytp-subtitles-button').setAttribute('aria-pressed','false');};
  }
  document.querySelector('#next').onclick=()=>{
    currentId=${JSON.stringify(secondId)};history.pushState({},'', '/watch?v='+currentId+'&list=test');
    window.ytInitialPlayerResponse=${JSON.stringify(metadata(secondId))};document.title='YouTube fixture '+currentId;
    video.currentTime=1;video.pause();player.querySelector('.ytp-subtitles-button').setAttribute('aria-pressed','false');
    dispatchEvent(new Event('yt-navigate-finish'));
  };
  document.querySelector('#ad').onclick=()=>player.classList.toggle('ad-showing');
  document.querySelector('#fullscreen').onclick=()=>player.requestFullscreen();
  addEventListener('keydown',event=>{if(event.code==='KeyK'&&event.target.tagName!=='INPUT')player.querySelector('.ytp-play-button').click();});
  </script></body></html>`;
}
const context = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true,
  args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
try {
  await context.route('https://www.youtube.com/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/test.mp4') return route.fulfill({ contentType: 'video/mp4', body: await readFile(new URL('../tests/fixtures/demo.mp4', import.meta.url)) });
    if (url.pathname === '/api/timedtext') return route.fulfill({ contentType: 'application/json', body: url.searchParams.has('pot') ? payload(url.searchParams.get('v')) : '' });
    const fixtureId = url.searchParams.get('v') || /\/(?:shorts|embed)\/([^/]+)/.exec(url.pathname)?.[1] || firstId;
    let body = html(fixtureId, url.searchParams.has('nativeApi'));
    if (url.searchParams.has('preloaded')) body = body.replace('<head>', `<head><link rel="preload" as="fetch" href="https://www.youtube.com/api/timedtext?v=${fixtureId}&lang=en&kind=asr&pot=fixture-player-issued&fmt=json3">`);
    return route.fulfill({ contentType: 'text/html', body });
  });
  let worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const id = new URL(worker.url()).hostname;
  await worker.evaluate(() => chrome.scripting.registerContentScripts([{ id: 'youtube-clock', matches: ['https://www.youtube.com/*'], js: ['youtube-test-clock.js'], world: 'ISOLATED', runAt: 'document_start', persistAcrossSessions: false }]));
  const settings = await context.newPage(); await settings.goto(`chrome-extension://${id}/settings.html#custom`);
  await settings.locator('#baseUrl').fill(base); await settings.locator('#model').fill('fixture-model'); await settings.locator('#key').fill('fixture-key');
  await settings.locator('#connect').click(); await settings.getByText('Connected. Now using Other or local server.').waitFor();
  const page = await context.newPage(); await page.goto(`https://www.youtube.com/watch?v=${firstId}`);
  const state = () => worker.evaluate(async () => { const [tab] = await chrome.tabs.query({ url: 'https://www.youtube.com/*' }); return chrome.tabs.sendMessage(tab.id, { type: 'snapshot' }, { frameId: 0 }); });
  await page.waitForFunction(() => !!document.querySelector('#smart-subtitles'));
  await page.waitForFunction(() => document.querySelector('#smart-subtitles')?.dataset.status === 'Could not read YouTube captions');
  assert.equal((await state()).capture.captionResponse.reason, 'empty_response');
  assert.equal(await page.locator('#movie_player').getAttribute('data-caption-clicks'), null, 'the extension never enables native captions');
  await page.locator('.ytp-subtitles-button').click();
  await page.waitForFunction(() => document.querySelector('#smart-subtitles')?.dataset.status === 'Translating in smaller parts…');
  const failure = (await state()).translation.lastFailure;
  assert.equal(failure.expected, 4); assert.equal(failure.received, 3); assert.equal(failure.missing, 1);
  assert.equal(failure.provider, 'custom'); assert.equal(failure.model, 'fixture-model');
  assert.doesNotMatch(JSON.stringify(failure), /fixture-key|译文|What do you think/);
  await page.waitForFunction(() => document.querySelector('#smart-subtitles')?.dataset.translated === '4');
  let snapshot = await state(); assert.equal(snapshot.site, 'youtube'); assert.equal(snapshot.clock.policy, 'youtube-media-v1');
  assert.equal(snapshot.tracks[0].lines, 4); assert.equal(snapshot.tracks[0].usable, true, 'a long silent outro does not reject full captions');
  const firstCalls = calls;
  await page.reload(); await page.locator('.ytp-subtitles-button').click();
  await page.waitForFunction(() => document.querySelector('#smart-subtitles')?.dataset.translated === '4');
  assert.equal(calls, firstCalls, 'refresh restores the whole track without translating again');
  assert.equal((await state()).cache.restored, 4);
  await page.locator('#next').click();
  await page.waitForFunction(() => document.querySelector('#smart-subtitles')?.dataset.translated === '0');
  await page.locator('.ytp-subtitles-button').click();
  await page.waitForFunction(() => document.querySelector('#smart-subtitles')?.dataset.translated === '4');
  assert.equal(calls, firstCalls + 1, 'a different ?v= is a different source even on the same /watch path');
  // Native keyboard behaviour remains available beside extension keys.
  await page.keyboard.press('k');
  await page.waitForFunction(() => !document.querySelector('video').paused);
  await page.keyboard.press('='); await page.waitForFunction(() => document.querySelector('video').playbackRate === 1.05);
  await page.keyboard.press('r'); await page.waitForFunction(() => document.querySelector('video').playbackRate === 1);
  // 0 stays YouTube's own (jump to the start): it never changes the speed.
  await page.keyboard.press('=');  await page.waitForFunction(() => document.querySelector('video').playbackRate === 1.05); await page.keyboard.press('0'); await page.waitForTimeout(300);
  assert.equal(await page.locator('video').evaluate(video => video.playbackRate), 1.05); await page.keyboard.press('r'); await page.waitForFunction(() => document.querySelector('video').playbackRate === 1);
  await page.locator('#search').focus(); await page.keyboard.press('=');
  assert.equal(await page.locator('video').evaluate(video => video.playbackRate), 1);
  await page.locator('#search').blur();
  await settings.evaluate(async () => chrome.runtime.sendMessage({ type: 'saveSettings', settings: { pauseAfterLine: true, repeatLine: 1, playbackRate: 1.25 } }));
  await page.locator('video').evaluate(video => { video.currentTime = 1.5; });
  await page.waitForTimeout(300); await page.locator('video').evaluate(video => { video.currentTime = 2.95; });
  await page.waitForFunction(() => document.querySelector('video').paused);
  assert.ok(Number(await page.locator('#movie_player').getAttribute('data-play-clicks')) >= 2, 'shadowing pauses through the native control');
  await page.keyboard.press('Space'); await page.waitForFunction(() => document.querySelector('video').currentTime === 3 && !document.querySelector('video').paused);
  await page.keyboard.press('Backspace'); await page.waitForFunction(() => document.querySelector('video').currentTime === 0);
  await settings.evaluate(async () => chrome.runtime.sendMessage({ type: 'saveSettings', settings: { pauseAfterLine: false } }));
  // Settings → Subtitles: the look reaches the page at once; a value that is not offered is refused, the old one kept.
  await settings.evaluate(async () => chrome.runtime.sendMessage({ type: 'saveSettings', settings: { blurTranslation: true, translationColor: 'yellow', originalColor: 'gray', background: 'none' } }));
  await page.waitForFunction(() => document.querySelector('#smart-subtitles')?.dataset.look === 'yellow gray none blur', null, { timeout: 5000 });
  await settings.evaluate(async () => chrome.runtime.sendMessage({ type: 'saveSettings', settings: { translationColor: 'purple', background: 'url(x)', blurTranslation: 'yes' } }));
  await page.waitForTimeout(600);
  assert.equal(await page.locator('#smart-subtitles').getAttribute('data-look'), 'yellow gray none blur');
  await settings.evaluate(async () => chrome.runtime.sendMessage({ type: 'saveSettings', settings: { blurTranslation: false, translationColor: 'white', originalColor: 'white', background: 'dark' } }));
  await page.waitForFunction(() => document.querySelector('#smart-subtitles')?.dataset.look === 'white white dark', null, { timeout: 5000 });
  await page.locator('#ad').click(); await page.waitForFunction(() => document.querySelector('video').playbackRate === 1);
  // Hidden on the next draw (150 ms), which can come after the speed is reset on a slow runner.
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#smart-subtitles')).display === 'none', null, { timeout: 3000 });
  await page.keyboard.press('='); assert.equal((await state()).settings.playbackRate, 1.25);
  await page.locator('#ad').click(); await page.waitForFunction(() => document.querySelector('video').playbackRate === 1.25);
  await page.locator('#fullscreen').click();
  await page.waitForFunction(() => document.fullscreenElement?.contains(document.querySelector('#smart-subtitles')));
  await page.screenshot({ path: 'dist/checks/youtube-fullscreen.png' });
  await page.keyboard.press('Escape');
  const popup = await context.newPage(); await popup.goto(`chrome-extension://${id}/popup.html`); await page.bringToFront();
  await popup.waitForFunction(() => !document.querySelector('#export').disabled);
  const pending = popup.waitForEvent('download'); await popup.evaluate(() => document.querySelector('#export').click());
  const download = await pending; const text = (await readFile(await download.path())).toString('utf8');
  assert.match(text, /the second video/); assert.doesNotMatch(text, /译文：|-->|the first video/);
  // A sentence split over two lines reaches the translator as two lines, each translated on its own.
  const sent = prompts.flatMap(p => p.cues).map(c => c.text);
  assert.ok(sent.includes('What do you think about') && sent.includes('the second video, line 1?'), 'every line is sent on its own');
  assert.ok(!sent.includes('What do you think about the second video, line 1?'), 'lines are never joined');
  await popup.locator('body').screenshot({ path: 'dist/checks/youtube-popup.png' });
  // The same source is reusable across top-level watch/Shorts/embed routes.
  for (const route of [`/shorts/${secondId}`, `/embed/${secondId}`]) {
    await page.goto('https://www.youtube.com' + route); await page.locator('.ytp-subtitles-button').click();
    await page.waitForFunction(() => document.querySelector('#smart-subtitles')?.dataset.translated === '4');
    assert.equal(calls, firstCalls + 1);
  }
  // Browser-managed preload bypasses window.fetch hooks, like an already-loaded
  // native response. Recover its actual resource URL without a caption-button click.
  const cachedPage = await context.newPage();
  await cachedPage.goto(`https://www.youtube.com/watch?v=${firstId}&preloaded=1`);
  await cachedPage.waitForFunction(() => document.querySelector('#smart-subtitles')?.dataset.translated === '4');
  assert.equal(await cachedPage.locator('.ytp-subtitles-button').getAttribute('aria-pressed'), 'false');
  assert.equal(await cachedPage.locator('#movie_player').getAttribute('data-caption-clicks'), null);
  assert.equal(calls, firstCalls + 1, 'recovered native captions reuse saved translations');
  const automaticPage = await context.newPage();
  await automaticPage.goto(`https://www.youtube.com/watch?v=${firstId}&nativeApi=1`);
  const automaticReady = async () => {
    await automaticPage.waitForFunction(() => document.querySelector('#smart-subtitles')?.dataset.translated === '4');
    await automaticPage.waitForFunction(() => document.querySelector('.ytp-subtitles-button').getAttribute('aria-pressed') === 'false');
    assert.equal(await automaticPage.locator('#movie_player').getAttribute('data-caption-clicks'), null);
  };
  await automaticReady();
  assert.equal(await automaticPage.locator('#movie_player').getAttribute('data-native-loads'), '1');
  await automaticPage.locator('#next').click();
  await automaticPage.waitForFunction(() => document.querySelector('#movie_player').dataset.nativeLoads === '2');
  await automaticReady();
  assert.equal(await automaticPage.locator('#movie_player').getAttribute('data-native-loads'), '2');
  assert.equal(calls, firstCalls + 1, 'automatic native loads reuse the saved source and translation');
  console.log('Synthetic YouTube passed: automatic native loading and CC restoration across SPA, native JSON3/XML, preloaded recovery, safe diagnostics, cache, controls, keys, ads, fullscreen and TXT download.');
} finally { await context.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
