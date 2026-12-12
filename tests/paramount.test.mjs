import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import '../extension/sites.js';
import { DOMParser } from './fixtures/xml.mjs';

// Shapes measured on Paramount+ on 2026-12-11 (capture/paramount.js): Google's ad insertion serves
// one DASH manifest with the ads as periods of their own, without text; the title's English
// subtitles are one WebVTT file (older packaging) or WebVTT in fragmented MP4 segments (newer).
// Paths, ids and lines are made up.
const S = globalThis.SubtitleSites;
const read = file => readFile(new URL('../extension/' + file, import.meta.url), 'utf8');
const origin = 'https://www.paramountplus.com';
const id = 'jzfISYtV0qTGSg_ohRqNz_9d3_ha4sXH', movie = 'ALVE01M6NDTP6WE16B9G0S4GXNT7NT';
const dai = vid => `https://pubads.g.doubleclick.net/ondemand/dash/content/2606681/vid/${vid}/TUL/streams/23b35784/manifest.mpd?CMCD=ot%3Dm`;
const cdn = 'https://vod-gcs-cedexis.cbsaavideo.com/intl_vms/2021/09/15/1946569795888/1199028_cenc_fmp4_dash/';
const precon = 'https://vod.pplus.paramount.tech/intl_vms/2026/11/05/ALVE/4615089_cenc_precon_dash/';
const av = '<AdaptationSet contentType="video"><Representation id="v" bandwidth="1"><BaseURL>v.mp4</BaseURL></Representation></AdaptationSet><AdaptationSet contentType="audio" lang="en"><Representation id="a" bandwidth="1"><BaseURL>a.mp4</BaseURL></Representation></AdaptationSet>';
const ad = (name, d) => `<Period id="${name}" duration="PT${d}S"><BaseURL>https://rr4---sn-x.googlevideo.com/videoplayback?id=${name}&amp;</BaseURL>${av}</Period>`;
const sidecar = (lang, file) => `<AdaptationSet id="8" lang="${lang}" contentType="text"><Role schemeIdUri="urn:mpeg:dash:role:2011" value="subtitle"/><Representation mimeType="text/vtt" id="14" bandwidth="431"><BaseURL>${file}</BaseURL></Representation></AdaptationSet>`;
// A pre-roll of 30.03 + 4.004 s, the episode (1328.536 s) cut by a mid-roll at 600 s.
const episode = `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011" type="static" mediaPresentationDuration="PT1392.57S">
  <BaseURL>${cdn}</BaseURL>
  ${ad('pre-roll-1-ad-1', 30.03)}${ad('pre-roll-1-ad-2', 4.004)}
  <Period id="0" duration="PT600S">${av}${sidecar('en', 'en.vtt')}${sidecar('es', 'es.vtt')}</Period>
  ${ad('mid-roll-1-ad-1', 30)}
  <Period id="1" duration="PT728.536S">${av}${sidecar('en', 'en.vtt')}${sidecar('es', 'es.vtt')}</Period>
</MPD>`;
// A movie in the newer packaging: WebVTT in MP4, 3 segments of 6 s.
const film = `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" profiles="urn:mpeg:dash:profile:isoff-live:2011" type="static" mediaPresentationDuration="PT18S">
  <BaseURL>${precon}</BaseURL>
  <Period id="0" duration="PT18S">
    <AdaptationSet contentType="video"><Representation id="v" bandwidth="1"><SegmentTemplate timescale="24000" media="V/seg_$Number$.m4s" initialization="V/init.mp4"><SegmentTimeline><S d="144144" r="2"/></SegmentTimeline></SegmentTemplate></Representation></AdaptationSet>
    <AdaptationSet id="4" lang="en-US" contentType="text" segmentAlignment="true"><Role schemeIdUri="urn:mpeg:dash:role:2011" value="main"/>
      <Representation mimeType="application/mp4" codecs="wvtt" id="8" bandwidth="1206">
        <SegmentTemplate timescale="1000" startNumber="1" media="MOVIE_V1/seg_$Number$.m4s" initialization="MOVIE_V1/vtt_init.mp4"><SegmentTimeline><S d="6000" r="2"/></SegmentTimeline></SegmentTemplate>
      </Representation></AdaptationSet>
  </Period>
</MPD>`;
// The home page's preview: HLS without subtitles in the real one; this one lists a file it must not read.
const preview = '#EXTM3U\n#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",LANGUAGE="en",URI="subs.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1\nv.m3u8\n';

// ISO BMFF boxes for WebVTT in MP4 (ISO/IEC 14496-30), as the real track has them.
const u32 = n => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const box = (type, ...parts) => { const body = parts.flatMap(p => typeof p === 'string' ? [...Buffer.from(p)] : p); return [...u32(body.length + 8), ...Buffer.from(type), ...body]; };
const full = (type, version, flags, ...parts) => box(type, [version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255], ...parts);
const stsd = full('stsd', 0, 0, u32(1), box('wvtt', new Array(8).fill(0), box('vttC', 'WEBVTT')));
const mdhd = full('mdhd', 0, 0, u32(0), u32(0), u32(1000), u32(0), [0x15, 0xc7, 0, 0]);
const init = new Uint8Array([...box('ftyp', 'iso6', [0, 0, 0, 0]),
  ...box('moov', full('mvhd', 0, 0, new Array(96).fill(0)), box('trak', box('mdia', mdhd, box('minf', box('stbl', stsd)))))]);
// One fragment: samples of [duration ms, cues], starting at `time` ms; default-base-is-moof.
function fragment(sequence, time, samples) {
  const data = samples.map(([, cues]) => cues.length ? cues.flatMap(([settings, text]) => box('vttc', settings ? box('sttg', settings) : [], box('payl', text))) : box('vtte'));
  const traf = offset => box('traf', full('tfhd', 0, 0x020000, u32(1)), full('tfdt', 1, 0, u32(0), u32(time)),
    full('trun', 0, 0x301, u32(samples.length), u32(offset), ...samples.map(([d], i) => [...u32(d), ...u32(data[i].length)])));
  const moofSize = box('moof', full('mfhd', 0, 0, u32(sequence)), traf(0)).length;
  return new Uint8Array([...box('styp', 'msdh', [0, 0, 0, 0]), ...box('moof', full('mfhd', 0, 0, u32(sequence)), traf(moofSize + 8)), ...box('mdat', data.flat())]);
}

const vtt = (...cues) => `WEBVTT\n\n${cues.map(([a, b, words]) => `${a} --> ${b} line:85% position:50% size:45% align:center\n${words}`).join('\n\n')}\n\n`;
const files = {
  [`${cdn}en.vtt`]: vtt(['00:00:05.171', '00:00:07.374', '(insects trilling)'], ['00:12:07.560', '00:12:09.562', 'How much could we sell it for?']),
  [`${cdn}es.vtt`]: vtt(['00:00:05.171', '00:00:07.374', '(insectos)']),
  [`${precon}MOVIE_V1/vtt_init.mp4`]: init,
  [`${precon}MOVIE_V1/seg_1.m4s`]: fragment(1, 0, [[6000, []]]),
  // A cue from 10.5 s to 13 s is written in both fragments it spans.
  [`${precon}MOVIE_V1/seg_2.m4s`]: fragment(2, 6000, [[1200, []], [1300, [['line:85% position:50% align:center', '[ENGINE STARTS]']]], [3000, []], [500, [['', 'Let\'s go.']]]]),
  [`${precon}MOVIE_V1/seg_3.m4s`]: fragment(3, 12000, [[1000, [['', 'Let\'s go.']]], [5000, []]]),
  'https://splice-media.paramountplus.com/assets/splice_preview/x/subs.m3u8': '#EXTM3U\n#EXT-X-ENDLIST\n',
};

test('Paramount+ pages: an episode or movie\'s playback is a title and its content id the key', () => {
  for (const [url, key] of [[`${origin}/shows/video/${id}/`, id], [`${origin}/shows/ghosts/video/${movie}/ghosts-the-mirror-part-2`, movie], [`${origin}/movies/video/${movie}/#open`, movie]]) {
    assert.equal(S.identify(url), 'paramount'); assert.equal(S.watching(url), true, url); assert.equal(S.pageKey(url), key);
  }
  for (const other of [`${origin}/`, `${origin}/home/`, `${origin}/shows/ghosts/`, `${origin}/movies/`, `${origin}/live-tv/`, `${origin}/shows/video/`]) assert.equal(S.watching(other), false, other);
  assert.equal(S.identify('https://www.paramountplus.com.evil.test/shows/video/abc/'), null);
});

async function fixture(page = `${origin}/shows/video/${id}/`) {
  const listeners = new Map(), messages = [], requests = [];
  const location = new URL(page);
  const window = {
    addEventListener(name, fn) { const list = listeners.get(name) || []; list.push(fn); listeners.set(name, list); },
    postMessage(data) { messages.push(data); for (const fn of listeners.get('message') || []) fn({ source: window, origin, data }); },
    async fetch(value) {
      const url = String(value); requests.push(url);
      const plain = url.replace(/[?#].*$/, '');
      const body = /manifest\.mpd/.test(url) ? (url.includes(movie) ? film : episode) : /\.m3u8$/.test(plain) ? (files[plain] || preview) : files[plain];
      const type = /\.mpd/.test(url) ? 'application/dash+xml' : /\.m3u8/.test(plain) ? 'application/vnd.apple.mpegurl' : /\.vtt$/.test(plain) ? 'text/vtt' : 'video/mp4';
      const result = new Response(body ?? '', { status: body ? 200 : 404, headers: { 'content-type': type } });
      Object.defineProperty(result, 'url', { value: url }); return result;
    },
  };
  class XHR { open() {} addEventListener() {} }
  const history = { pushState(state, title, url) { location.href = new URL(url, location).href; }, replaceState() {} };
  const context = vm.createContext({ window, location, history, SubtitleSites: S, XMLHttpRequest: XHR, URL, Response, Intl, TextDecoder, AbortController, DOMParser, DataView, Uint8Array, crypto: globalThis.crypto,
    performance: { now: () => 1000, getEntriesByType: () => [], setResourceTimingBufferSize() {} }, setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {},
    document: { querySelector: () => null, querySelectorAll: () => [] } });
  for (const file of ['sites.js', 'capture/paramount.js', 'capture.js']) vm.runInContext(await read(file), context);
  for (const fn of listeners.get('message') || []) fn({ source: window, origin, data: { type: 'smart-subtitles-active', enabled: true } });
  const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(resolve => setTimeout(resolve, 2)); };
  return { window, messages, requests, settle, captured: () => messages.filter(m => m.type === 'smart-subtitles-captured') };
}

test('Paramount+ capture: the episode\'s English file, its parts between the ads', async () => {
  const f = await fixture();
  await f.window.fetch(dai(id)); await f.settle();
  const vtts = f.requests.filter(u => /\.vtt/.test(u));
  assert.deepEqual(vtts, [`${cdn}en.vtt`], 'Spanish is not read');
  assert.equal(f.messages.some(m => m.type === 'smart-subtitles-capture-error'), false);
  const captured = f.captured();
  assert.equal(captured.length, 1);
  const [track] = captured;
  assert.equal(track.page, id); assert.equal(track.language, 'en'); assert.equal(track.declared, true);
  assert.equal(track.duration.toFixed(3), '1328.536');
  assert.match(track.text, /00:12:07\.560 --> 00:12:09\.562[^\n]*\nHow much could we sell it for\?/);
  const timeline = f.messages.findLast(m => m.type === 'smart-subtitles-paramount-timeline');
  assert.equal(timeline.page, id);
  assert.deepEqual(JSON.parse(JSON.stringify(timeline.periods)).map(p => [+p.start.toFixed(3), +p.end.toFixed(3), +p.offset.toFixed(3)]), [[34.034, 634.034, 0], [664.034, 1392.57, 600]]);
  assert.deepEqual(JSON.parse(JSON.stringify(timeline.ads)).map(p => [+p.start.toFixed(3), +p.end.toFixed(3)]), [[0, 30.03], [30.03, 34.034], [634.034, 664.034]]);
  // The player's own request for the same file, and for Spanish, add nothing.
  await f.window.fetch(`${cdn}en.vtt?CMCD=br%3D0`); await f.window.fetch(`${cdn}es.vtt?CMCD=br%3D0`); await f.settle();
  assert.equal(f.captured().filter(m => /Spanish|insectos/.test(m.text)).length, 0);
});

test('Paramount+ capture: a movie\'s WebVTT in MP4 is joined, a cue across fragments kept once', async () => {
  const f = await fixture(`${origin}/movies/video/${movie}/#open`);
  await f.window.fetch(dai(movie)); await f.settle();
  assert.equal(f.messages.some(m => m.type === 'smart-subtitles-capture-error'), false);
  const [track] = f.captured();
  assert.equal(track.page, movie); assert.equal(track.language, 'en');
  assert.equal(track.text, 'WEBVTT\n\n00:00:07.200 --> 00:00:08.500 line:85% position:50% align:center\n[ENGINE STARTS]\n\n00:00:11.500 --> 00:00:13.000\nLet\'s go.\n');
});

test('Paramount+ capture: another title\'s manifest and the home page preview are not read', async () => {
  const f = await fixture();
  await f.window.fetch(dai(movie)); await f.settle();
  await f.window.fetch('https://splice-media.paramountplus.com/assets/splice_preview/x/master.m3u8'); await f.settle();
  assert.equal(f.captured().length, 0);
  assert.equal(f.requests.some(u => /\.m4s|\.vtt|subs\.m3u8/.test(u)), false, f.requests.join('\n'));
});

test('Paramount+ player: the title\'s time inside a part, nothing in ads, seeks into the right part', async () => {
  const listeners = [], posted = [];
  const location = new URL(`${origin}/shows/video/${id}/`);
  const video = { currentTime: 40, seeking: false, paused: false, getBoundingClientRect: () => ({ width: 1600, height: 900 }) };
  const window = { addEventListener: (name, fn) => listeners.push(fn), postMessage: data => posted.push(data) };
  const context = vm.createContext({ window, location, URL, SubtitleSites: S, getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    document: { querySelector: () => null, querySelectorAll: s => s.includes('video') ? [video] : [] } });
  context.globalThis = context;
  vm.runInContext('globalThis.SubtitleCore = { mediaDuration: () => 0 };', context);
  for (const file of ['site.js', 'players/paramount.js']) vm.runInContext(await read(file), context);
  const site = context.SubtitleSite;
  assert.deepEqual(JSON.parse(JSON.stringify(posted)), [{ type: 'smart-subtitles-paramount-hello' }]);
  for (const fn of listeners) fn({ source: window, origin, data: { type: 'smart-subtitles-paramount-timeline', page: id, duration: 1328.536,
    periods: [{ start: 34.034, end: 634.034, offset: 0 }, { start: 664.034, end: 1392.57, offset: 600 }], ads: [{ start: 0, end: 34.034 }, { start: 634.034, end: 664.034 }] } });
  assert.ok(Math.abs(site.subtitleTime(video) - 5.966) < 1e-9);
  for (const time of [10, 650]) { video.currentTime = time; assert.ok(Number.isNaN(site.subtitleTime(video)), String(time)); assert.equal(site.adBreak(), true, String(time)); }
  video.currentTime = 700; assert.ok(Math.abs(site.subtitleTime(video) - (600 + 700 - 664.034)) < 1e-9);
  assert.equal(site.titleSeconds(video), 1328.536);
  site.seek(video, 127.56, 0); assert.ok(Math.abs(video.currentTime - (34.034 + 127.56)) < 1e-9);
  site.seek(video, 700, 0); assert.ok(Math.abs(video.currentTime - (664.034 + 100)) < 1e-9);
});
