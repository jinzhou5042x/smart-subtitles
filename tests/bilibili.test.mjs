import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import '../extension/sites.js';
import '../extension/core.js';
import '../extension/ttml.js';
import '../extension/tracks.js';
import { validateWindow, instructionsFor, parseModelSegments } from '../extension/translation.js';

// Shapes measured on Bilibili on 2026-12-16 (capture/bilibili.js): the player's data (x/player/wbi/v2) lists the
// part's subtitles; the files are JSON ({ body: [{ from, to, content }] }). Ids, keys and paths are made up.
const read = file => readFile(new URL('../extension/' + file, import.meta.url), 'utf8');
const BV = 'BV1ab2Cd3Ef4', page = `https://www.bilibili.com/video/${BV}/`;
const playerURL = 'https://api.bilibili.com/x/player/wbi/v2?aid=1&cid=2&w_rid=x&wts=1';
const fileURL = name => `https://aisubtitle.hdslb.com/bfs/ai_subtitle/prod/${name}?auth_key=k`;
const entry = (lan, doc, name) => ({ lan, lan_doc: doc, ai_type: /^ai-/.test(lan) && lan !== 'ai-zh' ? 1 : 0, subtitle_url: '//' + fileURL(name).slice(8) });
const playerData = (part, subtitles, login = false) => ({ code: 0, data: { bvid: BV, page_no: part, need_login_subtitle: login, subtitle: { subtitles } } });
const body = lines => JSON.stringify({ font_size: 0.4, lang: 'zh', body: lines.map(([from, to, content]) => ({ from, to, sid: 1, location: 2, content, music: 0 })) });
const files = {
  auto1: body([[7.5, 9.04, '♪ 音乐 ♪'], [36.08, 38.18, '金陵地区有天子气'], [38.18, 39.82, '也就是今天的南京']]),
  own1: body([[36.08, 38.18, '金陵地区有天子气。']]),
  english1: body([[36.08, 38.18, 'There was an imperial aura over Jinling']]),
};

async function captureFixture(at = page, active = true) {
  const origin = new URL(at).origin, listeners = new Map(), messages = [], replies = new Map(), requests = [], timers = [];
  const window = {
    addEventListener(name, fn) { const list = listeners.get(name) || []; list.push(fn); listeners.set(name, list); },
    postMessage(data) { messages.push(data); for (const fn of listeners.get('message') || []) fn({ source: window, origin, data }); },
    async fetch(value) {
      const url = String(value); requests.push(url);
      const name = /\/prod\/(\w+)\?/.exec(url)?.[1], text = name ? files[name] ?? '' : replies.get(url) ?? '';
      const result = new Response(text, { status: text ? 200 : 404, headers: { 'content-type': 'application/json' } });
      Object.defineProperty(result, 'url', { value: url }); return result;
    },
  };
  class XHR { open() {} addEventListener() {} }
  const location = new URL(at);
  const context = vm.createContext({ window, fetch: window.fetch, location, document: { querySelectorAll: () => [], documentElement: { dataset: {} } }, history: { pushState() {}, replaceState() {} },
    XMLHttpRequest: XHR, URL, Response, Intl, TextDecoder, AbortController, crypto: globalThis.crypto, DOMParser: class {},
    performance: { now: () => 0, getEntriesByType: () => [], setResourceTimingBufferSize() {} }, setTimeout, clearTimeout, setInterval: fn => timers.push(fn), clearInterval() {} });
  context.globalThis = context;
  for (const file of ['sites.js', 'capture/bilibili.js', 'capture.js']) vm.runInContext(await read(file), context);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  if (active) context.window.postMessage({ type: 'quill-subtitles-active', enabled: true });
  return {
    messages, requests, location,
    async player(data) { replies.set(playerURL, JSON.stringify(data)); await context.window.fetch(playerURL); for (let i = 0; i < 6; i++) await settle(); },
    captured: () => messages.filter(m => m.type === 'quill-subtitles-captured'),
    states: () => messages.filter(m => m.type === 'quill-subtitles-track-state').map(m => m.state),
  };
}

test('Bilibili: video pages and their parts are titles; nothing else on Bilibili is', () => {
  const S = globalThis.SubtitleSites;
  assert.equal(S.identify(page), 'bilibili'); assert.equal(S.source(page), 'zh'); assert.equal(S.source('https://www.youtube.com/watch?v=abcdefghijk'), 'en');
  assert.equal(S.pageKey(page), `${BV}-1`); assert.equal(S.pageKey(`${page}?p=3&vd_source=x`), `${BV}-3`);
  assert.equal(S.watching('https://www.bilibili.com/'), false); assert.equal(S.watching(page), true);
  for (const other of ['https://space.bilibili.com/1', 'https://live.bilibili.com/1', 'http://www.bilibili.com/video/BV1ab2Cd3Ef4/', 'https://www.bilibili.com.evil.example/video/BV1ab2Cd3Ef4/']) assert.equal(S.identify(other), null, other);
});

test('Bilibili: the part on screen gets its Chinese subtitles as WebVTT, an uploader\'s own before the automatic ones', async () => {
  const f = await captureFixture();
  await f.player(playerData(1, [entry('ai-zh', '中文', 'auto1'), entry('ai-en', 'English', 'english1')]));
  const [first] = f.captured();
  assert.equal(first.page, `${BV}-1`); assert.equal(first.language, 'zh'); assert.equal(first.declared, true); assert.equal(first.automatic, true);
  assert.match(first.text, /^WEBVTT\n\n00:00:07\.500 --> 00:00:09\.040\n♪ 音乐 ♪\n\n00:00:36\.080 --> 00:00:38\.180\n金陵地区有天子气/);
  assert.ok(!f.requests.some(url => url.includes('english1')), 'its machine translations are not read');
  // The track: Chinese, the music label left out.
  const track = globalThis.SubtitleTracks.parse(first.text, first);
  assert.equal(track.detected, 'zh'); assert.deepEqual(track.cues.map(c => c.text), ['金陵地区有天子气', '也就是今天的南京']);

  const g = await captureFixture();
  await g.player(playerData(1, [entry('ai-zh', '中文', 'auto1'), entry('zh-CN', '中文（中国）', 'own1')]));
  assert.equal(g.captured().length, 1); assert.equal(g.captured()[0].automatic, false); assert.match(g.captured()[0].text, /天子气。/);
});

test('Bilibili: another part\'s data is kept for it, not used for the part on screen', async () => {
  const f = await captureFixture(`${page}?p=2`);
  await f.player(playerData(1, [entry('ai-zh', '中文', 'auto1')]));
  assert.equal(f.captured().length, 0);
  await f.player(playerData(2, [entry('ai-zh', '中文', 'auto1')]));
  assert.equal(f.captured().length, 1); assert.equal(f.captured()[0].page, `${BV}-2`);
});

test('Bilibili: with the extension off there (Settings → Sites), nothing is read', async () => {
  const f = await captureFixture(page, false);
  await f.player(playerData(1, [entry('ai-zh', '中文', 'auto1')]));
  assert.equal(f.captured().length, 0); assert.ok(!f.requests.some(url => url.includes('auto1')));
});

test('Bilibili: signed out, or no Chinese subtitles, says so', async () => {
  const f = await captureFixture();
  await f.player(playerData(1, [], true));
  assert.deepEqual(f.states(), ['login']);
  const g = await captureFixture();
  await g.player(playerData(1, [entry('ai-en', 'English', 'english1')]));
  assert.deepEqual(g.states(), ['noSubtitles']); assert.equal(g.captured().length, 0);
});

test('the source language is detected: each site’s own language first, English or Chinese anywhere', () => {
  const T = globalThis.SubtitleTracks, vtt = lines => `WEBVTT\n\n${lines.map((text, i) => `00:00:${String(i * 2).padStart(2, '0')}.000 --> 00:00:${String(i * 2 + 1).padStart(2, '0')}.000\n${text}`).join('\n\n')}\n`;
  const chinese = T.parse(vtt(['金陵地区有天子气', '也就是今天的南京', '于是决断金陵山冈地脉']), { declared: true });
  const english = T.parse(vtt(['So you leave your couch for Ben and not for me?', 'What are you guys up to today?', 'I do not know.']), { declared: true });
  const seconds = () => 6;
  assert.equal(T.choose([chinese, english], seconds, 'zh'), chinese);
  assert.equal(T.choose([chinese, english], seconds, 'en'), english, "the site's own language first");
  // The source is detected: a site's only track in the other known language is read too; any other language is not.
  assert.equal(T.choose([chinese], seconds, 'en'), chinese);
  assert.equal(T.choose([english], seconds, 'zh'), english);
  const spanish = T.parse(vtt(['¿Así que dejas tu sofá por Ben y no por mí?', '¿Qué van a hacer hoy? Eso es muy raro.', 'No sé.']), { declared: true });
  assert.equal(T.choose([spanish], seconds, 'en'), null);
});

test('a request from Chinese subtitles says so, gets Chinese instructions, and a copied Chinese line is caught', () => {
  const cues = [{ id: 'a', text: '金陵地区有天子气', start: 0, end: 1 }, { id: 'b', text: '也就是今天的南京', start: 1, end: 2 }];
  assert.equal(validateWindow({ session: 's', epoch: 'e', cues, source: 'zh' }).source, 'zh');
  assert.equal(validateWindow({ session: 's', epoch: 'e', cues, source: 'en' }).source, undefined, 'English is the default, left out');
  assert.equal(validateWindow({ session: 's', epoch: 'e', cues, source: 'xx' }).source, undefined);
  assert.match(instructionsFor('zh'), /Chinese/); assert.match(instructionsFor('zh', 'es'), /misheard/); assert.match(instructionsFor('zh', 'es'), /into Spanish.*pinyin/s);
  assert.doesNotMatch(instructionsFor('zh', 'ja'), /pinyin/, 'Japanese writes Chinese names in characters'); assert.doesNotMatch(instructionsFor('en', 'es'), /Chinese|misheard|katakana|undefined/);
  const reply = texts => JSON.stringify({ segments: cues.map((c, i) => ({ id: c.id, text: texts[i] })) });
  assert.throws(() => parseModelSegments(reply(['金陵地区有天子气', 'that is, today\'s Nanjing']), cues, 'en', 'zh'), /left some lines in Chinese/);
  assert.equal(parseModelSegments(reply(['An imperial aura over Jinling', 'that is, today\'s Nanjing']), cues, 'en', 'zh').length, 2);
  // Into Chinese (Traditional) the same characters can be right.
  assert.equal(parseModelSegments(reply(['金陵地区有天子气', '也就是今天的南京']), cues, 'zh-TW', 'zh').length, 2);
});
