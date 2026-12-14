import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import '../extension/sites.js';
import { DOMParser } from './fixtures/xml.mjs';

// Shapes measured on HBO Max on 2026-12-07 (capture/hbomax.js): one manifest stitched with ads on
// the server; ads name an empty subtitle file; the episode's parts share one segmented WebVTT track
// in episode time; a preview after the episode has its own asset and subtitles from 0. Paths and
// ids are made up.
const S = globalThis.SubtitleSites;
const read = file => readFile(new URL('../extension/' + file, import.meta.url), 'utf8');
const origin = 'https://www.hbomax.com';
const id = 'd598abd3-d30a-4f46-83a5-4c70b8048908';
const watchURL = `${origin}/video/watch/${id}`;
const cdn = 'https://akm.prd.media.h264.io';
const manifestURL = `${cdn}/r/dash/episode/dash.mpd?ctx=x&ismaster=1`;
const adCDN = 'https://akm.amer-free.prd.media.max.com/amer';
const ad = (start, d) => `<Period id="${Math.round(start * 1000)}" start="PT${start}S" duration="PT${d}S"><BaseURL>${adCDN}/ad-${start}/</BaseURL>
  <AdaptationSet contentType="video"><Representation id="v" bandwidth="1"><SegmentTemplate media="v/$Number$.mp4" timescale="1000"/></Representation></AdaptationSet>
  <AdaptationSet id="1" lang="en-US" contentType="text" segmentAlignment="true"><Label>en-US CC</Label><Role schemeIdUri="urn:mpeg:dash:role:2011" value="caption"/>
    <Representation mimeType="text/vtt" id="e" bandwidth="892"><BaseURL>${adCDN}/gmss/subtitle/empty-dash-subs.vtt</BaseURL></Representation></AdaptationSet></Period>`;
const text = (lang, rep, media, number, t, d, pto) => `<AdaptationSet id="${rep}" lang="${lang}" contentType="text" segmentAlignment="true"><Label>${lang} CC</Label><Role schemeIdUri="urn:mpeg:dash:role:2011" value="caption"/>
    <Representation mimeType="text/vtt" id="${rep}" bandwidth="27"><SegmentTemplate timescale="1000" startNumber="${number}"${pto === undefined ? '' : ` presentationTimeOffset="${pto}"`} media="${media}"><SegmentTimeline><S t="${t}" d="${d}"/></SegmentTimeline></SegmentTemplate></Representation></AdaptationSet>`;
const video = '<AdaptationSet contentType="video"><Representation id="v" bandwidth="1"><SegmentTemplate media="v/$Number$.mp4" timescale="1000"/></Representation></AdaptationSet>';
const part = (start, d, number, t, pto) => `<Period id="${Math.round(start * 1000)}" start="PT${start}S" duration="PT${d / 1000}S">${video}
  ${text('en-US', 't0', 't/d4d6f1/t0/$Number$.vtt', number, t, d, pto)}
  ${text('es-419', 't1', 't/d4d6f1/t1/$Number$.vtt', number, t, d, pto)}</Period>`;
const preview = (start, d) => `<Period id="${Math.round(start * 1000)}" start="PT${start}S" duration="PT${d / 1000}S"><BaseURL>${adCDN}/preview/</BaseURL>${video}
  ${text('en-US', 't0', 't/08041a0/t0/$Number$.vtt', 1, 0, d)}</Period>`;
// Pre-roll 0–38.038; part 1 (episode 0–731.313) at 38.038; ad 769.351–844.426; part 2 (episode
// 731.313–1181.429) at 844.426; a 93.927 s preview of the next episode at 1294.542.
const stitched = `<?xml version="1.0" encoding="utf-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT1388.469S">
${ad(0, 38.038)}
${part(38.038, 731313, 1, 0)}
${ad(769.351, 75.075)}
${part(844.426, 450116, 2, 731313, 731313)}
${preview(1294.542, 93927)}
</MPD>`;
// The episode without ads, fetched by the page right after dash.mpd (measured 2026-12-13).
const fallback = `<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT1181.429S">
${part(0, 731313, 1, 0)}
${part(731.313, 450116, 2, 731313, 731313)}
</MPD>`;
// The next episode's manifest, loaded about 40 s before this one's credits end, on this one's
// address (measured 2026-12-14): longer, its own asset.
const next = `<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT2100S">
${ad(0, 30)}
<Period id="30000" start="PT30S" duration="PT2070S">${video}
  ${text('en-US', 't0', 't/n3x7/t0/$Number$.vtt', 1, 0, 2070000)}</Period>
</MPD>`;
// A short video's manifest (20 s), as another player on the page could load.
const short = `<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT20S">${part(0, 20000, 1, 0)}</MPD>`;
const vtt = (...cues) => `WEBVTT\nX-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:0\n\n${cues.map(([a, b, words]) => `${a} --> ${b} position:50%\n${words}`).join('\n\n')}\n\n\n`;
const files = {
  '/r/dash/episode/t/d4d6f1/t0/1.vtt': vtt(['00:00:00.875', '00:00:02.460', '[TV static drones]']),
  '/r/dash/episode/t/d4d6f1/t0/2.vtt': vtt(['00:12:12.648', '00:12:15.651', '[indistinct chatter]']),
  '/amer/preview/t/08041a0/t0/1.vtt': vtt(['00:00:01.084', '00:00:02.585', 'This is a great day for New York.']),
  '/amer/gmss/subtitle/empty-dash-subs.vtt': 'WEBVTT\n\n',
};

test('HBO Max pages: /video/watch/<id> is a title and its id the key', () => {
  assert.equal(S.identify(watchURL), 'hbomax'); assert.equal(S.watching(watchURL), true); assert.equal(S.pageKey(watchURL), id);
  assert.equal(S.pageKey(`${watchURL}/0f1e2d3c-1111-2222-3333-444455556666`), `${id}/0f1e2d3c-1111-2222-3333-444455556666`);
  for (const other of [`${origin}/`, `${origin}/shows/the-gilded-age/abc`, `${origin}/video/watch/`]) assert.equal(S.watching(other), false, other);
  assert.equal(S.identify('https://www.hbomax.com.evil.test/video/watch/1'), null);
});

async function fixture({ videos = [] } = {}) {
  const listeners = new Map(), messages = [], requests = [];
  const location = new URL(watchURL);
  const window = {
    addEventListener(name, fn) { const list = listeners.get(name) || []; list.push(fn); listeners.set(name, list); },
    postMessage(data) { messages.push(data); for (const fn of listeners.get('message') || []) fn({ source: window, origin, data }); },
    async fetch(value) {
      const url = String(value); requests.push(url);
      const path = new URL(url).pathname, body = path.endsWith('.mpd') ? (path.includes('pause-ad') ? short : path.includes('/next/') ? next : path.endsWith('_fallback.mpd') ? fallback : stitched) : files[path] ?? '';
      const result = new Response(body, { status: body ? 200 : 404, headers: { 'content-type': path.endsWith('.mpd') ? 'application/dash+xml' : 'text/vtt' } });
      Object.defineProperty(result, 'url', { value: url }); return result;
    },
  };
  class XHR { open() {} addEventListener() {} }
  const history = { pushState(state, title, url) { location.href = new URL(url, location).href; }, replaceState() {} };
  const context = vm.createContext({ window, location, history, SubtitleSites: S, XMLHttpRequest: XHR, URL, Response, Intl, TextDecoder, AbortController, DOMParser, crypto: globalThis.crypto,
    performance: { now: () => 1000, getEntriesByType: () => [], setResourceTimingBufferSize() {} }, setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {},
    document: { querySelector: () => null, querySelectorAll: s => s.includes('video') ? videos : [] } });
  for (const file of ['sites.js', 'capture/hbomax.js', 'capture.js']) vm.runInContext(await read(file), context);
  for (const fn of listeners.get('message') || []) fn({ source: window, origin, data: { type: 'smart-subtitles-active', enabled: true } });
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setTimeout(resolve, 2)); };
  return { window, messages, requests, settle, captured: () => messages.filter(m => m.type === 'smart-subtitles-captured') };
}

test('HBO Max capture: the episode\'s track joined across ads, without the preview or the ads\' empty files', async () => {
  const f = await fixture();
  await f.window.fetch(manifestURL); await f.settle();
  const vtts = f.requests.filter(u => /\.vtt$/.test(u)).map(u => new URL(u).pathname);
  // Only the episode's segments: never the preview's, never the ads' empty file.
  assert.deepEqual(vtts, ['/r/dash/episode/t/d4d6f1/t0/1.vtt', '/r/dash/episode/t/d4d6f1/t0/2.vtt']);
  assert.equal(f.messages.some(m => m.type === 'smart-subtitles-capture-error'), false);
  assert.equal(vtts.some(p => p.includes('empty-dash-subs')), false);
  assert.equal(vtts.some(p => p.includes('/t1/')), false, 'Spanish is not read');
  const captured = f.captured();
  assert.equal(captured.length, 1);
  const [track] = captured;
  assert.equal(track.page, id); assert.equal(track.language, 'en'); assert.equal(track.name, 'en-US CC'); assert.equal(track.declared, true);
  assert.ok(Math.abs(track.duration - 1181.429) < 0.001, String(track.duration));
  assert.match(track.text, /00:00:00\.875 --> 00:00:02\.460[^\n]*\n\[TV static drones\]/);
  assert.match(track.text, /00:12:12\.648 --> 00:12:15\.651[^\n]*\n\[indistinct chatter\]/);
  assert.doesNotMatch(track.text, /New York/);
  const timeline = f.messages.findLast(m => m.type === 'smart-subtitles-hbomax-timeline');
  assert.equal(timeline.page, id);
  assert.deepEqual(JSON.parse(JSON.stringify(timeline.periods)).map(p => [p.start, +p.end.toFixed(3), +p.offset.toFixed(3)]), [[38.038, 769.351, 0], [844.426, 1294.542, 731.313]]);
  assert.deepEqual(JSON.parse(JSON.stringify(timeline.ads)).map(p => [p.start, +p.end.toFixed(3)]), [[0, 38.038], [769.351, 844.426]]);
});

test('HBO Max capture: a segment the player loads with its own captions on is not a track', async () => {
  const f = await fixture();
  await f.window.fetch(manifestURL); await f.settle();
  const before = f.captured().length;
  await f.window.fetch(`${cdn}/r/dash/episode/t/d4d6f1/t0/2.vtt`); await f.settle();
  assert.equal(f.captured().length, before);
});

async function playerFixture() {
  const listeners = [], posted = [];
  const location = new URL(watchURL);
  const video = { currentTime: 40, seeking: false, paused: false, getBoundingClientRect: () => ({ width: 1600, height: 900 }) };
  let adLabel = false;
  const window = { addEventListener: (name, fn) => listeners.push(fn), postMessage: data => posted.push(data) };
  const context = vm.createContext({ window, location, URL, SubtitleSites: S, getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    document: { querySelector: s => adLabel && s.includes('player-ux-ad-label') ? {} : null, querySelectorAll: s => s.includes('video') ? [video] : [] } });
  context.globalThis = context;
  vm.runInContext('globalThis.SubtitleCore = { mediaDuration: () => 0 };', context);
  for (const file of ['site.js', 'players/hbomax.js']) vm.runInContext(await read(file), context);
  const deliver = data => { for (const fn of listeners) fn({ source: window, origin, data }); };
  return { site: context.SubtitleSite, video, posted, deliver, setAd: value => { adLabel = value; } };
}

test('HBO Max player: the episode\'s time inside a part, nothing in ads or the preview, seeks into the right part', async () => {
  const p = await playerFixture();
  assert.deepEqual(JSON.parse(JSON.stringify(p.posted)), [{ type: 'smart-subtitles-hbomax-hello' }]);
  assert.ok(Number.isNaN(p.site.subtitleTime(p.video)));
  p.deliver({ type: 'smart-subtitles-hbomax-timeline', page: id, duration: 1181.429,
    periods: [{ start: 38.038, end: 769.351, offset: 0 }, { start: 844.426, end: 1294.542, offset: 731.313 }], ads: [{ start: 0, end: 38.038 }, { start: 769.351, end: 844.426 }] });
  p.deliver({ type: 'smart-subtitles-hbomax-timeline', page: 'another', duration: 1, periods: [{ start: 0, end: 1, offset: 0 }] });
  assert.ok(Math.abs(p.site.subtitleTime(p.video) - 1.962) < 1e-9);
  assert.equal(p.site.adBreak(), false);
  for (const time of [10, 800]) { p.video.currentTime = time; assert.ok(Number.isNaN(p.site.subtitleTime(p.video)), String(time)); assert.equal(p.site.adBreak(), true, String(time)); }
  // The preview after the episode is neither the episode nor an ad.
  p.video.currentTime = 1300; assert.ok(Number.isNaN(p.site.subtitleTime(p.video))); assert.equal(p.site.adBreak(), false);
  p.video.currentTime = 900; assert.ok(Math.abs(p.site.subtitleTime(p.video) - (731.313 + 900 - 844.426)) < 1e-9);
  assert.equal(p.site.titleSeconds(p.video), 1181.429);
  p.setAd(true); assert.ok(Number.isNaN(p.site.subtitleTime(p.video))); assert.equal(p.site.adBreak(), true); p.setAd(false);
  // A line in part 1 while part 2 plays: the element's time comes from part 1, not from the current offset.
  p.site.seek(p.video, 702, 900 - 55.574 + 702);
  assert.ok(Math.abs(p.video.currentTime - (38.038 + 702)) < 1e-9);
  p.site.seek(p.video, 5000, 123); assert.equal(p.video.currentTime, 123);
});

test('HBO Max capture: a shorter manifest loaded later on the page does not replace the episode one', async () => {
  const f = await fixture();
  await f.window.fetch(manifestURL); await f.settle();
  await f.window.fetch(`${cdn}/r/dash/pause-ad/dash.mpd`); await f.settle();
  f.window.postMessage({ type: 'smart-subtitles-hbomax-hello' });
  const timeline = f.messages.findLast(m => m.type === 'smart-subtitles-hbomax-timeline');
  assert.equal(timeline.duration.toFixed(3), '1181.429');
});

test('HBO Max capture: the ad-free fallback manifest never replaces the stitched one', async () => {
  const f = await fixture();
  await f.window.fetch(manifestURL); await f.settle();
  await f.window.fetch(`${cdn}/r/dash/episode/384206_fallback.mpd?ctx=x`); await f.settle();
  f.window.postMessage({ type: 'smart-subtitles-hbomax-hello' });
  const timeline = f.messages.findLast(m => m.type === 'smart-subtitles-hbomax-timeline');
  assert.equal(timeline.periods.map(p => p.start.toFixed(3)).join(), '38.038,844.426');
  assert.equal(timeline.ads.length, 2);
});

test('HBO Max capture: the manifest of the next episode, loaded before the address changes, never replaces the one playing', async () => {
  const timelineOf = f => { f.window.postMessage({ type: 'smart-subtitles-hbomax-hello' }); return f.messages.findLast(m => m.type === 'smart-subtitles-hbomax-timeline'); };
  // The element plays this episode's stream (1388.469 s).
  const f = await fixture({ videos: [{ duration: 1388.469 }] });
  await f.window.fetch(manifestURL); await f.settle();
  await f.window.fetch(`${cdn}/r/dash/next/dash.mpd?ctx=y`); await f.settle();
  assert.equal(timelineOf(f).periods.map(p => p.start.toFixed(3)).join(), '38.038,844.426');
  // Before the element's length is known, the longest manifest still wins (as before).
  const g = await fixture();
  await g.window.fetch(manifestURL); await g.settle();
  await g.window.fetch(`${cdn}/r/dash/next/dash.mpd?ctx=y`); await g.settle();
  assert.equal(timelineOf(g).periods.map(p => p.start).join(), '30');
});
