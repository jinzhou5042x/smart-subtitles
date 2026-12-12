import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import '../extension/sites.js';
import { DOMParser } from './fixtures/xml.mjs';

// Shapes measured on Peacock on 2026-12-06 (capture/peacock.js): a manifest stitched with ads on
// the server, ads as periods of their own, the episode's subtitles as WebVTT segments in episode
// time. Paths and ids are made up.
const S = globalThis.SubtitleSites;
const read = file => readFile(new URL('../extension/' + file, import.meta.url), 'utf8');
const origin = 'https://www.peacocktv.com';
const watchURL = `${origin}/watch/playback/vod/_/04569a08-33e0-3835-9a21-76af2e31fa69`;
const cdn = 'https://g003-vod-us-cmaf-prd-cc.cdn.peacocktv.com';
const stitchedURL = `${cdn}/pck-vod/us-east-1/v1/dash/abc/peacock-dash-vod-2s-generic-cfd/pub/global/x/y/master_cmaf.mpd?aws.sessionId=s1`;
const content = '/pub/global/x/y/mpeg_cenc/episode/';
const text = (start, pto, number, d) => `<Period id="_PT${start}S" start="PT${start}S" duration="PT${d / 1000}S">
  <AdaptationSet contentType="video" mimeType="video/mp4"><Representation id="video/1080" bandwidth="7830000"><SegmentTemplate media="video/1080/seg-$Number$.m4s" timescale="1000" startNumber="${number}"/></Representation></AdaptationSet>
  <AdaptationSet contentType="text" group="3" lang="en" mimeType="text/vtt" segmentAlignment="true"><Label>English</Label><Role schemeIdUri="urn:mpeg:dash:role:2011" value="subtitle"/>
    <Representation bandwidth="267" id="subtitles/english"><SegmentTemplate media="subtitles/english/seg-$Number$.vtt" presentationTimeOffset="${pto}" startNumber="${number}" timescale="1000"><SegmentTimeline><S d="${d}" t="${pto}"/></SegmentTimeline></SegmentTemplate></Representation>
  </AdaptationSet></Period>`;
const ad = (id, start, d) => `<Period id="${id}" start="PT${start}S" duration="PT${d}S"><BaseURL>/atp/${id}/cmaf_2s_v2/</BaseURL>
  <AdaptationSet contentType="video" mimeType="video/mp4"><Representation id="v" bandwidth="1"><SegmentTemplate media="v/seg-$Number$.m4s" timescale="1000"/></Representation></AdaptationSet></Period>`;
// Pre-roll 30.07 s, part 1 (episode 0–424.507), two mid-roll ads, part 2 (episode 424.507–991.199).
const stitched = `<?xml version="1.0" encoding="utf-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" mediaPresentationDuration="PT1081.83S" type="static"><BaseURL>${content}</BaseURL>
${ad('_PT0S_0', 0, 30.07)}
${text(30.07, 0, 1, 424507)}
${ad('_PT424.507S_0', 454.577, 30.03)}${ad('_PT424.507S_1', 484.607, 30.03)}
${text(514.637, 424507, 2, 566692)}
</MPD>`;
const vtt = (...cues) => `WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:900000,LOCAL:00:00:00.000\n\n${cues.map(([a, b, words], i) => `${i + 1}\n${a} --> ${b} line:89%\n${words}`).join('\n\n')}\n`;
// The JSON manifest (measured 2026-12-12): the title alone, ads inserted by the player.
const psfURL = `${cdn}/pub/global/x/y/mpeg_cenc/episode/master_cmaf.psf?c3.ri=1`;
const psf = { baseUrl: `${cdn}${content}`, duration: 1310.309, periods: [{ id: '1', start: 0, duration: 1310.309,
  text: [{ id: 'subtitles/english', label: 'English', language: 'en', timelineId: 1 }],
  timelines: [{ mediaUrlTemplate: 'video/1080/seg-$Number$.m4s', startNumber: 1, segments: [{ t: 0, d: 6, r: 3 }] },
    { mediaUrlTemplate: 'subtitles/english/seg-$Number$.vtt', presentationTimeOffset: 0, startNumber: 1, segments: [{ d: 475.892, r: 0, t: 0 }, { d: 834.417, r: 0, t: 475.892 }] }],
  events: { sgai: { opportunities: [{ id: '475.892', presentationTime: 475.892, spliceStrategy: 'insert' }] } } }] };
const segments = { 1: vtt(['00:00:03.170', '00:00:04.137', 'Hello, everyone.']), 2: vtt(['00:07:10.000', '00:07:12.000', 'After the break.']) };

test('Peacock pages: /watch/playback/<kind>/<slug>/<id> is a title and its id the key', () => {
  assert.equal(S.identify(watchURL), 'peacock'); assert.equal(S.watching(watchURL), true);
  assert.equal(S.pageKey(watchURL), '04569a08-33e0-3835-9a21-76af2e31fa69');
  for (const other of [`${origin}/watch/home`, `${origin}/watch/asset/tv/the-magic-school-bus/7197029589052300112`, `${origin}/watch/kids/highlights`]) assert.equal(S.watching(other), false, other);
  assert.equal(S.identify('https://www.peacocktv.com.evil.test/watch/playback/vod/_/1'), null);
});

async function fixture() {
  const listeners = new Map(), messages = [], requests = [], resources = [];
  const location = new URL(watchURL);
  const controller = { seeks: [], seek(time) { this.seeks.push(time); } };
  const component = { __reactFiber$x: { memoizedProps: { children: [null, null, { props: { sessionController: controller } }] }, return: null } };
  const window = {
    addEventListener(name, fn) { const list = listeners.get(name) || []; list.push(fn); listeners.set(name, list); },
    postMessage(data) { messages.push(data); for (const fn of listeners.get('message') || []) fn({ source: window, origin, data }); },
    async fetch(value) {
      const url = String(value); requests.push(url);
      const number = /\/subtitles\/english\/seg-(\d+)\.vtt$/.exec(new URL(url).pathname)?.[1];
      const body = number ? segments[number] : /\.mpd/.test(url) ? stitched : /\.psf/.test(url) ? JSON.stringify(psf) : '';
      const result = new Response(body, { status: body ? 200 : 404, headers: { 'content-type': number ? 'text/vtt' : 'application/dash+xml' } });
      Object.defineProperty(result, 'url', { value: url }); return result;
    },
  };
  class XHR { open() {} addEventListener() {} }
  const history = { pushState(state, title, url) { location.href = new URL(url, location).href; }, replaceState() {} };
  const context = vm.createContext({ window, location, history, SubtitleSites: S, XMLHttpRequest: XHR, URL, Response, Intl, TextDecoder, AbortController, DOMParser, crypto: globalThis.crypto,
    performance: { now: () => 1000, getEntriesByType: () => resources.map(name => ({ name, startTime: 500 })), setResourceTimingBufferSize() {} }, setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {},
    document: { querySelector: s => s === '[data-testid="video-component"]' ? component : null, querySelectorAll: () => [] } });
  for (const file of ['sites.js', 'capture/peacock.js', 'capture.js']) vm.runInContext(await read(file), context);
  for (const fn of listeners.get('message') || []) fn({ source: window, origin, data: { type: 'smart-subtitles-active', enabled: true } });
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setTimeout(resolve, 2)); };
  return { window, messages, requests, resources, controller, context, settle, captured: () => messages.filter(m => m.type === 'smart-subtitles-captured') };
}

test('Peacock capture: one English track joined from every part, in episode time, and the timeline', async () => {
  const f = await fixture();
  await f.window.fetch(stitchedURL); await f.settle();
  // Only the episode's subtitle segments, at the manifest's BaseURL, never the ads' /atp/ paths.
  const fetched = f.requests.filter(u => /\.vtt$/.test(u));
  assert.deepEqual(fetched, [`${cdn}${content}subtitles/english/seg-1.vtt`, `${cdn}${content}subtitles/english/seg-2.vtt`]);
  const [track] = f.captured();
  assert.equal(f.captured().length, 1);
  assert.equal(track.page, '04569a08-33e0-3835-9a21-76af2e31fa69'); assert.equal(track.language, 'en'); assert.equal(track.name, 'English');
  assert.equal(track.declared, true); assert.equal(track.timeOrigin, 0);
  assert.ok(Math.abs(track.duration - 991.199) < 0.001, String(track.duration));
  // Cue times are left as the files have them (the episode's time), not moved by X-TIMESTAMP-MAP.
  assert.match(track.text, /00:00:03\.170 --> 00:00:04\.137[^\n]*\nHello, everyone\./);
  assert.match(track.text, /00:07:10\.000 --> 00:07:12\.000[^\n]*\nAfter the break\./);
  const timeline = f.messages.findLast(m => m.type === 'smart-subtitles-peacock-timeline');
  assert.equal(timeline.page, track.page);
  assert.deepEqual(JSON.parse(JSON.stringify(timeline.periods)).map(p => [p.start, +p.end.toFixed(3), p.offset]), [[30.07, 454.577, 0], [514.637, 1081.329, 424.507]]);
});

test('Peacock capture: the JSON manifest (.psf) gives the English track and the title alone on the element', async () => {
  const f = await fixture();
  f.resources.push(psfURL); f.window.postMessage({ type: 'smart-subtitles-resume' }); await f.settle();
  assert.deepEqual(f.requests.filter(u => /\.vtt$/.test(u)), [`${cdn}${content}subtitles/english/seg-1.vtt`, `${cdn}${content}subtitles/english/seg-2.vtt`]);
  const [track] = f.captured();
  assert.equal(f.captured().length, 1); assert.equal(track.language, 'en'); assert.equal(track.declared, true);
  assert.ok(Math.abs(track.duration - 1310.309) < 0.001, String(track.duration));
  assert.match(track.text, /00:07:10\.000 --> 00:07:12\.000[^\n]*\nAfter the break\./);
  const timeline = f.messages.findLast(m => m.type === 'smart-subtitles-peacock-timeline');
  assert.deepEqual(JSON.parse(JSON.stringify(timeline.periods)), [{ start: 0, end: 1310.309, offset: 0 }]);
  assert.equal(timeline.mediaDuration, 1310.309);
  // Read once per title.
  f.window.postMessage({ type: 'smart-subtitles-resume' }); await f.settle();
  assert.equal(f.requests.filter(u => /\.psf/.test(u)).length, 1);
});

test('Peacock player: with the JSON manifest, the element\'s time is the title\'s; an ad\'s media in it shows nothing', async () => {
  const p = await playerFixture();
  p.video.duration = 1310.309; p.video.currentTime = 730.17;
  p.deliver({ type: 'smart-subtitles-peacock-timeline', page: '04569a08-33e0-3835-9a21-76af2e31fa69', duration: 1310.309, mediaDuration: 1310.309, periods: [{ start: 0, end: 1310.309, offset: 0 }] });
  assert.ok(Math.abs(p.site.subtitleTime(p.video) - 730.17) < 1e-9); assert.equal(p.site.adBreak(), false);
  p.video.duration = 30.03; p.video.currentTime = 12;
  assert.ok(Number.isNaN(p.site.subtitleTime(p.video))); assert.equal(p.site.adBreak(), true);
});

test('Peacock capture: a later .psf on the same page (the next title, loaded ahead) does not replace the title', async () => {
  const f = await fixture();
  f.resources.push(psfURL); f.window.postMessage({ type: 'smart-subtitles-resume' }); await f.settle();
  const timelines = f.messages.filter(m => m.type === 'smart-subtitles-peacock-timeline').length;
  await f.window.fetch(`${cdn}/pub/global/x/y/mpeg_cenc/next-episode/master_cmaf.psf`); await f.settle();
  assert.equal(f.requests.filter(u => /\.psf/.test(u)).length, 2, 'only the player fetched the next one');
  assert.equal(f.messages.filter(m => m.type === 'smart-subtitles-peacock-timeline').length, timelines);
  assert.equal(f.captured().length, 1);
});

test('Peacock capture: a .psf whose track cannot be read whole is refused; repeats and a signed base are followed', async () => {
  const saved = JSON.stringify(psf);
  try {
    for (const change of [t => { t.mediaUrlTemplate = 'subtitles/english/seg-$Time$.vtt'; }, t => { t.segments = [{ d: 6, r: -1, t: 0 }]; }]) {
      Object.assign(psf, JSON.parse(saved)); change(psf.periods[0].timelines[1]);
      const f = await fixture();
      f.resources.push(psfURL); f.window.postMessage({ type: 'smart-subtitles-resume' }); await f.settle();
      assert.equal(f.requests.filter(u => /\.vtt/.test(u)).length, 0, JSON.stringify(psf.periods[0].timelines[1]));
      assert.equal(f.messages.filter(m => m.type === 'smart-subtitles-peacock-timeline').length, 0);
    }
    Object.assign(psf, JSON.parse(saved)); psf.baseUrl = `${cdn}${content}?token=abc`; psf.periods[0].timelines[1].segments = [{ d: 475.892, r: 1, t: 0 }];
    const f = await fixture();
    f.resources.push(psfURL); f.window.postMessage({ type: 'smart-subtitles-resume' }); await f.settle();
    assert.deepEqual(f.requests.filter(u => /\.vtt/.test(u)), [1, 2].map(n => `${cdn}${content}subtitles/english/seg-${n}.vtt?token=abc`));
  } finally { Object.assign(psf, JSON.parse(saved)); }
});

test('Peacock player: media a little longer than the manifest is still the title; media not loaded yet shows nothing', async () => {
  const p = await playerFixture();
  p.deliver({ type: 'smart-subtitles-peacock-timeline', page: '04569a08-33e0-3835-9a21-76af2e31fa69', duration: 1310.309, mediaDuration: 1310.309, periods: [{ start: 0, end: 1310.309, offset: 0 }] });
  p.video.duration = 1314.2; p.video.currentTime = 1300;
  assert.ok(Math.abs(p.site.subtitleTime(p.video) - 1300) < 1e-9); assert.equal(p.site.adBreak(), false);
  p.video.duration = NaN; p.video.currentTime = 0.4;
  assert.ok(Number.isNaN(p.site.subtitleTime(p.video))); assert.equal(p.site.adBreak(), true);
});

test('Peacock capture: the ad-free origin manifest and single segments the player loads are left out', async () => {
  const f = await fixture();
  await f.window.fetch(`${cdn}/dai/pub/global/x/y/master_cmaf.mpd`); await f.settle();
  assert.equal(f.requests.filter(u => /\.vtt$/.test(u)).length, 0);
  // With Peacock's own subtitles on, the player loads one segment at a time: part of the episode.
  await f.window.fetch(`${cdn}${content}subtitles/english/seg-1.vtt`); await f.settle();
  assert.equal(f.captured().length, 0);
});

test('Peacock capture: seeking goes through Peacock\'s session controller, on the episode\'s time', async () => {
  const f = await fixture();
  f.window.postMessage({ type: 'smart-subtitles-peacock-seek', page: '04569a08-33e0-3835-9a21-76af2e31fa69', time: 120.5 });
  f.window.postMessage({ type: 'smart-subtitles-peacock-seek', page: 'another-title', time: 5 });
  f.window.postMessage({ type: 'smart-subtitles-peacock-seek', page: '04569a08-33e0-3835-9a21-76af2e31fa69', time: -1 });
  assert.deepEqual(f.controller.seeks, [120.5]);
});

async function playerFixture() {
  const listeners = [], posted = [];
  const location = new URL(watchURL);
  const video = { currentTime: 40, seeking: false, paused: false, getBoundingClientRect: () => ({ width: 1600, height: 900 }) };
  let adMarker = false;
  const window = { addEventListener: (name, fn) => listeners.push(fn), postMessage: data => posted.push(data) };
  const context = vm.createContext({ window, location, URL, SubtitleSites: S, getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    document: { querySelector: s => adMarker && s.includes('adBreakActive') ? {} : null, querySelectorAll: s => s.includes('video') ? [video] : [] } });
  context.globalThis = context;
  vm.runInContext('globalThis.SubtitleCore = { mediaDuration: () => 0 };', context);
  for (const file of ['site.js', 'players/peacock.js']) vm.runInContext(await read(file), context);
  const deliver = data => { for (const fn of listeners) fn({ source: window, origin, data }); };
  return { site: context.SubtitleSite, video, posted, deliver, setAd: value => { adMarker = value; } };
}

test('Peacock player: the episode\'s time inside a part, nothing during ads, seeks on the episode\'s time', async () => {
  const p = await playerFixture();
  // Before the timeline arrives the time is unknown: nothing is shown.
  assert.ok(Number.isNaN(p.site.subtitleTime(p.video)));
  p.deliver({ type: 'smart-subtitles-peacock-timeline', page: '04569a08-33e0-3835-9a21-76af2e31fa69', duration: 991.199,
    periods: [{ start: 30.07, end: 454.577, offset: 0 }, { start: 514.637, end: 1081.329, offset: 424.507 }] });
  p.deliver({ type: 'smart-subtitles-peacock-timeline', page: 'another-title', duration: 1, periods: [{ start: 0, end: 1, offset: 0 }] });
  assert.ok(Math.abs(p.site.subtitleTime(p.video) - 9.93) < 1e-9);
  assert.equal(p.site.adBreak(), false);
  for (const time of [10, 470, 500]) { p.video.currentTime = time; assert.ok(Number.isNaN(p.site.subtitleTime(p.video)), String(time)); assert.equal(p.site.adBreak(), true, String(time)); }
  p.video.currentTime = 600; assert.ok(Math.abs(p.site.subtitleTime(p.video) - (424.507 + 600 - 514.637)) < 1e-9);
  assert.equal(p.site.titleSeconds(p.video), 991.199);
  // Peacock's own ad marker wins over the timeline.
  p.setAd(true); assert.ok(Number.isNaN(p.site.subtitleTime(p.video))); assert.equal(p.site.adBreak(), true); p.setAd(false);
  p.video.seeking = true; assert.ok(Number.isNaN(p.site.subtitleTime(p.video))); p.video.seeking = false;
  p.site.seek(p.video, 431.2, 999);
  assert.deepEqual(JSON.parse(JSON.stringify(p.posted.at(-1))), { type: 'smart-subtitles-peacock-seek', page: '04569a08-33e0-3835-9a21-76af2e31fa69', time: 431.2 });
});

test('Peacock capture: the .psf the player fetches is read from its own response, not fetched again', async () => {
  const f = await fixture();
  await f.window.fetch(psfURL); await f.settle();
  assert.equal(f.requests.filter(u => /\.psf/.test(u)).length, 1);
  assert.equal(f.captured().length, 1);
});
