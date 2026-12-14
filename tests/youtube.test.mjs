import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import '../extension/sites.js';
import '../extension/core.js';
import '../extension/tracks.js';
import '../extension/capture/youtube.js';

const S = globalThis.SubtitleSites, C = globalThis.SubtitleCore, T = globalThis.SubtitleTracks;
const parse = globalThis.SubtitleYoutubeCaptions.parse;
const videoId = 'abcdefghijk', nextId = 'zyxwvutsrqp';
const captions = JSON.stringify({ events: [
  { tStartMs: 0, dDurationMs: 8000, id: 1 },
  { tStartMs: 1000, dDurationMs: 4000, wWinId: 1, segs: [{ utf8: 'What do you think' }, { utf8: ' about this?' }] },
  { tStartMs: 3000, dDurationMs: 3000, wWinId: 1, segs: [{ utf8: 'I think it is < 3 & fine.' }] },
  { tStartMs: 6000, dDurationMs: 1000, aAppend: 1, segs: [{ utf8: '\n' }] },
] });

test('YouTube keys follow video identity across watch, playlist parameters, Shorts, embeds and recorded live routes', () => {
  for (const path of [`/watch?v=${videoId}`, `/watch?v=${videoId}&list=one&t=90`, `/shorts/${videoId}`, `/embed/${videoId}`, `/live/${videoId}`]) {
    const url = 'https://www.youtube.com' + path;
    assert.equal(S.identify(url), 'youtube'); assert.equal(S.watching(url), true); assert.equal(S.pageKey(url), videoId);
  }
  assert.equal(S.pageKey(`https://www.youtube.com/watch?v=${nextId}`), nextId);
  assert.equal(S.watching('https://www.youtube.com/'), false);
  assert.equal(S.watching('https://www.youtube.com/watch?v=bad'), false);
  assert.equal(S.identify('https://www.youtube.com.evil.test/watch?v=' + videoId), null);
  assert.equal(S.identify('http://www.youtube.com/watch?v=' + videoId), null);
});

test('JSON3 auto captions keep each dialogue once, clip rolling overlap and escape literal markup', () => {
  const cues = C.parseSubtitles(parse(captions, true));
  assert.equal(cues.length, 2); assert.equal(cues[0].start, 1); assert.equal(cues[0].end, 3);
  assert.equal(cues[0].text, 'What do you think about this?');
  assert.equal(cues[1].text, 'I think it is < 3 & fine.');
  assert.throws(() => parse('{"events":[{"tStartMs":0,"dDurationMs":5000,"segs":[{"utf8":"\\n"}]}]}'), /No usable/);
  assert.throws(() => parse(''), /Empty/);
});

test('JSON3 appends combine only their own window and manual overlapping dialogue is retained', () => {
  const text = JSON.stringify({ events: [
    { tStartMs: 0, dDurationMs: 3000, wWinId: 1, segs: [{ utf8: 'Hello' }] },
    { tStartMs: 1000, dDurationMs: 2000, wWinId: 1, aAppend: 1, segs: [{ utf8: ', world.' }] },
    { tStartMs: 2000, dDurationMs: 3000, wWinId: 2, segs: [{ utf8: 'Another speaker.' }] },
  ] });
  const cues = C.parseSubtitles(parse(text));
  assert.deepEqual(cues.map(c => c.text), ['Hello, world.', 'Another speaker.']);
  assert.equal(cues[0].end, 3); assert.equal(cues[1].start, 2);
});

test('complete declared caption tracks may end before a long silent outro; English manual captions take precedence', () => {
  const track = T.parse(parse(captions, true), { declared: true, language: 'en', automatic: true, duration: 60 });
  assert.equal(T.choose([track], () => 60), track);
  const manual = { ...track, automatic: false, fingerprint: 'manual' };
  assert.equal(T.choose([track, manual], () => 60), manual);
  assert.equal(T.choose([{ ...track, duration: 0 }], () => 60), null);
});

const sources = await Promise.all(['capture/youtube.js', 'capture.js'].map(file => readFile(new URL('../extension/' + file, import.meta.url), 'utf8')));
async function captureFixture({ entries = [], native = false, nativeReply = captions, nativeTrack = null, enabled = true, asrOnly = false, preferences = {}, shorts = false } = {}) {
  // YouTube's saved caption choice: choosing a track remembers captions as on, unloading does not undo it.
  const stored = new Map(Object.entries(preferences));
  const localStorage = { getItem: key => stored.has(key) ? stored.get(key) : null, setItem: (key, value) => stored.set(key, String(value)), removeItem: key => stored.delete(key) };
  const origin = 'https://www.youtube.com', location = new URL(`${origin}/watch?v=${videoId}`);
  const listeners = new Map(), messages = [], requests = [], intervals = [];
  const response = id => ({ videoDetails: { videoId: id, lengthSeconds: '60' }, captions: { playerCaptionsTracklistRenderer: { captionTracks: [
    { baseUrl: `${origin}/api/timedtext?v=${id}&lang=es`, languageCode: 'es' },
    { baseUrl: `${origin}/api/timedtext?v=${id}&lang=en&kind=asr`, languageCode: 'en', kind: 'asr' },
    ...asrOnly ? [] : [{ baseUrl: `${origin}/api/timedtext?v=${id}&lang=en-US`, languageCode: 'en-US' }],
  ] } } });
  const currentId = () => /^\/shorts\/([\w-]{11})/.exec(location.pathname)?.[1] || location.searchParams.get('v');
  // A clock the test moves forward, for the waits between native caption loads.
  let now = Date.now();
  const FakeDate = class extends Date { static now() { return now; } };
  const player = { getPlayerResponse: () => response(currentId()) };
  let cc = !!nativeTrack, chosen = nativeTrack || {}, button = true;
  const nativeCalls = [];
  const playerListeners = new Map();
  if (native) Object.assign(player, {
    addEventListener: (name, callback) => playerListeners.set(name, callback),
    removeEventListener: name => playerListeners.delete(name),
    // On Shorts the CC button sits beside the player, in the reel's #short-video-container.
    querySelector: () => shorts || !button ? null : ({ getAttribute: () => String(cc) }),
    closest: () => shorts ? { querySelector: () => button ? ({ getAttribute: () => String(cc) }) : null } : null,
    // Like the real player, the list leaves out automatic captions unless asked for them.
    getOption: (module, option, settings) => option === 'track' ? chosen : response(currentId()).captions.playerCaptionsTracklistRenderer.captionTracks
      .filter(track => settings?.includeAsr === true || track.kind !== 'asr'),
    setOption(module, option, value) {
      nativeCalls.push(option);
      if (option === 'track') { chosen = value; stored.set('yt-player-caption-persistence', '{"data":"true"}'); stored.set('yt-player-caption-sticky-language', `{"data":"${value.languageCode}"}`); }
      cc = true;
      void window.fetch(`https://www.youtube.com/api/timedtext?v=${currentId()}&lang=${chosen.languageCode}${chosen.kind === 'asr' ? '&kind=asr' : ''}&pot=issued-by-player`);
    },
    unloadModule() { nativeCalls.push('unload'); cc = false; chosen = {}; },
  });
  class XHR {
    listeners = new Map();
    open() {}
    addEventListener(name, callback) { this.listeners.set(name, callback); }
    getResponseHeader() { return 'application/json'; }
  }
  const window = {
    addEventListener(name, fn) { const list = listeners.get(name) || []; list.push(fn); listeners.set(name, list); },
    postMessage(data) { messages.push(data); },
    async fetch(value) {
      const url = String(value); requests.push(url);
      const result = new Response(url.includes('pot=issued-by-player') ? (typeof nativeReply === 'function' ? nativeReply() : nativeReply) : '', { headers: { 'content-type': 'application/json' } });
      Object.defineProperty(result, 'url', { value: url }); return result;
    },
  };
  const context = vm.createContext({ Date: FakeDate, localStorage, window, location,
    addEventListener: (name, fn) => window.addEventListener(name, fn), removeEventListener: (name, fn) => listeners.set(name, (listeners.get(name) || []).filter(f => f !== fn)),
    SubtitleSites: S, XMLHttpRequest: XHR, URL, Response, Intl, TextDecoder, AbortController, crypto: globalThis.crypto,
    performance: { getEntriesByType: () => entries },
    setTimeout, clearTimeout, setInterval(fn) { intervals.push(fn); }, document: { querySelector: () => player, querySelectorAll: () => [] } });
  for (const code of sources) vm.runInContext(code, context);
  for (const listener of listeners.get('message') || []) listener({ source: window, origin, data: { type: 'smart-subtitles-active', enabled } });
  const settle = async () => { for (let i = 0; i < 15; i++) await new Promise(resolve => setTimeout(resolve, 2)); };
  await settle();
  now += 2000; // The CC button has held still since the page loaded.
  return { context, window, location, messages, requests, intervals, settle, response, XHR, nativeCalls, nativeCC: () => cc, nativeLanguage: () => chosen.languageCode,
    advance(ms) { now += ms; }, stored, showButton(value) { button = value; },
    lastState: () => messages.filter(m => m.type === 'smart-subtitles-track-state').at(-1),
    turnCaptionsOff() { for (const fn of listeners.get('click') || []) fn({ type: 'click', isTrusted: true, target: { closest: () => ({}) } }); cc = false; } };
}

test('capture prefers English manual metadata, blocks empty-URL polling and accepts the native signed response', async () => {
  const f = await captureFixture();
  assert.equal(f.requests.length, 1); assert.match(f.requests[0], /lang=en-US/);
  assert.ok(f.messages.some(m => m.type === 'smart-subtitles-track-state' && m.state === 'unavailable' && m.detail.reason === 'empty_response'));
  f.messages.length = 0; // The content listener attached after the first failure.
  f.intervals.forEach(fn => fn()); await f.settle();
  assert.equal(f.requests.length, 1, 'an empty metadata URL does not keep polling');
  assert.ok(f.messages.some(m => m.type === 'smart-subtitles-track-state' && m.state === 'unavailable' && m.detail.reason === 'empty_response'), 'late listeners recover the saved capture state');
  await f.window.fetch(`https://www.youtube.com/api/timedtext?v=${videoId}&lang=en&kind=asr&pot=issued-by-player`); await f.settle();
  const captured = f.messages.find(m => m.type === 'smart-subtitles-captured');
  assert.ok(captured); assert.equal(captured.page, videoId); assert.equal(captured.automatic, true); assert.equal(captured.duration, 60);
  assert.match(captured.text, /What do you think/);
  assert.equal(f.requests.some(url => /lang=es/.test(url)), false);
});

test('already-loaded native English captions are recovered without toggling CC or changing issued parameters', async () => {
  const url = `https://www.youtube.com/api/timedtext?v=${videoId}&lang=en&kind=asr&pot=issued-by-player&fmt=json3`;
  const f = await captureFixture({ entries: [
    { name: `https://www.youtube.com/api/timedtext?v=${nextId}&lang=en&pot=issued-by-player` },
    { name: `https://www.youtube.com/api/timedtext?v=${videoId}&lang=es&pot=issued-by-player` },
    { name: url },
  ] });
  assert.deepEqual(f.requests, [f.requests[0], url]);
  assert.match(f.requests[0], /lang=en-US/);
  assert.ok(f.messages.some(m => m.type === 'smart-subtitles-captured' && m.page === videoId));
  f.intervals.forEach(fn => fn()); await f.settle();
  assert.equal(f.requests.length, 2, 'successful recovery does not poll or replay again');
  assert.equal(f.messages.filter(m => m.type === 'smart-subtitles-track-state').at(-1).state, 'ready');
  assert.doesNotMatch(JSON.stringify(f.messages), /issued-by-player/, 'diagnostics never expose request tokens');
});

test('native XHR blob captions are captured, while malformed payloads get an accurate reason', async () => {
  const f = await captureFixture();
  const url = `https://www.youtube.com/api/timedtext?v=${videoId}&lang=en&kind=asr&pot=issued-by-player`;
  const deliver = async text => {
    const xhr = new f.XHR(); xhr.open('GET', url);
    Object.assign(xhr, { status: 200, responseURL: url, responseType: 'blob', response: new Blob([text]) });
    xhr.listeners.get('load')(); await f.settle();
  };
  await deliver('not a subtitle');
  assert.ok(f.messages.some(m => m.type === 'smart-subtitles-track-state' && m.detail?.reason === 'invalid_caption_format'));
  await deliver(captions);
  assert.ok(f.messages.some(m => m.type === 'smart-subtitles-captured'));
  assert.equal(f.messages.filter(m => m.type === 'smart-subtitles-track-state').at(-1).state, 'ready');
});

test('native bootstrap restores CC off after success without a click, and loads only once', async () => {
  const f = await captureFixture({ native: true });
  f.intervals.forEach(fn => fn()); await f.settle();
  await new Promise(resolve => setTimeout(resolve, 1700));
  assert.equal(f.nativeCC(), false);
  assert.deepEqual(f.nativeCalls, ['track', 'unload']);
  assert.ok(f.messages.some(m => m.type === 'smart-subtitles-captured'));
  f.advance(60000); f.intervals.forEach(fn => fn()); await f.settle();
  assert.deepEqual(f.nativeCalls, ['track', 'unload'], 'captured captions are not loaded again');
});

// Measured 2026-12-12: Shorts' CC button is ytm-closed-captioning-button beside #shorts-player, not
// .ytp-subtitles-button inside it; without it the captions were never loaded ("YouTube sent an empty subtitle file").
test('on Shorts the CC button beside the player is read, so the player is asked for the captions', async () => {
  const f = await captureFixture({ native: true, shorts: true });
  f.intervals.forEach(fn => fn()); await f.settle();
  await new Promise(resolve => setTimeout(resolve, 1700));
  assert.deepEqual(f.nativeCalls, ['track', 'unload']); assert.equal(f.nativeCC(), false);
  assert.ok(f.messages.some(m => m.type === 'smart-subtitles-captured'));
});

// Live 2026-12-13: a swipe within ~1.5 s of the captions arriving (CC still on from our load) left CC on
// for the next Short, which shares the player.
test('swiping to the next video while CC is still on from our load turns it back off', async () => {
  const f = await captureFixture({ native: true, shorts: true });
  f.intervals.forEach(fn => fn()); await f.settle();
  assert.deepEqual(f.nativeCalls, ['track']); assert.equal(f.nativeCC(), true);
  assert.ok(f.messages.some(m => m.type === 'smart-subtitles-captured'));
  f.location.search = '?v=' + nextId;
  f.intervals.forEach(fn => fn()); await f.settle();
  assert.deepEqual(f.nativeCalls.slice(0, 2), ['track', 'unload']); assert.equal(f.nativeCC(), false);
  assert.match(f.stored.get('yt-player-caption-persistence') ?? '', /false|^$/);
});

// Owner, 2026-12-13: captions ~2 s after a swipe was too slow, 1.5 s of it waiting for the CC button to hold still.
test('on Shorts with CC off the player is asked at once; a watch page still waits for the CC button', async () => {
  const shorts = await captureFixture({ native: true, shorts: true });
  shorts.intervals.forEach(fn => fn()); await shorts.settle(); await new Promise(resolve => setTimeout(resolve, 1700));
  const before = shorts.nativeCalls.length;
  shorts.location.pathname = '/shorts/' + nextId; shorts.location.search = '';
  shorts.intervals.forEach(fn => fn()); await shorts.settle();
  assert.deepEqual(shorts.nativeCalls.slice(before, before + 1), ['track'], 'no clock moved: asked without the 1.5 s wait');
  const watch = await captureFixture({ native: true });
  watch.intervals.forEach(fn => fn()); await watch.settle(); await new Promise(resolve => setTimeout(resolve, 1700));
  const watched = watch.nativeCalls.length;
  watch.location.search = '?v=' + nextId;
  watch.intervals.forEach(fn => fn()); await watch.settle();
  assert.equal(watch.nativeCalls.length, watched, 'a watch page still waits for the button to hold still');
});

// Live 2026-12-13: right after a swipe the CC button was missing for a moment; "Could not read YouTube captions"
// flashed and the player was asked only at the next 2 s scan (captions 1.3 s after the swipe instead of 0.5 s).
test('on Shorts a CC button not drawn yet is looked for again soon, and is not shown as a failure', async () => {
  const f = await captureFixture({ native: true, shorts: true });
  f.intervals.forEach(fn => fn()); await f.settle(); await new Promise(resolve => setTimeout(resolve, 1700));
  const before = f.nativeCalls.length;
  f.showButton(false); f.location.pathname = '/shorts/' + nextId; f.location.search = '';
  f.intervals.forEach(fn => fn()); await f.settle();
  assert.equal(f.nativeCalls.length, before);
  const last = f.lastState(); assert.equal(last.state, 'unavailable'); assert.equal(last.detail.nativeLoad.pending, true, 'Loading, not Could not read');
  f.showButton(true);
  await new Promise(resolve => setTimeout(resolve, 250)); await f.settle();
  assert.deepEqual(f.nativeCalls.slice(before, before + 1), ['track'], 'asked without waiting for the next scan');
});

test('a swipe while the last video waits 3 s to retry is checked at once, and a CC button drawn after 5 s still counts as loading', async () => {
  let ready = false;
  const f = await captureFixture({ native: true, shorts: true, nativeReply: () => ready ? captions : '' });
  f.location.pathname = '/shorts/' + videoId; f.location.search = '';
  f.intervals.forEach(fn => fn()); await f.settle();
  await new Promise(resolve => setTimeout(resolve, 1600)); await f.settle(); // empty: the last video now waits 3 s
  const before = f.nativeCalls.length; assert.ok(before >= 1);
  ready = true; f.showButton(false); f.location.pathname = '/shorts/' + nextId;
  f.intervals.forEach(fn => fn()); await f.settle();
  f.advance(5000); await new Promise(resolve => setTimeout(resolve, 150)); await f.settle();
  assert.equal(f.nativeCalls.length, before);
  assert.equal(f.lastState().detail.nativeLoad.pending, true, 'Loading, not Could not read');
  f.showButton(true);
  await new Promise(resolve => setTimeout(resolve, 250)); await f.settle();
  assert.deepEqual(f.nativeCalls.slice(before, before + 1), ['track'], 'not held back by the wait of the last video');
});

test('the next native attempt goes as soon as its wait is over, without waiting for a scan', async () => {
  let ready = false;
  const f = await captureFixture({ native: true, nativeReply: () => ready ? captions : '' });
  f.intervals.forEach(fn => fn()); await f.settle();
  await new Promise(resolve => setTimeout(resolve, 1600)); await f.settle();
  assert.deepEqual(f.nativeCalls, ['track', 'unload']);
  ready = true; f.advance(3000);
  await new Promise(resolve => setTimeout(resolve, 3200)); await f.settle();
  assert.deepEqual(f.nativeCalls.slice(0, 3), ['track', 'unload', 'track'], 'no scan was run in between');
  assert.ok(f.messages.some(m => m.type === 'smart-subtitles-captured'));
});

// Measured 2026-12-01: right after page load the player asks without its token (pot) and gets an
// empty file; a few seconds later the same request carries it and returns the captions.
test('an empty native response is retried a bounded number of times, restoring CC off each time', async () => {
  const f = await captureFixture({ native: true, nativeReply: '' });
  const attempt = async () => { f.intervals.forEach(fn => fn()); await f.settle(); await new Promise(resolve => setTimeout(resolve, 1600)); await f.settle(); };
  await attempt();
  assert.deepEqual(f.nativeCalls, ['track', 'unload']); assert.equal(f.nativeCC(), false);
  assert.equal(f.lastState().state, 'unavailable');
  assert.equal(f.lastState().detail.nativeLoad.pending, true, 'the popup says captions are loading, not failed');
  await attempt();
  assert.deepEqual(f.nativeCalls, ['track', 'unload'], 'the next attempt waits');
  for (const wait of [3000, 6000, 12000]) { f.advance(wait); await attempt(); }
  assert.deepEqual(f.nativeCalls, Array(4).fill(['track', 'unload']).flat()); assert.equal(f.nativeCC(), false);
  assert.equal(f.lastState().detail.nativeLoad.pending, false, 'after the last attempt the error is shown');
  f.advance(60000); await attempt();
  assert.equal(f.nativeCalls.length, 8, 'attempts are bounded per video');
});

test('a later native attempt captures captions once the player has its token', async () => {
  let ready = false;
  const f = await captureFixture({ native: true, nativeReply: () => ready ? captions : '' });
  f.intervals.forEach(fn => fn()); await f.settle(); await new Promise(resolve => setTimeout(resolve, 1600));
  assert.equal(f.messages.some(m => m.type === 'smart-subtitles-captured'), false);
  ready = true; f.advance(3000); f.intervals.forEach(fn => fn()); await f.settle(); await new Promise(resolve => setTimeout(resolve, 1600)); await f.settle();
  assert.ok(f.messages.some(m => m.type === 'smart-subtitles-captured'));
  assert.equal(f.lastState().state, 'ready'); assert.equal(f.nativeCC(), false);
});

test('native bootstrap finds automatic-only English captions', async () => {
  const f = await captureFixture({ native: true, asrOnly: true });
  f.intervals.forEach(fn => fn()); await f.settle();
  await new Promise(resolve => setTimeout(resolve, 1700)); await f.settle();
  assert.equal(f.nativeCalls[0], 'track');
  const captured = f.messages.find(m => m.type === 'smart-subtitles-captured');
  assert.ok(captured); assert.equal(captured.automatic, true);
});

test('native bootstrap preserves an enabled non-English track after capturing English', async () => {
  const f = await captureFixture({ native: true, nativeTrack: { languageCode: 'es' } });
  f.intervals.forEach(fn => fn()); await f.settle();
  await new Promise(resolve => setTimeout(resolve, 1700)); await f.settle();
  assert.equal(f.nativeCC(), true); assert.equal(f.nativeLanguage(), 'es');
  assert.deepEqual(f.nativeCalls, ['track', 'track']);
  assert.ok(f.messages.some(m => m.type === 'smart-subtitles-captured' && m.language === 'en-US'));
});

test('disabled extension does not activate native caption loading', async () => {
  const f = await captureFixture({ native: true, enabled: false });
  f.intervals.forEach(fn => fn()); await f.settle();
  assert.deepEqual(f.nativeCalls, []); assert.equal(f.nativeCC(), false);
});

test('a viewer caption click during loading overrides automatic restoration', async () => {
  const f = await captureFixture({ native: true });
  f.intervals.forEach(fn => fn()); f.turnCaptionsOff(); await f.settle();
  await new Promise(resolve => setTimeout(resolve, 1700));
  assert.deepEqual(f.nativeCalls, ['track']); assert.equal(f.nativeCC(), false);
  f.advance(60000); f.intervals.forEach(fn => fn()); await f.settle();
  assert.deepEqual(f.nativeCalls, ['track'], 'after the viewer chooses, captions are not toggled again');
});

test('capture rejects another video, machine-translated tracks and non-English native captions during SPA navigation', async () => {
  const f = await captureFixture(); f.location.search = '?v=' + nextId;
  for (const url of [
    `https://www.youtube.com/api/timedtext?v=${videoId}&lang=en&pot=issued-by-player`,
    `https://www.youtube.com/api/timedtext?v=${nextId}&lang=es&pot=issued-by-player`,
    `https://www.youtube.com/api/timedtext?v=${nextId}&lang=en&tlang=en&pot=issued-by-player`,
  ]) await f.window.fetch(url);
  await f.settle(); assert.equal(f.messages.some(m => m.type === 'smart-subtitles-captured'), false);
  f.intervals.forEach(fn => fn()); await f.settle();
  await f.window.fetch(`https://www.youtube.com/api/timedtext?v=${nextId}&lang=en&pot=issued-by-player`); await f.settle();
  assert.equal(f.messages.filter(m => m.type === 'smart-subtitles-captured').at(-1).page, nextId);
});

test('YouTube uses native play/pause controls and detects ads without a clock offset', async () => {
  const code = (await Promise.all(['site.js', 'players/youtube.js'].map(file => readFile(new URL('../extension/' + file, import.meta.url), 'utf8')))).join('\n');
  let ads = false, clicks = 0;
  const video = { paused: false, currentTime: 12.5, duration: 60, seeking: false,
    getBoundingClientRect: () => ({ width: 900, height: 500 }),
    closest: () => player, pause: () => assert.fail('native pause should handle playback'), play: () => assert.fail('native play should handle playback') };
  const player = { classList: { contains: key => ads && key === 'ad-showing' }, querySelectorAll: () => [video], querySelector: () => ({ click() { clicks++; video.paused = !video.paused; } }) };
  const context = vm.createContext({ SubtitleSites: S, SubtitleCore: C, location: new URL('https://www.youtube.com/watch?v=' + videoId),
    document: { body: {}, fullscreenElement: null, querySelector: selector => selector.includes('is-active') ? null : player }, getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) });
  vm.runInContext(code, context); const site = context.SubtitleSite;
  assert.equal(site.contentVideo(), video); assert.equal(site.subtitleTime(video), 12.5);
  site.pause(video); assert.equal(video.paused, true); await site.play(video); assert.equal(video.paused, false); assert.equal(clicks, 2);
  ads = true; assert.equal(site.adBreak(), true); assert.ok(Number.isNaN(site.subtitleTime(video)));
});

// Lines as YouTube's automatic captions cut them (from a real export), each word timed.
const fragmentLines = [
  [0, 3760, 'So, we just had a huge bank fail.\n>> Federal regulators just seized and shut'],
  [3760, 4560, 'down United Fidelity Bank, marking the\nbiggest US bank collapse in nearly 2'],
  [8320, 4560, 'years. The nearly $6 billion bank\nshuttered its stores on Friday, and its'],
  [12880, 4400, 'assets and deposits were handed over to\nthe FDIC.'],
];
const timedWords = (text, duration) => { const words = text.split(/\s+/); return words.map((word, i) => ({ utf8: (i ? ' ' : '') + word, tOffsetMs: Math.round(duration * i / words.length) })); };
const fragments = JSON.stringify({ events: fragmentLines.map(([tStartMs, dDurationMs, text], i) => ({ tStartMs, dDurationMs, wWinId: 1, id: i, segs: timedWords(text, dDurationMs) })) });

test('automatic captions are joined into whole sentences, cut at the word where each one starts', () => {
  const cues = C.parseSubtitles(parse(fragments, true));
  assert.deepEqual(cues.map(c => c.text), [
    'So, we just had a huge bank fail.',
    '>> Federal regulators just seized and shut down United Fidelity Bank, marking the biggest US bank collapse in nearly 2 years.',
    'The nearly $6 billion bank shuttered its stores on Friday, and its assets and deposits were handed over to the FDIC.',
  ]);
  assert.equal(cues[0].start, 0);
  // Each sentence starts at its first word and stays until the next one starts.
  assert.ok(cues[1].start > 1.5 && cues[1].start < 3.76); assert.equal(cues[0].end, cues[1].start);
  assert.ok(cues[2].start > 8.32 && cues[2].start < 9.5); assert.equal(cues[1].end, cues[2].start);
  assert.equal(cues[2].end, 17.28);
  // Manual captions keep their own lines.
  assert.equal(C.parseSubtitles(parse(fragments, false)).length, 4);
});

test('a long silence, a new speaker or a run-on line also ends a sentence, and abbreviations do not', () => {
  const text = JSON.stringify({ events: [
    { tStartMs: 0, dDurationMs: 2000, wWinId: 1, segs: timedWords('the U.S. economy keeps', 2000) },
    { tStartMs: 9000, dDurationMs: 2000, wWinId: 1, segs: timedWords('growing >> really', 2000) },
    { tStartMs: 11000, dDurationMs: 20000, wWinId: 1, segs: timedWords(Array.from({ length: 40 }, (_, i) => i === 11 ? 'word,' : 'word').join(' '), 20000) },
  ] });
  const cues = C.parseSubtitles(parse(text, true));
  assert.equal(cues[0].text, 'the U.S. economy keeps'); assert.ok(cues[0].end <= 2.8, 'a silence ends the sentence shortly after its caption');
  assert.equal(cues[1].text, 'growing'); assert.equal(cues[2].text.split(' ')[0], '>>');
  assert.ok(cues.slice(2).every(c => c.text.split(' ').length <= 32));
  assert.ok(cues[2].text.endsWith('word,'), 'a run-on line is cut after its comma');
});

test('in a silence a sentence ends shortly after its last word, not when YouTube takes its caption down', () => {
  // As YouTube sends them: each caption stays up until the next speech, 8 s later here.
  const text = JSON.stringify({ events: [
    { tStartMs: 0, dDurationMs: 10000, wWinId: 1, segs: timedWords('I think that is all for today.', 2000) },
    { tStartMs: 10000, dDurationMs: 2000, wWinId: 1, segs: timedWords('Welcome back.', 1000) },
  ] });
  const cues = C.parseSubtitles(parse(text, true));
  assert.equal(cues[0].text, 'I think that is all for today.');
  assert.ok(cues[0].end <= 2.8, `the line ends at ${cues[0].end}, not at 10`);
  assert.equal(cues[1].start, 10);
});

test('native loading waits until the CC button stops changing as the page loads', async () => {
  const f = await captureFixture({ native: true, nativeTrack: { languageCode: 'en-US' } });
  f.turnCaptionsOff(); // The viewer's preference applies a moment after load.
  f.intervals.forEach(fn => fn()); await f.settle();
  assert.deepEqual(f.nativeCalls, [], 'a CC state that just changed is not taken as the viewer\'s');
  f.advance(1600); f.intervals.forEach(fn => fn()); await f.settle();
  await new Promise(resolve => setTimeout(resolve, 1700)); await f.settle();
  assert.deepEqual(f.nativeCalls, ['track', 'unload']); assert.equal(f.nativeCC(), false, 'restored to the settled preference');
});

test('native loading leaves YouTube\'s saved caption choice as the viewer set it', async () => {
  const off = '{"data":"false"}';
  const f = await captureFixture({ native: true, preferences: { 'yt-player-caption-persistence': off } });
  f.intervals.forEach(fn => fn()); await f.settle();
  await new Promise(resolve => setTimeout(resolve, 1700)); await f.settle();
  assert.ok(f.messages.some(m => m.type === 'smart-subtitles-captured'));
  assert.equal(f.stored.get('yt-player-caption-persistence'), off, 'later videos do not start with captions on');
  assert.equal(f.stored.has('yt-player-caption-sticky-language'), false, 'a language that was never saved is not left behind');
  const kept = await captureFixture({ native: true, preferences: { 'yt-player-caption-persistence': off } });
  kept.intervals.forEach(fn => fn()); kept.turnCaptionsOff(); await kept.settle();
  await new Promise(resolve => setTimeout(resolve, 1700));
  assert.equal(kept.stored.get('yt-player-caption-persistence'), '{"data":"true"}', 'after the viewer\'s own click, the extension does not overwrite their choice');
});
test('on a watch page a CC button that never comes stops counting as loading after 3 s (an embed may have none)', async () => {
  const f = await captureFixture({ native: true });
  f.showButton(false); f.location.search = '?v=' + nextId;
  f.intervals.forEach(fn => fn()); await f.settle();
  assert.equal(f.lastState().detail.nativeLoad.pending, true);
  f.advance(3500); f.intervals.forEach(fn => fn()); await f.settle();
  assert.equal(f.lastState().detail.nativeLoad.pending, false, 'Could not read, with Retry');
});
