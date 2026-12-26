import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import '../extension/sites.js';

// Shapes measured on iQIYI international on 2026-12-25 (capture/iqiyi.js): the player's "dash" answer lists every
// subtitle language (program.stl, paths relative to dstl); the files are WebVTT. Ids and paths are made up.
const read = file => readFile(new URL('../extension/' + file, import.meta.url), 'utf8');
const first = 'https://www.iq.com/play/sword-and-beloved-episode-1-ykch3405nk?lang=en_us', second = 'https://www.iq.com/play/mysterious-lotus-casebook-episode-1-2f3498mliw0?lang=en_us';
const dashURL = 'https://intl-api.iq.com/3f4/cache-video.iq.com/dash?tvid=1&vf=x';
const vtt = text => `WEBVTT\n\n00:02:25.240  --> 00:02:25.840 position:50% line:94% align:center\n${text}\n`;
const files = { zh1: vtt('少主'), en1: vtt('Young Master.'), zh2: vtt('莲花楼'), en2: vtt('Lotus Tower.'), ja1: vtt('若様') };
const stl = n => [{ lid: 5, _name: 'Japanese', webvtt: `/2026/ja${n}.vtt?qd=1` }, { lid: 1, _name: 'Simplified Chinese', webvtt: `/2026/zh${n}.vtt?qd=1` }, { lid: 3, _name: 'English', _selected: true, webvtt: `/2026/en${n}.vtt?qd=1` }];
const dash = (tvid, n) => ({ tvid, dstl: 'http://meta.video.iqiyi.com', program: { video: [], audio: [], stl: stl(n) } });

async function captureFixture(at = first, server = dash(1, 1)) {
  const origin = new URL(at).origin, listeners = new Map(), messages = [], replies = new Map(), requests = [], timers = [];
  let clock = 0;
  const window = {
    addEventListener(name, fn) { const list = listeners.get(name) || []; list.push(fn); listeners.set(name, list); },
    postMessage(data) { messages.push(data); for (const fn of listeners.get('message') || []) fn({ source: window, origin, data }); },
    async fetch(value) {
      const url = String(value); requests.push(url);
      const name = /\/2026\/(\w+)\.vtt/.exec(url)?.[1], text = name ? files[name] ?? '' : replies.get(url) ?? '';
      const result = new Response(text, { status: text ? 200 : 404 });
      Object.defineProperty(result, 'url', { value: url }); return result;
    },
  };
  class XHR { open() {} addEventListener() {} }
  const location = new URL(at);
  const context = vm.createContext({ window, fetch: window.fetch, location, document: { querySelectorAll: () => [], documentElement: { dataset: {} } }, history: { pushState() {}, replaceState() {} },
    XMLHttpRequest: XHR, URL, Response, Intl, TextDecoder, AbortController, crypto: globalThis.crypto, DOMParser: class {},
    performance: { now: () => clock, getEntriesByType: () => [], setResourceTimingBufferSize() {} }, setTimeout, clearTimeout, setInterval: fn => timers.push(fn), clearInterval() {},
    __playerdata__: server ? { __dash: { data: server } } : {} });
  context.globalThis = context;
  for (const file of ['sites.js', 'capture/iqiyi.js', 'capture.js']) vm.runInContext(await read(file), context);
  const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)); };
  context.window.postMessage({ type: 'quill-subtitles-active', enabled: true });
  return {
    requests,
    async scan() { for (const fn of timers) fn(); await settle(); },
    async answer(data) { replies.set(dashURL, JSON.stringify({ code: 'A00000', data })); await context.window.fetch(dashURL); await settle(); },
    go(url) { location.href = url; },
    setServer(data) { context.__playerdata__ = { __dash: { data } }; },
    wait(ms) { clock += ms; },
    captured: () => messages.filter(m => m.type === 'quill-subtitles-captured'),
  };
}

test('iQIYI: /play/ pages are titles keyed by their id; nothing else on iq.com is', () => {
  const S = globalThis.SubtitleSites;
  assert.equal(S.identify(first), 'iqiyi'); assert.equal(S.source(first), 'zh');
  assert.equal(S.pageKey(first), 'ykch3405nk'); assert.equal(S.pageKey('https://www.iq.com/play/19rrhkj3sx'), '19rrhkj3sx');
  assert.equal(S.watching('https://www.iq.com/'), false); assert.equal(S.watching('https://www.iq.com/album/sword-and-beloved-episode-1-ykch3405nk'), false); assert.equal(S.watching(first), true);
  for (const other of ['http://www.iq.com/play/x-ykch3405nk', 'https://www.iq.com.evil.example/play/x-ykch3405nk', 'https://pcw-api.iq.com/play/x-ykch3405nk']) assert.equal(S.identify(other), null, other);
});

test('iQIYI: the first title comes with the page; its Chinese file is read over https, no other language', async () => {
  const f = await captureFixture();
  await f.scan();
  const got = f.captured();
  assert.deepEqual(got.map(c => [c.page, c.language, c.name]), [['ykch3405nk', 'zh', 'Simplified Chinese']]);
  assert.ok(!f.requests.some(u => /en1|ja1/.test(u)));
  assert.ok(f.requests.filter(u => /\.vtt/.test(u)).every(u => u.startsWith('https://meta.video.iqiyi.com/2026/')));
  assert.ok(!f.requests.some(u => /ja1/.test(u)));
});

test('iQIYI: an answer that comes just before the address changes belongs to the next title', async () => {
  const f = await captureFixture();
  await f.scan();
  await f.answer(dash(2, 2)); // the player asks for the next title while the address is still the first one's
  f.wait(300); f.go(second); await f.scan();
  const next = f.captured().filter(c => c.page === '2f3498mliw0');
  assert.deepEqual(next.map(c => c.text.includes('莲花楼')), [true]);
});

test('iQIYI: a new title never gets the previous title\'s files while its own answer is late', async () => {
  const f = await captureFixture();
  await f.scan();
  f.wait(60000); f.go(second); await f.scan();
  assert.equal(f.captured().filter(c => c.page === '2f3498mliw0').length, 0, 'nothing until its own answer');
  f.wait(800); await f.answer(dash(2, 2)); await f.scan();
  assert.equal(f.captured().filter(c => c.page === '2f3498mliw0').length, 1);
});

test('iQIYI: an answer much older than the page is not taken for it', async () => {
  const f = await captureFixture('https://www.iq.com/', null);
  await f.answer(dash(2, 2)); f.wait(20000); f.go(second); await f.scan();
  assert.equal(f.captured().length, 0, 'answered on the home page 20 s before');
});

test('iQIYI: the page\'s own copy is read once it is there, even after the first scans', async () => {
  const f = await captureFixture(first, null);
  await f.scan(); assert.equal(f.captured().length, 0);
  f.setServer(dash(1, 1)); f.wait(1000); await f.scan();
  assert.equal(f.captured().length, 1);
});

test('iQIYI: a title without Chinese subtitles gets its English ones', async () => {
  const data = dash(1, 1); data.program.stl = data.program.stl.filter(s => s.lid !== 1);
  const f = await captureFixture(first, data); await f.scan();
  assert.deepEqual(f.captured().map(c => c.language), ['en']);
});
