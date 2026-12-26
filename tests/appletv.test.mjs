import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import '../extension/sites.js';

// Shapes measured on Apple TV on 2026-12-07 (capture/appletv.js): the title plays in a dialog over
// an unchanged URL; its HLS master lists English, English SDH and other languages on several
// pathways; the media playlists hold an Apple TV logo, a promo with its own subtitles, the episode
// and end cards between discontinuities, and the video playlist's parts are a little shorter than
// the subtitle playlist's. Paths and ids are made up.
const read = file => readFile(new URL('../extension/' + file, import.meta.url), 'utf8');
const origin = 'https://tv.apple.com';
const edge = 'https://play-edge.itunes.apple.com/WebObjects/MZPlayLocal.woa/hls/subscription';
const masterURL = id => `${edge}/playlist.m3u8?cc=US&a=${id}&id=${id}&l=en-US&vsgn=x`;
// A preview's playlist, prefetched by the page: no signed playback parameters (measured 2026-12-12).
const previewURL = id => `${edge}/playlist.m3u8?cc=US&a=${id}&id=${id}&l=en-US`;
const media = (name, language, pathway, uri, extra = '') => `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub-${pathway}",NAME="${name}",LANGUAGE="${language}",AUTOSELECT=YES,${extra}PATHWAY-ID="${pathway}",URI="${uri}"`;
const master = `#EXTM3U
${media('English', 'en', 'ap1', 'stream/sub-en.m3u8')}
${media('English', 'en', 'fa', 'stream/sub-en-fa.m3u8')}
${media('English ', 'en', 'ap1', 'stream/sub-en-sdh.m3u8', 'CHARACTERISTICS="public.accessibility.describes-music-and-sound",')}
${media('Español', 'es-419', 'ap1', 'stream/sub-es.m3u8')}
#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1084x542,SUBTITLES="sub-fa",PATHWAY-ID="fa"
stream/video-fa.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1084x542,SUBTITLES="sub-ap1",PATHWAY-ID="ap1"
stream/video.m3u8
`;
const playlist = (parts, file) => `#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXT-X-PLAYLIST-TYPE:VOD\n${parts.map((p, i) => `${i ? '#EXT-X-DISCONTINUITY\n' : ''}${p.map(d => `#EXTINF:${d},\n${file(i)}`).join('\n')}`).join('\n')}\n#EXT-X-ENDLIST\n`;
const subtitleFile = i => ['empty-8126.webvtt', 'P15_A68_en_subtitles_V2-0.webvtt', 'empty-4180.webvtt', '#EXT-X-BYTERANGE:116070@0\nP14_A17_en_subtitles_V2-.webvtt', 'empty-16161.webvtt'][i];
const files = {
  '/stream/sub-en.m3u8': playlist([[8.126], [31.208], [4.18], [3000, 411.151], [16.161]], subtitleFile),
  '/stream/video.m3u8': playlist([[8.008], [31.073], [4.046], [3000, 410.991], [16.016]], i => `video-${i}.m4s`),
  '/stream/P14_A17_en_subtitles_V2-.webvtt': 'WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:900000,LOCAL:00:00:00.000\n\n00:00:06.423 --> 00:00:08.926 align:middle line:85%\nSo, here\'s the thing about fish.\n\n00:20:00.000 --> 00:20:02.000\nNice and cool.\n',
  '/stream/P15_A68_en_subtitles_V2-0.webvtt': 'WEBVTT\n\n00:00:02.000 --> 00:00:04.000\nWhat are you looking to accomplish?\n',
};

function pageFixture() {
  const listeners = new Map(), messages = [], requests = [];
  let open = false, width = 1600, now = 1000;
  const dataset = {};
  const location = new URL(`${origin}/`);
  const window = {
    addEventListener(name, fn) { const list = listeners.get(name) || []; list.push(fn); listeners.set(name, list); },
    postMessage(data) { messages.push(data); for (const fn of listeners.get('message') || []) fn({ source: window, origin, data }); },
    async fetch(value) {
      const url = String(value); requests.push(url);
      const path = new URL(url).pathname.replace('/WebObjects/MZPlayLocal.woa/hls/subscription', ''), body = path === '/playlist.m3u8' ? master : files[path] ?? '';
      const result = new Response(body, { status: body ? 200 : 404, headers: { 'content-type': /m3u8$/.test(path) ? 'application/vnd.apple.mpegurl' : 'text/vtt' } });
      Object.defineProperty(result, 'url', { value: url }); return result;
    },
  };
  const document = { documentElement: { dataset }, querySelector: s => open && s.startsWith('dialog.playback-view') ? { getBoundingClientRect: () => ({ width, height: width * 0.56 }) } : null, querySelectorAll: () => [] };
  return { window, location, document, dataset, messages, requests, listeners, now: () => now, tick: s => { now += s * 1000; }, setOpen: (v, w = 1600) => { open = v; width = w; } };
}

async function captureFixture({ open = false, entries = [] } = {}) {
  const f = pageFixture(), timers = [];
  f.setOpen(open);
  class XHR { open() {} addEventListener() {} }
  const context = vm.createContext({ window: f.window, fetch: f.window.fetch, location: f.location, document: f.document, XMLHttpRequest: XHR, URL, Response, Intl, TextDecoder, AbortController, crypto: globalThis.crypto,
    performance: { now: f.now, getEntriesByType: () => entries, setResourceTimingBufferSize() {} }, setTimeout, clearTimeout, setInterval: fn => timers.push(fn), clearInterval() {} });
  context.globalThis = context;
  for (const file of ['sites.js', 'capture/appletv.js', 'capture.js']) vm.runInContext(await read(file), context);
  for (const fn of f.listeners.get('message') || []) fn({ source: f.window, origin, data: { type: 'quill-subtitles-active', enabled: true } });
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setTimeout(resolve, 2)); };
  // The page script's own timer.
  const check = () => { for (const fn of timers) fn(); };
  return { ...f, settle, check, sites: context.SubtitleSites, captured: () => f.messages.filter(m => m.type === 'quill-subtitles-captured') };
}

test('Apple TV pages: a title is in playback only while the player names it on <html>', () => {
  const S = globalThis.SubtitleSites, home = `${origin}/us/show/bad-monkey/umc.cmc.x`;
  assert.equal(S.identify(home), 'appletv'); assert.equal(S.identify('https://www.apple.com/tv/'), null); assert.equal(S.identify('https://tv.apple.com.evil.test/'), null);
  const saved = globalThis.document; globalThis.document = { documentElement: { dataset: {} } };
  try {
    assert.equal(S.watching(home), false); assert.equal(S.pageKey(home), '');
    globalThis.document.documentElement.dataset.quillSubtitlesTitle = '1745459201';
    assert.equal(S.watching(home), true); assert.equal(S.pageKey(home), '1745459201');
  } finally { globalThis.document = saved; }
});

test('Apple TV capture: the episode\'s English dialogue subtitles, placed on the video\'s timeline, without the promo', async () => {
  const f = await captureFixture();
  // A preview on the home page loads a master with the player closed: not a title.
  await f.window.fetch(masterURL('9999999999')); await f.settle();
  assert.equal(f.dataset.quillSubtitlesTitle, undefined);
  assert.equal(f.requests.length, 1, 'nothing read for a preview');
  f.tick(30); f.setOpen(true);
  await f.window.fetch(masterURL('1745459201')); await f.settle();
  assert.equal(f.dataset.quillSubtitlesTitle, '1745459201');
  const paths = f.requests.map(u => new URL(u).pathname.split('/').at(-1));
  assert.ok(paths.includes('sub-en.m3u8') && paths.includes('video.m3u8'));
  for (const other of ['sub-en-fa.m3u8', 'sub-en-sdh.m3u8', 'sub-es.m3u8', 'video-fa.m3u8', 'P15_A68_en_subtitles_V2-0.webvtt']) assert.equal(paths.includes(other), false, other);
  assert.equal(paths.filter(p => p === 'P14_A17_en_subtitles_V2-.webvtt').length, 1, 'the episode file once');
  assert.equal(f.messages.some(m => m.type === 'quill-subtitles-capture-error'), false);
  const [track, ...more] = f.captured();
  assert.equal(more.length, 0);
  assert.equal(track.page, '1745459201'); assert.equal(track.language, 'en'); assert.equal(track.declared, true);
  assert.ok(Math.abs(track.duration - 3411.151) < 1e-6);
  assert.match(track.text, /00:00:06\.423 --> 00:00:08\.926[^\n]*\nSo, here's the thing about fish\./);
  assert.doesNotMatch(track.text, /accomplish/);
  const timeline = f.messages.findLast(m => m.type === 'quill-subtitles-appletv-timeline');
  assert.equal(timeline.page, '1745459201');
  // The video playlist's part (43.127 s), not the subtitle playlist's (43.514 s).
  assert.deepEqual(JSON.parse(JSON.stringify(timeline.periods)).map(p => [+p.start.toFixed(3), +p.end.toFixed(3), p.offset]), [[43.127, 3454.118, 0]]);
  assert.equal(timeline.ads.length, 0);
  // The player closes: no title any more.
  f.setOpen(false); f.check();
  assert.equal(f.dataset.quillSubtitlesTitle, undefined);
});

test('Apple TV capture: a master loaded just before the player opens is the title, without a scan from the extension', async () => {
  const f = await captureFixture();
  await f.window.fetch(masterURL('1745459201')); await f.settle();
  assert.equal(f.dataset.quillSubtitlesTitle, undefined, 'the player is not open yet');
  f.tick(1); f.setOpen(true); f.check(); await f.settle();
  assert.equal(f.dataset.quillSubtitlesTitle, '1745459201');
  assert.equal(f.captured().length, 1);
  // One loaded long before the player opened (a preview) is not.
  const g = await captureFixture();
  await g.window.fetch(masterURL('9999999999')); await g.settle();
  g.tick(30); g.setOpen(true); g.check(); await g.settle();
  assert.equal(g.dataset.quillSubtitlesTitle, undefined);
});

test('Apple TV capture: injected after playback started, the master of the player is read again from the resource list', async () => {
  const f = await captureFixture({ open: true, entries: [{ name: masterURL('9999999999'), startTime: 10 }, { name: masterURL('1745459201'), startTime: 400 }] });
  f.check(); await f.settle();
  assert.equal(f.dataset.quillSubtitlesTitle, '1745459201');
  const [track] = f.captured();
  assert.equal(track.page, '1745459201'); assert.match(track.text, /thing about fish/);
  assert.ok(f.messages.some(m => m.type === 'quill-subtitles-appletv-timeline' && m.page === '1745459201'));
});

test('Apple TV capture: the subtitle file the player loads itself is not a track', async () => {
  const f = await captureFixture();
  f.setOpen(true); await f.window.fetch(masterURL('1745459201')); await f.settle();
  const before = f.captured().length;
  await f.window.fetch(`${edge}/stream/P14_A17_en_subtitles_V2-.webvtt?x=1`); await f.window.fetch(`${edge}/stream/P15_A68_en_subtitles_V2-0.webvtt`); await f.settle();
  assert.equal(f.captured().length, before);
});

test('Apple TV player: episode time inside its part, the logo, promo and end cards wait like ads, seeks by the element', async () => {
  const f = pageFixture(), posted = [], listeners = [];
  const video = { currentTime: 50, seeking: false, paused: false, getBoundingClientRect: () => ({ width: 1600, height: 900 }) };
  const window = { addEventListener: (name, fn) => listeners.push(fn), postMessage: data => posted.push(data) };
  const dialog = { querySelectorAll: () => [video], getBoundingClientRect: () => ({ width: 1600, height: 900 }) };
  const document = { body: {}, fullscreenElement: null, documentElement: f.document.documentElement, querySelector: s => s.startsWith('dialog.playback-view') ? dialog : null, querySelectorAll: () => [] };
  const context = vm.createContext({ window, location: f.location, URL, document, getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) });
  context.globalThis = context;
  vm.runInContext('globalThis.SubtitleCore = { mediaDuration: () => 0 };', context);
  for (const file of ['sites.js', 'site.js', 'players/appletv.js']) vm.runInContext(await read(file), context);
  const site = context.SubtitleSite, deliver = data => { for (const fn of listeners) fn({ source: window, origin, data }); };
  f.dataset.quillSubtitlesTitle = '1745459201';
  assert.deepEqual(JSON.parse(JSON.stringify(posted)), [{ type: 'quill-subtitles-appletv-hello' }]);
  assert.equal(site.isWatchPage(), true); assert.equal(site.episodeKey(), '1745459201');
  assert.equal(site.contentVideo(), video); assert.equal(site.overlayParent(), dialog, 'inside the modal dialog, above the page');
  assert.ok(Number.isNaN(site.subtitleTime(video)));
  deliver({ type: 'quill-subtitles-appletv-timeline', page: '1745459201', duration: 3411.151, periods: [{ start: 43.12641, end: 3454.11699, offset: 0 }], ads: [] });
  assert.ok(Math.abs(site.subtitleTime(video) - (50 - 43.12641)) < 1e-9); assert.equal(site.adBreak(), false);
  for (const time of [3, 20, 41, 3460]) { video.currentTime = time; assert.ok(Number.isNaN(site.subtitleTime(video)), String(time)); assert.equal(site.adBreak(), true, String(time)); }
  assert.equal(site.titleSeconds(video), 3411.151);
  site.seek(video, 1032.45, 0); assert.ok(Math.abs(video.currentTime - (43.12641 + 1032.45)) < 1e-9);
  // Another title: the old timeline is not used.
  f.dataset.quillSubtitlesTitle = '1111111111'; video.currentTime = 50;
  assert.ok(Number.isNaN(site.subtitleTime(video)));
  delete f.dataset.quillSubtitlesTitle; assert.equal(site.isWatchPage(), false); assert.equal(site.contentVideo(), undefined);
});

test('Apple TV capture: the empty dialog the page keeps open is not playback, and previews prefetched during playback never replace the title', async () => {
  const f = await captureFixture();
  // Every page holds an open 0×0 playback dialog (is-initial-load); the hero prefetches a preview.
  f.setOpen(true, 0); f.check();
  await f.window.fetch(previewURL('1553576794')); await f.settle(); f.check();
  assert.equal(f.dataset.quillSubtitlesTitle, undefined, 'a preview on the home page is not a title');
  // Play: the dialog gets a size and the player loads the title's signed playlist.
  f.tick(20); f.setOpen(true); f.check();
  await f.window.fetch(masterURL('1745459201')); await f.settle(); f.check();
  assert.equal(f.dataset.quillSubtitlesTitle, '1745459201');
  // 28 s later the page prefetches another title's preview: the title stays.
  f.tick(28); await f.window.fetch(previewURL('1493014321')); await f.settle(); f.check(); await f.settle();
  assert.equal(f.dataset.quillSubtitlesTitle, '1745459201');
  assert.equal(f.captured().filter(m => m.page === '1493014321').length, 0);
  // The next episode plays on: its signed playlist is the title.
  f.tick(60); await f.window.fetch(masterURL('1745459202')); await f.settle(); f.check();
  assert.equal(f.dataset.quillSubtitlesTitle, '1745459202');
});

test('Apple TV capture: a preview loaded just before Play is not taken while the player\'s own playlist is on its way', async () => {
  const f = await captureFixture();
  f.setOpen(true, 0); await f.window.fetch(previewURL('1553576794')); await f.settle();
  f.tick(2); f.setOpen(true); f.check(); await f.settle();
  assert.equal(f.dataset.quillSubtitlesTitle, undefined, 'waits for the signed playlist');
  f.tick(0.5); await f.window.fetch(masterURL('1745459201')); await f.settle(); f.check();
  assert.equal(f.dataset.quillSubtitlesTitle, '1745459201');
  // Without any signed playlist (Apple changes its parameters), the unsigned one after 3 s.
  const g = await captureFixture();
  g.setOpen(true); g.check(); await g.window.fetch(previewURL('1745459201')); await g.settle(); g.check();
  assert.equal(g.dataset.quillSubtitlesTitle, undefined);
  g.tick(3); g.check(); await g.settle();
  assert.equal(g.dataset.quillSubtitlesTitle, '1745459201');
});
