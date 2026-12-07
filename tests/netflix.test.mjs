import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import '../extension/sites.js';
import '../extension/core.js';

// Shapes measured on Netflix on 2026-12-06 (capture/netflix.js); URLs and ids are made up.
const S = globalThis.SubtitleSites, C = globalThis.SubtitleCore;
const read = file => readFile(new URL('../extension/' + file, import.meta.url), 'utf8');
const origin = 'https://www.netflix.com';
const cdn = name => `https://ipv4-c001-test.1.oca.nflxvideo.net/?o=1&v=${name}&e=1&t=x`;
const ttml = (lang = 'en') => `<?xml version="1.0" encoding="utf-8"?>\n<tt xmlns="http://www.w3.org/ns/ttml" ttp:tickRate="10000000" xml:lang="${lang}"><body><div><p begin="10000000t" end="20000000t">Hello.</p></div></body></tt>`;
const track = (language, name, extra = {}) => ({ type: 'timedtext', rawTrackType: 'subtitles', language, languageDescription: language, isNoneTrack: false, isForcedNarrative: false,
  downloadables: { 'imsc1.1': { urls: [{ cdnId: 1, url: cdn(name) }] }, 'nflx-cmisc': { urls: [{ url: cdn(name + '-image') }] } }, ...extra });
const manifest = (movieId, textTracks, extra = {}) => JSON.stringify({ id: 1, version: 2, result: { movieId, duration: 3067273, textTracks, padding: 'x'.repeat(2500), ...extra } });

test('Netflix pages: /watch/<id> is a title, its id is the key, the next episode is another title', () => {
  const url = `${origin}/watch/82070338?trackId=264163088&tctx=0%2C0`;
  assert.equal(S.identify(url), 'netflix'); assert.equal(S.watching(url), true); assert.equal(S.pageKey(url), '82070338');
  assert.equal(S.pageKey(`${origin}/watch/82070339?trackId=1`), '82070339');
  for (const other of [`${origin}/browse`, `${origin}/title/82070338`, `${origin}/watch/abc`]) assert.equal(S.watching(other), false, other);
  assert.equal(S.identify('https://www.netflix.com.evil.test/watch/1'), null);
  // The subtitle files' CDN addresses are recognised; the video segments beside them are not.
  const hint = S.service(url).capture.subtitle;
  assert.equal(hint.test(cdn('a')), true);
  assert.equal(hint.test('https://ipv4-c001-test.1.oca.nflxvideo.net/range/0-4095?o=1&v=1'), false);
});

test('TTML tick times (tickRate 10 000 000) are read exactly', () => {
  assert.equal(C.ttmlTime('427093334t', 30, 1, 10000000), 42.7093334);
});

async function captureFixture(page = '82070338') {
  const listeners = new Map(), messages = [], requests = [];
  const location = new URL(`${origin}/watch/${page}?trackId=1`);
  const window = {
    addEventListener(name, fn) { const list = listeners.get(name) || []; list.push(fn); listeners.set(name, list); },
    postMessage(data) { messages.push(data); for (const fn of listeners.get('message') || []) fn({ source: window, origin, data }); },
    async fetch(value) {
      const url = String(value); requests.push(url);
      const lang = /v=(\w+)/.exec(url)?.[1].startsWith('es') ? 'es' : 'en';
      const result = new Response(ttml(lang), { headers: { 'content-type': 'text/xml' } });
      Object.defineProperty(result, 'url', { value: url }); return result;
    },
  };
  class XHR { open() {} addEventListener() {} }
  const history = { pushState(state, title, url) { location.href = new URL(url, location).href; }, replaceState() {} };
  const player = { seeks: [], getSegmentTime: () => 61000, getCurrentTime: () => 68020, getDuration: () => 3067273, getMovieId: () => Number(page),
    seek(ms) { this.seeks.push(ms); }, getAdManager: () => ({ adPresenting: { _value: false } }) };
  const context = vm.createContext({ window, location, history, SubtitleSites: S, XMLHttpRequest: XHR, URL, Response, Intl, TextDecoder, AbortController, crypto: globalThis.crypto,
    performance: { now: () => 1000, getEntriesByType: () => [] }, setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {},
    netflix: { appContext: { state: { playerApp: { getAPI: () => ({ videoPlayer: { getAllPlayerSessionIds: () => ['watch-1'], getVideoPlayerBySessionId: () => player } }) } } } },
    document: { querySelector: s => s === 'video' ? { currentTime: 68.03 } : null, querySelectorAll: () => [] } });
  for (const file of ['sites.js', 'capture/netflix.js', 'capture.js']) vm.runInContext(await read(file), context);
  for (const fn of listeners.get('message') || []) fn({ source: window, origin, data: { type: 'smart-subtitles-active', enabled: true } });
  const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setTimeout(resolve, 2)); };
  const captured = () => messages.filter(m => m.type === 'smart-subtitles-captured');
  // The player decrypting a manifest: what the page script sees is its JSON.parse call.
  const parse = text => vm.runInContext(`JSON.parse(${JSON.stringify(text)})`, context);
  return { context, window, location, messages, requests, captured, settle, parse, player };
}

test('the English subtitles of the title on screen are read from the manifest the player parses', async () => {
  const f = await captureFixture();
  const parsed = f.parse(manifest(82070338, [
    track('es-ES', 'es-forced', { isForcedNarrative: true }), track('en', 'en-cc', { rawTrackType: 'closedcaptions', languageDescription: 'English' }),
    track('en', 'en-forced', { isForcedNarrative: true }), track('es', 'es-full'), { type: 'timedtext', isNoneTrack: true, language: null },
    { ...track('de', 'de'), downloadables: {} },
  ]));
  assert.equal(parsed.result.movieId, 82070338, 'the player gets its manifest unchanged');
  await f.settle();
  assert.deepEqual(f.requests, [cdn('en-cc')], 'only the English, non-forced, text (not image) file');
  const [file] = f.captured();
  assert.equal(file.page, '82070338'); assert.equal(file.language, 'en'); assert.equal(file.declared, true); assert.equal(file.name, 'English (CC)');
  assert.match(file.text, /tickRate="10000000"/);
});

test('a manifest prepared for the next episode, or an ad, is never used for the title on screen', async () => {
  const f = await captureFixture();
  f.parse(manifest(82070339, [track('en', 'next-en')]));
  f.parse(manifest(90000001, [track('en', 'ad-en')], { isAd: true }));
  await f.settle();
  assert.deepEqual(f.requests, [], 'nothing for another title');
  // The player loads the next episode's file while this one plays: refused here.
  const adapter = f.context.SubtitleCaptureAdapters.netflix;
  assert.equal(adapter.normalize(cdn('next-en'), ttml(), '82070338'), null);
  // Once the next episode is on screen, its manifest (seen earlier) is used at the next scan.
  f.location.href = `${origin}/watch/82070339?trackId=1`;
  adapter.scan({ here: () => '82070339', navigatedAt: () => 0, active: () => true, fetchSubtitle: url => f.requests.push(url) });
  assert.deepEqual(f.requests, [cdn('next-en')]);
});

test('files the player loads itself: accepted only when the manifest does not already name this title’s English file', async () => {
  const f = await captureFixture(), adapter = f.context.SubtitleCaptureAdapters.netflix;
  // No manifest seen (the extension started after the title): the player's own English file is used.
  assert.equal(adapter.normalize(cdn('unknown'), ttml(), '82070338').language, 'en');
  assert.equal(adapter.normalize(cdn('unknown'), 'not ttml', '82070338'), null);
  f.parse(manifest(82070338, [track('en', 'en-sub'), track('fr', 'fr-forced', { isForcedNarrative: true })]));
  await f.settle();
  assert.equal(adapter.normalize(cdn('unknown'), ttml(), '82070338'), null, 'another file than the listed English one');
  assert.equal(adapter.normalize(cdn('fr-forced-x'), ttml('fr'), '82070338'), null);
  assert.equal(adapter.normalize(cdn('en-sub'), ttml(), '82070338').name, 'en');
  assert.equal(adapter.allowFetch('https://evil.example/?o=1'), false);
});

test('an episode time that stands still under a moving player time counts as an ad', async () => {
  const f = await captureFixture();
  let segment = 61000, media = 68020;
  Object.assign(f.player, { getSegmentTime: () => segment, getCurrentTime: () => media });
  const intervals = [];
  f.context.setInterval = fn => { intervals.push(fn); return 1; };
  f.context.SubtitleCaptureAdapters.netflix.stop();
  f.context.SubtitleCaptureAdapters.netflix.scan({ here: () => '82070338', navigatedAt: () => 0, active: () => true, fetchSubtitle() {} });
  const tick = () => { intervals.at(-1)(); return f.messages.filter(m => m.type === 'smart-subtitles-netflix-clock').at(-1); };
  assert.equal(tick().ad, false);
  segment += 200; media += 200; assert.equal(tick().ad, false, 'playing');
  tick(); assert.equal(tick().ad, false, 'paused: neither moves');
  media += 200; assert.equal(tick().ad, true, 'the ad has started before the player says so');
});

test('the page script posts the player clock and seeks through the player, on the title only', async () => {
  const f = await captureFixture();
  f.context.SubtitleCaptureAdapters.netflix.scan({ here: () => '82070338', navigatedAt: () => 0, active: () => true, fetchSubtitle() {} });
  // The interval is not run by the fixture; call the clock as it would.
  const clocks = () => f.messages.filter(m => m.type === 'smart-subtitles-netflix-clock');
  f.window.postMessage({ type: 'smart-subtitles-netflix-seek', page: '82070338', time: 42.5 });
  f.window.postMessage({ type: 'smart-subtitles-netflix-seek', page: '1', time: 10 });
  assert.deepEqual(f.player.seeks, [42500], 'a seek for another title is ignored');
  assert.equal(clocks().length, 0, 'no clock without its interval');
});

async function adapterFixture() {
  const listeners = [], posted = [];
  const window = { addEventListener: (name, fn) => { if (name === 'message') listeners.push(fn); }, postMessage: data => posted.push(data) };
  let time = 5000; const badge = { on: false };
  const context = vm.createContext({ window, SubtitleSites: S, SubtitleCore: C, location: new URL(`${origin}/watch/82070338`), Date, performance: { now: () => time },
    document: { body: {}, fullscreenElement: null, querySelector: () => null, querySelectorAll: s => s.includes('ads-info-text') && badge.on ? [{ getBoundingClientRect: () => ({ width: 40, height: 20 }) }] : [] },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) });
  vm.runInContext((await Promise.all(['site.js', 'players/netflix.js'].map(read))).join('\n'), context);
  const events = new Map();
  const video = { currentTime: 68.03, seeking: false, paused: false, addEventListener: (name, fn) => events.set(name, fn) };
  const send = (data) => listeners.forEach(fn => fn({ source: window, origin, data: { type: 'smart-subtitles-netflix-clock', page: '82070338', at: time, segment: 61, offset: 7.02, video: video.currentTime, ad: false, duration: 3067.273, ...data } }));
  return { site: context.SubtitleSite, video, send, posted, badge, events, advance: ms => { time += ms; } };
}

test('the episode time is the <video> time minus the player offset, and unknown without a fresh reading', async () => {
  const f = await adapterFixture();
  assert.equal(f.site.id, 'netflix');
  assert.ok(Number.isNaN(f.site.subtitleTime(f.video, 0)), 'no reading yet');
  assert.equal(f.site.titleSeconds(f.video), 0);
  f.send({});
  assert.ok(Math.abs(f.site.subtitleTime(f.video, 0) - 61.01) < 1e-9);
  assert.equal(f.site.titleSeconds(f.video), 3067.273);
  f.advance(1000); f.video.currentTime = 69.03; assert.ok(Math.abs(f.site.subtitleTime(f.video, 0) - 62.01) < 1e-9, 'moves with every frame');
  f.video.currentTime = 75; assert.ok(Number.isNaN(f.site.subtitleTime(f.video, 0)), 'far from where the reading says the episode is: unknown (an ad has begun)');
  f.video.currentTime = 69.03;
  f.advance(2000); assert.ok(Number.isNaN(f.site.subtitleTime(f.video, 0)), 'a stale reading is not trusted');
  f.send({ page: '82070339' }); assert.ok(Number.isNaN(f.site.subtitleTime(f.video, 0)), 'another title\'s reading is ignored');
});

test('ads, seeks and a player that has not caught up hide the subtitles; seeking goes through the player', async () => {
  const f = await adapterFixture();
  f.send({});
  f.send({ ad: true }); assert.equal(f.site.adBreak(), true); assert.ok(Number.isNaN(f.site.subtitleTime(f.video, 0)));
  f.send({}); f.badge.on = true; assert.equal(f.site.adBreak(), true, 'the on-screen ad label alone counts');
  f.badge.on = false; assert.equal(f.site.adBreak(), false);
  // A seek: nothing until a reading taken after it.
  f.advance(10); f.events.get('seeking')(); f.video.currentTime = 2000;
  assert.ok(Number.isNaN(f.site.subtitleTime(f.video, 0)));
  f.advance(10); f.send({ video: 2000, segment: 1100, offset: 7.02 }); // the player's time still says 1107.02
  assert.ok(Number.isNaN(f.site.subtitleTime(f.video, 0)), 'player and element disagree: not caught up');
  f.send({ video: 2000, segment: 1992.98, offset: 7.02 });
  assert.ok(Math.abs(f.site.subtitleTime(f.video, 0) - 1992.98) < 1e-9);
  // Shadowing's seek: the player's own, on the episode's time; never currentTime.
  f.site.seek(f.video, 120.5, 127.52);
  assert.equal(f.video.currentTime, 2000);
  assert.deepEqual(JSON.parse(JSON.stringify(f.posted)), [{ type: 'smart-subtitles-netflix-seek', page: '82070338', time: 120.5 }]);
  assert.ok(Number.isNaN(f.site.subtitleTime(f.video, 0)), 'the old offset is dropped at once');
});

test('the subtitles stay in the part of the picture the player shows (measured 1661×764 window, 1661×860 element)', () => {
  const picture = C.pictureRect({ left: 0, top: -48, width: 1661, height: 860 }, 1920, 1080, 'contain');
  const shown = C.cropRect(picture, { left: 0, top: 0, width: 1661, height: 764 });
  assert.equal(shown.top, 0); assert.equal(shown.top + shown.height, 764);
  assert.ok(Math.abs(shown.width - 1528.9) < 0.1);
  assert.deepEqual(C.cropRect(picture, { left: 5000, top: 0, width: 10, height: 10 }), picture, 'no overlap: unchanged');
});
