// Fuzzing what the extension reads from outside: subtitle files (WebVTT, TTML, YouTube JSON3/XML, Bilibili JSON),
// stream manifests (DASH, HLS), WebVTT in MP4, model replies and their usage counts. Seeded, so a failure repeats
// exactly (the seed is in the message). Invariants: no crash other than a plain Error, no hang (time budgets on
// inputs built to be slow), cues in order with finite times, no line lost on the way (a parser's WebVTT read
// back gives every line). FUZZ_ITERATIONS=20000 npm test runs more cases (default 400 per target).
// A test marked `todo` shows a bug found here; it stays in the suite until the fix lands.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import '../extension/sites.js';
import '../extension/core.js';
import '../extension/ttml.js';
import '../extension/capture/youtube.js';
import { parseModelSegments, validateSegments, validateWindow } from '../extension/translation.js';
import { tokensOf, costOf, money } from '../extension/translators.js';
import { captureInternals } from './fixtures/capture-internals.mjs';
import { DOMParser } from './fixtures/xml.mjs';

const C = globalThis.SubtitleCore, T = globalThis.SubtitleTTML, Y = globalThis.SubtitleYoutubeCaptions;
const N = Number(process.env.FUZZ_ITERATIONS) || 400;
function random(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const tools = rand => {
  const int = n => Math.floor(rand() * n), pick = list => list[int(list.length)];
  const PIECES = ['[music]', '(laughs)', '*sighs*', '♪', '♪♪', '【音乐】', '（笑）', '♪ 音乐 ♪', '- ', 'MAN:', '>>', '&amp;', '&lt;', '&#x1F600;', '&#99999999;', '<i>', '</i>', '<c.yellow>', '<v Bob>', '<00:01.000>',
    '-->', '\n', '\r\n', '\r', '\n\n', ' ', '\t', '‎', '﻿', '😀', 'é', '中文', 'Hello', 'world', 'I', "don't", 'know.', '?', '!', ',', '…', '"', '[ __ ]', '(', ')', '[', ']', '*'];
  const words = (n = 1 + int(8)) => Array.from({ length: n }, () => pick(PIECES)).join(rand() < 0.7 ? ' ' : '');
  return { int, pick, words, chance: p => rand() < p };
};
const stamp = t => { const ms = Math.max(0, Math.round(t * 1000)), pad = (n, w = 2) => String(n).padStart(w, '0'); return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(ms % 1000, 3)}`; };
// Time limits here tell a hang (minutes) from work; they are wide because CI machines stall for hundreds of ms.
const timed = fn => { const t = performance.now(); const value = fn(); return { value, ms: performance.now() - t }; };
// What a parser hands on must be usable as it is: plain cues, in order, finite and positive.
function checkCues(cues, label) {
  assert.ok(Array.isArray(cues) && cues.length, `${label}: no cues`);
  const ids = new Set();
  cues.forEach((c, i) => {
    assert.ok(Number.isFinite(c.start) && Number.isFinite(c.end) && c.start >= 0 && c.end > c.start, `${label}: cue ${i} times ${c.start}–${c.end}`);
    assert.ok(typeof c.text === 'string' && c.text.trim() && !c.text.includes('\u0000'), `${label}: cue ${i} text ${JSON.stringify(c.text)}`);
    assert.ok(i === 0 || cues[i - 1].start <= c.start, `${label}: cue ${i} out of order`);
    assert.ok(!ids.has(c.id), `${label}: id ${c.id} twice`); ids.add(c.id);
  });
}
// A parser may refuse an input, but only with its own Error (not a TypeError from inside it).
function refusedPlainly(error, label) {
  assert.ok(error instanceof Error && !(error instanceof TypeError) && !(error instanceof RangeError && !/call stack/.test(error.message)), `${label}: ${error?.stack || error}`);
}

// --- WebVTT / SRT (core.js) ---------------------------------------------------------------------------
const demo = await readFile(new URL('./fixtures/demo.vtt', import.meta.url), 'utf8');
function mutateText(rand, text) {
  const { int, pick, words, chance } = tools(rand);
  let out = text;
  for (let k = 1 + int(6); k--;) {
    const at = int(out.length + 1), kind = int(9);
    if (kind === 0) out = out.slice(0, at);                                                     // truncated
    else if (kind === 1) out = out.slice(0, at) + String.fromCharCode(int(0x3000)) + out.slice(at); // a random character
    else if (kind === 2) out = out.slice(0, at) + words() + out.slice(at);
    else if (kind === 3) out = out.replace(/\n/g, pick(['\r\n', '\r', '\n\n']));
    else if (kind === 4) out = '﻿' + out;
    else if (kind === 5) out = out.replace(/(\d\d):(\d\d)\.(\d{3})/, chance(0.5) ? '99:59.999' : '00:00.000');
    else if (kind === 6) out = out.slice(0, at) + `\n\n${stamp(rand() * 1e5)} --> ${stamp(rand() * 1e5)}\n${words()}\n` + out.slice(at);
    else if (kind === 7) out = out.slice(0, at) + out.slice(at + int(40));
    else out = out.replace(/-->/, pick(['->', '-- >', '-->-->', ' --> ']));
  }
  return out;
}
test('WebVTT: mutated files parse into ordered, finite cues or are refused plainly', () => {
  for (let seed = 1; seed <= N * 5; seed++) {
    const rand = random(seed), text = mutateText(rand, demo);
    let cues; try { cues = C.parseSubtitles(text); } catch (error) { refusedPlainly(error, `vtt seed ${seed}`); continue; }
    checkCues(cues, `vtt seed ${seed}`);
    for (const c of cues) assert.ok(c.end - c.start <= 120, `vtt seed ${seed}: a cue of ${c.end - c.start} s`);
  }
});
test('WebVTT: every distinct line of a generated file comes back, whatever the line breaks', () => {
  for (let seed = 1; seed <= N; seed++) {
    const rand = random(seed), { int, pick } = tools(rand), count = 1 + int(60), lines = [];
    let t = rand() * 100;
    for (let i = 0; i < count; i++) { const d = 0.1 + rand() * 8; lines.push([t, t + d, `Line number ${i} ${pick(['ok', 'yes', 'no'])}`]); t += rand() < 0.2 ? 0 : d * rand() * 2; }
    const nl = pick(['\n', '\r\n', '\r']);
    const text = (rand() < 0.5 ? '﻿' : '') + `WEBVTT${nl}${nl}` + lines.map(([a, b, words], i) => `${rand() < 0.5 ? `${i + 1}${nl}` : ''}${stamp(a)} --> ${stamp(b)}${rand() < 0.3 ? ' line:85%' : ''}${nl}${words}`).join(nl + nl) + nl;
    const cues = C.parseSubtitles(text);
    checkCues(cues, `generated seed ${seed}`);
    assert.equal(cues.length, count, `generated seed ${seed}: ${cues.length} of ${count} lines`);
  }
});
test('WebVTT: a 5 MB file parses in linear time', () => {
  const block = i => `${stamp(i)} --> ${stamp(i + 0.9)}\nThe quick brown fox jumps over the lazy dog, line ${i}.`;
  const small = 'WEBVTT\n\n' + Array.from({ length: 5000 }, (_, i) => block(i)).join('\n\n'), big = 'WEBVTT\n\n' + Array.from({ length: 50000 }, (_, i) => block(i)).join('\n\n');
  const a = timed(() => C.parseSubtitles(small)), b = timed(() => C.parseSubtitles(big));
  assert.equal(b.value.length, 50000);
  assert.ok(b.ms < Math.max(2000, a.ms * 40), `5000 cues ${a.ms.toFixed(0)} ms, 50000 cues ${b.ms.toFixed(0)} ms`);
});
// FNV-1a over 32 bits: two different lines can share an id. These two (found by search) do, at the same times.
test('WebVTT: two different lines at the same time are both kept', {}, () => {
  const a = C.cue(1, 2, 'line 8689'), b = C.cue(1, 2, 'line 634514');
  assert.equal(a.id, b.id, 'the colliding pair');
  const cues = C.parseSubtitles('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nline 8689\n\n00:00:01.000 --> 00:00:02.000\nline 634514\n');
  assert.equal(cues.length, 2);
  assert.notEqual(cues[0].id, cues[1].id);
});

// --- Sound labels (withoutSounds, through cue()) -------------------------------------------------------
test('sound labels: random lines never leave markers, empty speakers or crashes', () => {
  for (let seed = 1; seed <= N * 10; seed++) {
    // The parsers turn CR into line breaks before cue() sees the text.
    const rand = random(seed), { words } = tools(rand), text = Array.from({ length: 1 + Math.floor(rand() * 3) }, () => words()).join('\n').replace(/\r\n?/g, '\n');
    const cue = C.cue(0, 1, text);
    assert.ok(!cue.text.includes('\u0000') || text.includes('\u0000'), `sounds seed ${seed}: a marker left in ${JSON.stringify(cue.text)}`);
    // (A label inside a label, "[a [b] c]", is not read as one.)
    if (!/\[[^\]\n]*\[/.test(text)) assert.ok(!/\[(?!\s*_+\s*\])[^[\]\n]{1,80}\]/.test(cue.text), `sounds seed ${seed}: a [label] left in ${JSON.stringify(cue.text)} (from ${JSON.stringify(text)})`);
  }
});
test('sound labels: a long line of labels is cleaned in linear time', {}, () => {
  // The fastest of several runs: one pause of a busy computer is not the code's time. 16 times the labels: 256 times the time if quadratic.
  const run = n => Math.min(...Array.from({ length: 7 }, () => timed(() => C.cue(0, 1, '[x] '.repeat(n) + 'end')).ms));
  run(1000);
  const small = run(4000), big = run(64000);
  assert.ok(big < small * 80, `4000 labels ${small.toFixed(2)} ms, 64000 labels ${big.toFixed(2)} ms`);
});

// --- TTML ----------------------------------------------------------------------------------------------
const text = nodeValue => ({ nodeType: 3, nodeValue });
const element = (localName, attrs = {}, childNodes = []) => ({ nodeType: 1, localName, attributes: Object.entries(attrs).map(([name, value]) => ({ name, localName: name.split(':').at(-1), value })), childNodes });
function ttmlTime(rand) {
  const { int, pick } = tools(rand), s = rand() * 4000;
  return pick([
    () => `${s.toFixed(3)}s`, () => `${Math.round(s * 1000)}ms`, () => `${Math.round(s * 10_000_000)}t`, () => `${Math.round(s * 25)}f`,
    () => stamp(s), () => `${stamp(s).slice(0, 8)}:${String(int(30)).padStart(2, '0')}`, () => `${(s / 60).toFixed(4)}m`,
    () => pick(['', 'junk', '-1s', '1.2.3s', 'NaN', '00:00:01;00', '999999999999h', ' 2s ']),
  ])();
}
function ttmlNode(rand, depth) {
  const { int, pick, words, chance } = tools(rand), attrs = {};
  if (chance(0.6)) attrs[pick(['begin', 'tt:begin'])] = ttmlTime(rand);
  if (chance(0.5)) attrs.end = ttmlTime(rand); else if (chance(0.3)) attrs.dur = ttmlTime(rand);
  if (depth > 4 || chance(0.3)) return chance(0.2) ? element('br') : text(words());
  return element(pick(['span', 'span', 'br', 'div', 'p']), attrs, Array.from({ length: int(4) }, () => ttmlNode(rand, depth + 1)));
}
test('TTML: random documents give ordered, finite cues or a plain refusal', () => {
  for (let seed = 1; seed <= N * 3; seed++) {
    const rand = random(seed), { int, pick, chance } = tools(rand), rootAttrs = {};
    if (chance(0.3)) rootAttrs['ttp:frameRate'] = pick(['24', '25', '30', '0', 'x', '-1']);
    if (chance(0.2)) rootAttrs['ttp:frameRateMultiplier'] = pick(['1000 1001', '1 0', 'a b', '']);
    if (chance(0.3)) rootAttrs['ttp:tickRate'] = pick(['10000000', '1', '0', '']);
    if (chance(0.05)) rootAttrs.dropMode = 'dropNTSC';
    const ps = Array.from({ length: 1 + int(20) }, () => element('p', { begin: ttmlTime(rand), ...(chance(0.8) ? { end: ttmlTime(rand) } : {}) }, Array.from({ length: 1 + int(4) }, () => ttmlNode(rand, 1))));
    const root = element('tt', rootAttrs, [element('head'), element('body', chance(0.2) ? { begin: ttmlTime(rand) } : {}, [element('div', {}, ps)])]);
    let cues; try { cues = T.parseTTML({ documentElement: root }); } catch (error) { refusedPlainly(error, `ttml seed ${seed}`); continue; }
    checkCues(cues, `ttml seed ${seed}`);
  }
});
test('TTML: a paragraph of many timed spans is not quadratic beyond reason', () => {
  const spans = n => element('tt', {}, [element('body', {}, [element('p', {}, Array.from({ length: n }, (_, i) => element('span', { begin: `${i}s`, end: `${i + 1}s` }, [text(`w${i}`)])))])]);
  const big = timed(() => T.parseTTML({ documentElement: spans(4000) }));
  assert.equal(big.value.length, 4000);
  assert.ok(big.ms < 3000, `4000 spans ${big.ms.toFixed(0)} ms`);
});

// --- YouTube captions ----------------------------------------------------------------------------------
function json3(rand, automatic) {
  const { int, pick, words, chance } = tools(rand), events = []; let t = int(5000);
  for (let i = 0, n = 1 + int(80); i < n; i++) {
    const segs = Array.from({ length: 1 + int(5) }, (_, k) => ({ utf8: chance(0.1) ? '\n' : `${chance(0.5) ? ' ' : ''}${pick(['so', 'we', 'went', 'there.', 'Really?', 'okay', '>>', '[Music]', 'and', 'then,'])}`, ...(automatic && k ? { tOffsetMs: k * 300 + int(200) } : {}) }));
    events.push({ tStartMs: chance(0.02) ? pick([NaN, -1, 'x', null]) : t, dDurationMs: chance(0.02) ? pick([0, -10, 1e9]) : 500 + int(4000), wWinId: 1, segs: chance(0.03) ? 'nope' : segs });
    // YouTube's appended events carry the line break of a two-row caption.
    if (chance(0.2)) events.push({ tStartMs: t + 400, dDurationMs: 100, wWinId: 1, aAppend: 1, segs: [{ utf8: '\n' }] });
    t += chance(0.1) ? 0 : int(5000);
  }
  return JSON.stringify({ wireMagic: 'pb3', events });
}
test('YouTube JSON3: random captions give WebVTT that reads back in order', () => {
  for (let seed = 1; seed <= N * 2; seed++) {
    const rand = random(seed), automatic = rand() < 0.5;
    let vtt; try { vtt = Y.parse(json3(rand, automatic), automatic); } catch (error) { refusedPlainly(error, `json3 seed ${seed}`); continue; }
    assert.match(vtt, /^WEBVTT\n\n/);
    let cues; try { cues = C.parseSubtitles(vtt); } catch (error) { if (/No valid/.test(error.message)) continue; throw error; } // all sound labels
    checkCues(cues, `json3 seed ${seed}`);
    // Automatic captions are cut into sentences that never overlap.
    if (automatic) cues.forEach((c, i) => assert.ok(i === 0 || cues[i - 1].end <= c.start + 1e-6, `json3 seed ${seed}: sentence ${i} overlaps the one before: ${JSON.stringify(cues.slice(Math.max(0, i - 1), i + 1))}`));
  }
});
test('YouTube JSON3: a caption with an empty line in it keeps all its text', {}, () => {
  const vtt = Y.parse(JSON.stringify({ events: [{ tStartMs: 1000, dDurationMs: 2000, segs: [{ utf8: 'First part\n\nsecond part' }] }] }), false);
  assert.equal(C.parseSubtitles(vtt)[0].text, 'First part\nsecond part');
});
// --- Bilibili ------------------------------------------------------------------------------------------
const read = file => readFile(new URL('../extension/' + file, import.meta.url), 'utf8');
async function bilibili() {
  const BV = 'BV1ab2Cd3Ef4', page = `${BV}-1`, location = new URL(`https://www.bilibili.com/video/${BV}/`);
  const context = vm.createContext({ location, URL, performance: { now: () => 0 }, fetch: async () => new Response('') });
  vm.runInContext(await read('capture/bilibili.js'), context);
  const adapter = context.SubtitleCaptureAdapters.bilibili, url = 'https://aisubtitle.hdslb.com/bfs/ai_subtitle/prod/x?auth_key=k';
  const api = { active: () => false, here: () => page };
  const data = { code: 0, data: { bvid: BV, page_no: 1, subtitle: { subtitles: [{ lan: 'ai-zh', lan_doc: '中文', subtitle_url: url }] } } };
  adapter.response('https://api.bilibili.com/x/player/wbi/v2?aid=1&cid=2', page, api, async () => JSON.stringify(data));
  await new Promise(resolve => setTimeout(resolve, 5));
  return body => adapter.normalize(url, typeof body === 'string' ? body : JSON.stringify({ body }), page);
}
test('Bilibili: random subtitle JSON gives WebVTT that reads back with every usable line', async () => {
  const normalize = await bilibili();
  for (let seed = 1; seed <= N * 2; seed++) {
    const rand = random(seed), { int, pick, chance } = tools(rand);
    const lines = Array.from({ length: int(40) }, () => {
      const from = chance(0.05) ? pick([NaN, -3, '1.5', null, Infinity, 1e12]) : rand() * 3000;
      return { from, to: typeof from === 'number' && chance(0.95) ? from + (chance(0.05) ? -1 : 0.2 + rand() * 4) : 'x', content: chance(0.05) ? pick(['', '  ', 42, null]) : pick(['金陵地区有天子气', '也就是今天的南京', '♪ 音乐 ♪', '第一行\n第二行', '好\r\n的', 'a --> b', 'NOTE 这不是注释']), sid: 1 };
    });
    const result = normalize(chance(0.05) ? pick(['{', 'null', '[]', '{"body":5}']) : lines);
    if (!result) continue;
    const usable = lines.filter(c => Number.isFinite(c.from) && Number.isFinite(c.to) && c.to > c.from && typeof c.content === 'string' && c.content.trim());
    let cues; try { cues = C.parseSubtitles(result.text); } catch (error) { if (/No valid/.test(error.message)) continue; throw error; }
    checkCues(cues, `bilibili seed ${seed}`);
    assert.ok(cues.length <= usable.length, `bilibili seed ${seed}: more cues than lines`);
  }
});
test('Bilibili: a line with an empty line inside keeps all its text', {}, async () => {
  const normalize = await bilibili();
  const { text: vtt } = normalize([{ from: 1, to: 3, content: '第一行\n\n第二行' }]);
  assert.equal(C.parseSubtitles(vtt)[0].text, '第一行\n第二行');
});

// --- Model replies -------------------------------------------------------------------------------------
function cuesFor(rand) {
  const { int, words, pick } = tools(rand);
  return Array.from({ length: 1 + int(12) }, (_, i) => ({ id: `c${i}`, text: pick([words(), 'I DON\'T KNOW', 'Hello there, how are you today?', '你好世界你好', words()]).trim() || 'x', start: i, end: i + 1 }));
}
function reply(rand, cues) {
  const { int, pick, chance } = tools(rand);
  let segments = cues.map(c => ({ id: c.id, text: chance(0.1) ? c.text : `译 ${c.text}` }));
  const kind = int(14);
  if (kind === 0) segments = segments.slice(0, -1);
  else if (kind === 1) segments.push({ id: 'zzz', text: 'extra' });
  else if (kind === 2) segments.reverse();
  else if (kind === 3) segments = segments.map(s => ({ ...s, text: pick([null, 5, '', '  ', 'x'.repeat(7000), {}]) }));
  else if (kind === 4) segments = segments.map(s => ({ ...s, id: pick([null, 5, s.id + ' ', ['c0']]) }));
  else if (kind === 5) segments = segments.map(() => pick([null, 'str', 7, []]));
  else if (kind === 6) return pick(['', 'not json', '{"segments":', 'null', '[]', '{"segments":null}', '{"segments":{}}', '{"segments":"a"}', '```json\n{"segments":[]}\n```', '﻿{"segments":[]}']);
  else if (kind === 7) return pick([undefined, null, 5, {}]);
  const json = JSON.stringify({ segments, ...(chance(0.1) ? { extra: [1, 2] } : {}) });
  return chance(0.1) ? '```json\n' + json + '\n```' : chance(0.05) ? json.slice(0, int(json.length)) : json;
}
test('model replies: random replies are taken line for line or refused with the reply code', () => {
  for (let seed = 1; seed <= N * 10; seed++) {
    const rand = random(seed), cues = cuesFor(rand), text = reply(rand, cues), target = tools(rand).pick(['zh-CN', 'en', 'es', '']), source = rand() < 0.2 ? 'zh' : 'en';
    let segments;
    try { segments = parseModelSegments(text, cues, target, source); }
    catch (error) { assert.equal(error.code, 'subtitle_response_invalid', `reply seed ${seed}: ${error.stack}`); assert.ok(error.diagnostic?.stage, `reply seed ${seed}: no diagnostic`); continue; }
    assert.equal(segments.length, cues.length, `reply seed ${seed}`);
    segments.forEach((s, i) => { assert.deepEqual(s.sourceIds, [cues[i].id]); assert.ok(s.text && s.text === s.text.trim() && s.text.length <= 6000); assert.equal(s.start, cues[i].start); });
    // What was accepted passes the background's own check again.
    assert.equal(validateSegments(segments, cues).length, cues.length);
  }
});
test('model replies: an all-caps line is checked for copying in linear time', {}, () => {
  const cues = [{ id: 'a', text: 'ANNOUNCER OVER THE LOUDSPEAKERS: and now', start: 0, end: 1 }, { id: 'b', text: 'Fine.', start: 1, end: 2 }];
  const { ms } = timed(() => parseModelSegments(JSON.stringify({ segments: [{ id: 'a', text: '广播员：现在' }, { id: 'b', text: '好。' }] }), cues, 'zh-CN'));
  assert.ok(ms < 2000, `one reply took ${ms.toFixed(0)} ms`);
});
test('request windows: random windows are refused or come out clean', () => {
  for (let seed = 1; seed <= N * 3; seed++) {
    const rand = random(seed), { pick, chance } = tools(rand), cues = cuesFor(rand).map(c => chance(0.05) ? { ...c, start: pick([NaN, -1, Infinity, '1']) } : chance(0.05) ? { ...c, id: pick([5, 'x'.repeat(200), null]) } : c);
    if (chance(0.05)) cues.push({ ...cues[0] });
    const input = { session: chance(0.03) ? 5 : 's', epoch: 'e', title: chance(0.1) ? 'x'.repeat(500) : 'T', cues, context: chance(0.1) ? 'no' : cues.slice(0, 3), sourceHash: chance(0.5) ? 'a'.repeat(64) : 'bad', source: pick(['en', 'zh', 'fr', undefined]) };
    let request; try { request = validateWindow(input); } catch (error) { assert.equal(error.message, 'Invalid subtitle window' === error.message ? error.message : 'Invalid video session'); continue; }
    assert.ok(request.cues.every(c => Number.isFinite(c.start) && c.end > c.start && c.text === c.text.trim() && c.text));
    assert.ok(request.title.length <= 200);
    assert.ok(!request.source || request.source === 'zh');
  }
});

// --- Usage and cost ------------------------------------------------------------------------------------
test('cost: random usage objects give counts and dollars a viewer can read', () => {
  const PROVIDERS_MODELS = [['claude', 'claude-opus-5-5'], ['claude', 'claude-haiku-5-5'], ['openai', 'gpt-6-luna'], ['deepseek', 'deepseek-flash'], ['gemini', 'gemini-3.1-flash-lite'], ['openrouter', 'some/model'], ['qwen', 'qwen4-max'], ['google', ''], ['custom', 'llama'], ['openai', '__proto__'], ['claude', 'constructor']];
  const value = rand => tools(rand).pick([0, 1, 12345, -5, NaN, Infinity, '100', null, undefined, {}, [], 1e9, 0.5]);
  for (let seed = 1; seed <= N * 5; seed++) {
    const rand = random(seed), [provider, model] = tools(rand).pick(PROVIDERS_MODELS);
    const usage = tools(rand).pick([null, undefined, 'text', 5, {
      input_tokens: value(rand), output_tokens: value(rand), cache_read_input_tokens: value(rand), cache_creation_input_tokens: value(rand),
      input_tokens_details: rand() < 0.5 ? { cached_tokens: value(rand) } : value(rand), prompt_tokens: value(rand), completion_tokens: value(rand),
      prompt_cache_hit_tokens: value(rand), cost: value(rand), promptTokenCount: value(rand), candidatesTokenCount: value(rand), thoughtsTokenCount: value(rand), cachedContentTokenCount: value(rand), prompt_tokens_details: rand() < 0.5 ? { cached_tokens: value(rand) } : null, characters: value(rand) }]);
    const cost = costOf(provider, model, usage);
    for (const [key, n] of Object.entries(cost)) if (key !== 'usd') assert.ok(Number.isFinite(n) && n >= 0, `cost seed ${seed}: ${key} = ${n}`);
    assert.ok(cost.usd === null || (Number.isFinite(cost.usd) && cost.usd >= 0), `cost seed ${seed}: usd ${cost.usd}`);
    if (cost.usd !== null) assert.match(money(cost.usd), /^(?:<\$0\.01|\$\d{1,3}(?:,\d{3})*\.\d\d)$/, `cost seed ${seed}`);
    assert.deepEqual(Object.keys(tokensOf(provider, usage && typeof usage === 'object' ? usage : {})).sort(), provider === 'google' ? ['characters'] : ['cached', 'input', 'output']);
  }
  for (const usd of [0, 0.004999, 0.005, 0.0051, 1.005, 99999.999, NaN, undefined, null]) assert.match(money(usd), /^(?:<\$0\.01|\$\d{1,3}(?:,\d{3})*\.\d\d)$/, String(usd));
});

// --- Manifests, segments and WebVTT in MP4 (capture.js) ---------------------------------------------
const u32 = n => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const box = (type, ...parts) => { const body = parts.flatMap(p => typeof p === 'string' ? [...Buffer.from(p)] : p); return [...u32(body.length + 8), ...Buffer.from(type), ...body]; };
const full = (type, version, flags, ...parts) => box(type, [version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255], ...parts);
function fragment(time, samples) {
  const data = samples.map(([, cues]) => cues.length ? cues.flatMap(([settings, words]) => box('vttc', settings ? box('sttg', settings) : [], box('payl', words))) : box('vtte'));
  const traf = offset => box('traf', full('tfhd', 0, 0x020000, u32(1)), full('tfdt', 1, 0, u32(0), u32(time)),
    full('trun', 0, 0x301, u32(samples.length), u32(offset), ...samples.map(([d], i) => [...u32(d), ...u32(data[i].length)])));
  const moofSize = box('moof', full('mfhd', 0, 0, u32(1)), traf(0)).length;
  return new Uint8Array([...box('moof', full('mfhd', 0, 0, u32(1)), traf(moofSize + 8)), ...box('mdat', data.flat())]);
}
const capture = await captureInternals();
test('WebVTT in MP4: random and corrupted fragments never hang and give finite cues', () => {
  for (let seed = 1; seed <= N * 3; seed++) {
    const rand = random(seed), { int, pick } = tools(rand);
    const bytes = fragment(int(1e6), Array.from({ length: 1 + int(6) }, () => [int(5000), rand() < 0.5 ? [] : [[rand() < 0.5 ? 'line:85%' : '', pick(['Hello.', 'ok', '中文', '😀'])]]]));
    for (let k = int(8); k--;) bytes[int(bytes.length)] = int(256);
    const cut = rand() < 0.2 ? bytes.slice(0, int(bytes.length)) : bytes;
    const start = performance.now();
    let cues; try { cues = capture.wvttCues(cut.buffer, pick([1000, 90000, 1])); } catch (error) { refusedPlainly(error, `mp4 seed ${seed}`); continue; }
    assert.ok(performance.now() - start < 5000, `mp4 seed ${seed}: ${(performance.now() - start).toFixed(0)} ms`);
    for (const c of cues) assert.ok(Number.isFinite(c.start) && Number.isFinite(c.end) && typeof c.text === 'string', `mp4 seed ${seed}`);
  }
});
test('WebVTT in MP4: a sample count without sample sizes does not loop over it', {}, () => {
  const bytes = new Uint8Array([...box('moof', box('traf', full('tfhd', 0, 0x020000, u32(1)), full('trun', 0, 0, u32(10_000_000)))), ...box('mdat', [])]);
  const { value, ms } = timed(() => capture.wvttCues(bytes.buffer, 1000));
  assert.equal(value.length, 0);
  assert.ok(ms < 2000, `10 million empty samples took ${ms.toFixed(0)} ms (2^32 would take minutes)`);
});
const tpl = (attrs, timeline = '') => new DOMParser().parseFromString(`<SegmentTemplate ${attrs}>${timeline}</SegmentTemplate>`).documentElement;
const representation = new DOMParser().parseFromString('<Representation id="r1" bandwidth="100"/>').documentElement;
test('DASH templates: random SegmentTemplates give at most 5000 valid segment addresses', () => {
  for (let seed = 1; seed <= N * 3; seed++) {
    const rand = random(seed), { int, pick, chance } = tools(rand);
    const num = () => pick(['0', '1', '10', '-1', 'x', '', '1e30', '0.5', String(int(1e6))]);
    const attrs = `media="${pick(['s-$Number$.vtt', 's-$Time$.vtt', '$RepresentationID$/$Bandwidth$/$Number%05d$.vtt', 'a$$b.vtt', 's.vtt'])}" timescale="${num()}"${chance(0.5) ? ` startNumber="${num()}"` : ''}${chance(0.5) ? ` duration="${num()}"` : ''}`;
    const timeline = chance(0.6) ? `<SegmentTimeline>${Array.from({ length: int(6) }, () => `<S${chance(0.5) ? ` t="${num()}"` : ''} d="${num()}"${chance(0.5) ? ` r="${num()}"` : ''}/>`).join('')}</SegmentTimeline>` : '';
    const { value: urls, ms } = timed(() => capture.templateURLs(tpl(attrs, timeline), representation, 'https://cdn.test/a/', pick([0, 30, 3600, 1e9, NaN])));
    assert.ok(urls.length <= 5000 && ms < 5000, `template seed ${seed}: ${urls.length} in ${ms.toFixed(0)} ms`);
    for (const u of urls) assert.ok(u.startsWith('https://cdn.test/'), `template seed ${seed}: ${u}`);
  }
});
const vttFile = (cues, map = '') => `WEBVTT\n${map}\n\n${cues.map(([a, b, words]) => `${stamp(a)} --> ${stamp(b)}\n${words}`).join('\n\n')}\n`;
async function dashRequests(mpd) {
  const f = await captureInternals({ files: url => /seg-(\d+)\.vtt/.test(url) ? vttFile([[Number(/seg-(\d+)/.exec(url)[1]) * 10 + 1, Number(/seg-(\d+)/.exec(url)[1]) * 10 + 2, 'line']]) : null });
  f.dash(mpd, 'https://cdn.test/manifest.mpd', 'abc');
  await new Promise(resolve => setTimeout(resolve, 30));
  return f.requests.filter(u => /seg-/.test(u)).map(u => u.replace('https://cdn.test/', ''));
}
const textSet = start => `<AdaptationSet mimeType="text/vtt" lang="en"><Representation id="t" bandwidth="1"><SegmentTemplate media="seg-$Number$.vtt" startNumber="${start}" duration="10" timescale="1"/></Representation></AdaptationSet>`;
test('DASH: periods with a start and a duration list every segment of the text track', async () => {
  assert.deepEqual(await dashRequests(`<MPD mediaPresentationDuration="PT60S"><BaseURL>https://cdn.test/</BaseURL><Period start="PT0S" duration="PT30S">${textSet(0)}</Period><Period start="PT30S" duration="PT30S">${textSet(3)}</Period></MPD>`),
    ['seg-0.vtt', 'seg-1.vtt', 'seg-2.vtt', 'seg-3.vtt', 'seg-4.vtt', 'seg-5.vtt']);
});
test('DASH: periods with only a start (their length from the next one) list every segment too', async () => {
  assert.deepEqual(await dashRequests(`<MPD mediaPresentationDuration="PT60S"><BaseURL>https://cdn.test/</BaseURL><Period start="PT0S">${textSet(0)}</Period><Period start="PT30S">${textSet(3)}</Period></MPD>`),
    ['seg-0.vtt', 'seg-1.vtt', 'seg-2.vtt', 'seg-3.vtt', 'seg-4.vtt', 'seg-5.vtt']);
});
test('HLS/DASH segments: random segment files join into WebVTT that reads back with every distinct line', async () => {
  for (let seed = 1; seed <= Math.ceil(N / 4); seed++) {
    const rand = random(seed), { int, pick, chance } = tools(rand), segmentsCount = 1 + int(8), files = {}, expected = new Set();
    const mapped = chance(0.5), urls = [];
    for (let s = 0; s < segmentsCount; s++) {
      const cues = Array.from({ length: int(5) }, (_, i) => { const a = s * 10 + rand() * 10; return [a, a + 0.5 + rand() * 3, `Seg ${s} line ${i}`]; });
      // A cue across the boundary is written in both segments.
      if (s && chance(0.3)) cues.unshift([s * 10 - 0.5, s * 10 + 1, `Across ${s}`]);
      cues.forEach(c => expected.add(c[2]));
      const nl = pick(['\n', '\r\n', '\r']);
      files[`https://cdn.test/seg-${s}.vtt`] = vttFile(cues, mapped ? 'X-TIMESTAMP-MAP=MPEGTS:900000,LOCAL:00:00:00.000' : '').replace(/\n/g, nl);
      urls.push(`https://cdn.test/seg-${s}.vtt`);
      if (s && chance(0.3)) files[`https://cdn.test/seg-${s}.vtt`] = files[`https://cdn.test/seg-${s - 1}.vtt`]; // a repeated segment
    }
    const f = await captureInternals({ files });
    let joined; try { joined = await f.joinSegments(urls, undefined, mapped); } catch (error) { assert.match(error.message, /not WebVTT/, `segments seed ${seed}`); continue; }
    const cues = C.parseSubtitles(joined.text);
    checkCues(cues, `segments seed ${seed}`);
    const got = new Set(cues.map(c => c.text));
    for (const words of new Set(Object.values(files).flatMap(t => [...t.matchAll(/(?:Seg \d+ line \d+|Across \d+)/g)].map(m => m[0])))) assert.ok(got.has(words), `segments seed ${seed}: ${words} lost`);
  }
});
test('HLS: random master playlists only follow English, non-forced subtitle playlists', async () => {
  for (let seed = 1; seed <= N; seed++) {
    const rand = random(seed), { int, pick, chance } = tools(rand), f = await captureInternals({ files: () => null }), wanted = new Set();
    const lines = ['#EXTM3U'];
    for (let i = 0, n = int(8); i < n; i++) {
      const language = pick(['en', 'en-US', 'eng', 'es', 'fr', '', 'EN']), forced = chance(0.2), uri = `subs/${i}${pick(['', ',x', '%20y'])}.m3u8`;
      lines.push(`#EXT-X-MEDIA:TYPE=${pick(['SUBTITLES', 'AUDIO', 'CLOSED-CAPTIONS'])},GROUP-ID="s",NAME="${pick(['English', 'A, B', 'x=y'])}"${language ? `,LANGUAGE="${language}"` : ''}${forced ? ',FORCED=YES' : ''},URI="${uri}"`);
      if (/TYPE=SUBTITLES/.test(lines.at(-1)) && !forced && (!language || /^(?:en|eng)(?:[-_]|$)/i.test(language))) wanted.add(new URL(uri, 'https://cdn.test/master.m3u8').href);
    }
    lines.push(chance(0.5) ? '#EXT-X-STREAM-INF:BANDWIDTH=1\nv.m3u8' : '');
    f.hls(lines.join(pick(['\n', '\r\n'])), 'https://cdn.test/master.m3u8', 'abc');
    await new Promise(resolve => setTimeout(resolve, 2));
    assert.deepEqual(new Set(f.requests), wanted, `hls seed ${seed}`);
  }
});
test('DASH: random manifests through the whole reader never throw out of it', async () => {
  const f = await captureInternals({ files: () => 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nx\n' });
  for (let seed = 1; seed <= N; seed++) {
    const rand = random(seed), { int, pick, chance } = tools(rand);
    const periods = Array.from({ length: int(5) }, () => `<Period${chance(0.7) ? ` start="PT${int(100)}S"` : ''}${chance(0.6) ? ` duration="${pick(['PT30S', 'PT1.2.3S', 'P1D', 'PT', 'junk'])}"` : ''}>${chance(0.3) ? `<BaseURL>${pick(['p/', 'https://cdn.test/x/', '::bad', ''])}</BaseURL>` : ''}${Array.from({ length: int(3) }, () =>
      `<AdaptationSet mimeType="${pick(['text/vtt', 'application/mp4', 'video/mp4'])}" codecs="${pick(['wvtt', 'stpp', ''])}" lang="${pick(['en', 'es', ''])}"${chance(0.2) ? ' contentType="text"' : ''}><Representation id="${pick(['a', 'b'])}" bandwidth="1">${chance(0.3) ? `<BaseURL>${pick(['en.vtt', 'x.ttml', '::bad'])}</BaseURL>` : ''}<SegmentTemplate media="${pick(['seg-$Number$.vtt', 'seg-$Time$.m4s', ''])}" ${chance(0.5) ? 'initialization="init.mp4"' : ''} duration="${pick(['10', '0', 'x'])}" timescale="${pick(['1', '1000', '0'])}"/></Representation></AdaptationSet>`).join('')}</Period>`).join('');
    const mpd = `<MPD${chance(0.7) ? ` mediaPresentationDuration="PT${int(200)}S"` : ''}>${chance(0.5) ? '<BaseURL>https://cdn.test/</BaseURL>' : ''}${periods}</MPD>`;
    // inspect() is what the hooks call; it must swallow anything a manifest does to it.
    f.inspect('https://cdn.test/manifest.mpd', chance(0.1) ? mpd.slice(0, int(mpd.length)) : mpd, 'abc', 'application/dash+xml');
  }
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(f.requests.length <= 5000 * 12, `${f.requests.length} requests`);
});
