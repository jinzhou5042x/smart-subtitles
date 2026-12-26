import test from 'node:test';
import assert from 'node:assert/strict';
import '../extension/session.js';
const { TranslationSession, nextWindow } = globalThis.SubtitleSession;
const cues = Array.from({ length: 600 }, (_, i) => ({ id: `c${i}`, text: `Line ${i}`, start: i * 3, end: i * 3 + 2.9 }));
const segments = cues => cues.map(c => ({ sourceIds: [c.id], text: `Translated ${c.text}`, start: c.start, end: c.end }));
// The viewer at the start (at), with the paid limit out of the way (position: how far they have
// watched): these tests are about the queue itself.
const where = { session: 'video-one', title: 'Test', position: 1e6, at: -10 }; // before the first line, further than a line due soon (SOON)
function setup(handler) { const asked = []; let serial = 0, clock = 0; const session = new TranslationSession({ id: () => String(++serial), now: () => clock, send: async m => { asked.push(m); if (['cancel', 'ping'].includes(m.type)) return {}; return handler(m); } }); session.use(cues); session.configure({ provider: 'google', target: 'zh-CN', enabled: true, concurrency: 1 }); return { session, asked, advance: (ms = 1000) => { clock += ms; } }; }
test('a video watched from the start is translated from its first line', async () => {
 const { session, asked } = setup(m => ({ segments: segments(m.request.cues) }));
 await session.run({ ...where });
 const window = asked.find(m => m.type === 'translateWindow').request;
 assert.equal(window.cues[0].id, 'c0'); assert.ok(window.cues.length <= 12);
 assert.equal(session.lines.size, window.cues.length);
});
test('seeking in either direction keeps the active request and continues the same queue', async () => {
 let finish;
 const { session, asked, advance } = setup(m => m.request.cues[0].id === 'c0' ? new Promise(resolve => { finish = () => resolve({ segments: segments(m.request.cues) }); }) : { segments: segments(m.request.cues) });
 asked.length = 0;
 const pending = session.run(where); await Promise.resolve();
 const epoch = session.epoch;
 await session.run({ ...where, time: 900 }); await session.run({ ...where, time: 5 });
 assert.equal(asked.filter(m => m.type === 'translateWindow').length, 1);
 assert.equal(session.epoch, epoch); assert.equal(session.controller.signal.aborted, false);
 finish(); await pending;
 assert.equal(session.lines.has('c0'), true); assert.equal(session.lines.has('c300'), false);
 advance(); await session.run({ ...where, time: 1500 });
 const requests = asked.filter(m => m.type === 'translateWindow').map(m => m.request);
 assert.equal(requests[1].cues[0].id, `c${requests[0].cues.length}`);
 assert.equal(requests[1].context.find(c => c.id === requests[0].cues.at(-1).id).translation, `Translated Line ${requests[0].cues.length - 1}`);
 assert.ok(!asked.some(m => m.type === 'cancel'));
});
test('a language change discards an old response', async () => {
 let finish; const { session } = setup(m => new Promise(resolve => { finish = () => resolve({ segments: segments(m.request.cues) }); }));
 const pending = session.run(where); await Promise.resolve(); session.configure({ provider: 'google', target: 'es', enabled: true }); finish(); await pending;
 assert.equal(session.lines.size, 0); assert.equal(session.busy, false);
});
test('what only the viewer can fix pauses at once and asks for them', async () => {
 const { session, asked, advance } = setup(() => { throw Object.assign(new Error('Quota exceeded'), { needsUser: true }); });
 await session.run(where); advance(120000); await session.run({ ...where, time: 900 }); await session.run({ ...where, time: 0 });
 assert.equal(asked.filter(m => m.type === 'translateWindow').length, 1); assert.match(session.error, /Quota/); assert.equal(session.needsUser, true);
 session.retry(); await session.run(where); assert.equal(asked.filter(m => m.type === 'translateWindow').length, 2);
});
test('timeouts and dropped connections are retried a bounded number of times, then pause', async () => {
 const { session, asked, advance } = setup(() => { throw new Error('Translation timed out.'); });
 const sent = () => asked.filter(m => m.type === 'translateWindow').length;
 await session.run(where); assert.equal(sent(), 1); assert.equal(session.error, ''); assert.match(session.interrupted, /timed out/);
 await session.run(where); assert.equal(sent(), 1, 'waits before trying again');
 for (const pause of [3000, 15000, 60000]) { advance(pause); await session.run(where); }
 assert.equal(sent(), 4); assert.match(session.error, /timed out/); assert.equal(session.needsUser, false);
 advance(600000); await session.run(where); assert.equal(sent(), 4, 'never retried without end');
});
test('a recovered connection carries on and resets the retry count', async () => {
 let fail = true; const { session, asked, advance } = setup(m => { if (fail) { fail = false; throw new Error('Network error'); } return { segments: segments(m.request.cues) }; });
 await session.run(where); advance(3000); await session.run(where);
 assert.equal(session.interrupted, ''); assert.equal(session.attempts, 0); assert.ok(session.lines.size > 0);
 assert.equal(asked.filter(m => m.type === 'translateWindow').length, 2);
});
test('a recovered model-format failure retains its safe diagnostic until the track changes', async () => {
 let first = true;
 const { session, advance } = setup(m => {
   if (first) { first = false; throw Object.assign(new Error('Wrong response count'), { code: 'subtitle_response_invalid', diagnostic: { expected: 10, received: 9, missing: 1 } }); }
   return { segments: segments(m.request.cues) };
 });
 await session.run(where);
 assert.equal(session.errorCode, 'subtitle_response_invalid'); assert.equal(session.lastFailure.missing, 1);
 advance(3000); await session.run(where);
 assert.equal(session.errorCode, ''); assert.equal(session.lastFailure.received, 9); assert.equal(session.attempts, 0);
 session.use(cues); assert.equal(session.lastFailure, null);
});
test('batches are bounded and resume at the earliest untranslated cue, including cache gaps', () => {
 const held = new Map([...cues.slice(0, 10), ...cues.slice(20, 40)].map(c => [c.id, {}]));
 assert.equal(nextWindow(cues, held)[0].id, 'c10');
 const window = nextWindow(cues, new Map());
 assert.ok(window.length <= 12); assert.ok(window.every(c => c.start < 30));
 assert.deepEqual(nextWindow(cues, new Map(cues.map(c => [c.id, {}]))), []);
});

test('a paused video can finish the entire track in order without translating any cue twice', async () => {
 const { session, asked, advance } = setup(m => ({ segments: segments(m.request.cues) }));
 for (let i = 0; i < cues.length && !session.complete; i++) {
   await session.run({ ...where, time: 900, paused: true }); advance();
 }
 assert.equal(session.complete, true);
 assert.deepEqual(asked.filter(m => m.type === 'translateWindow').flatMap(m => m.request.cues.map(c => c.id)), cues.map(c => c.id));
 const count = asked.length; await session.run({ ...where, time: 0 }); assert.equal(asked.length, count);
});
test('built-in results are cached through the extension', async () => {
 const messages = [];
 const session = new TranslationSession({ now: () => 0, builtin: { close() {}, translate: async list => segments(list) }, send: async m => { messages.push(m); return m.type === 'translateWindow' ? { segments: [], missing: m.request.cues } : {}; } });
 session.use(cues); await session.run(where);
 assert.ok(session.lines.size > 0); assert.ok(messages.some(m => m.type === 'saveBuiltin'));
});
test('later windows include accepted translations as context without translating them again', async () => {
 const { session, asked, advance } = setup(m => ({ segments: segments(m.request.cues) }));
 await session.run(where); advance(); await session.run(where);
 const requests = asked.filter(m => m.type === 'translateWindow').map(m => m.request);
 assert.equal(requests.length, 2);
 const previous = requests[0].cues.at(-1).id;
 assert.equal(requests[1].context.find(c => c.id === previous).translation, `Translated Line ${previous.slice(1)}`);
 assert.ok(!requests[1].cues.some(c => c.id === previous));
 // 8 lines before (translated) and 4 after.
 assert.equal(requests[1].context.length, 12); assert.equal(requests[1].context.filter(c => c.translation).length, 8);
 assert.ok(requests[1].context.some(c => !c.translation));
});

const lines = texts => texts.map((text, i) => ({ id: `c${i}`, text, start: i * 2, end: i * 2 + 1.9 }));
test('a reply in the wrong shape is retried at once in smaller batches, then the batch grows back', async () => {
  const cues = Array.from({ length: 48 }, (_, i) => ({ id: `c${i}`, text: `Sentence ${i}.`, start: 10 + i * 2, end: 10 + i * 2 + 1.9 })); // nothing on screen at 0: full batches from the start
  let clock = 0, serial = 0; const sizes = [];
  const session = new TranslationSession({ id: () => String(++serial), now: () => clock, send: async m => {
    if (m.type !== 'translateWindow') return {};
    sizes.push(m.request.cues.length);
    // The model drops a line from any batch of more than three sentences, until it has done one.
    if (m.request.cues.length > 3 && sizes.length < 4) throw Object.assign(new Error('The translator returned an incomplete subtitle window (expected 12 lines, received 11).'), { code: 'subtitle_response_invalid', diagnostic: { reason: 'count_mismatch' } });
    return { segments: m.request.cues.map(c => ({ sourceIds: [c.id], text: 'ok', start: c.start, end: c.end })) };
  } });
  session.use(cues); session.configure({ provider: 'claude', target: 'zh-CN', enabled: true, concurrency: 1 });
  for (let i = 0; i < 20 && !session.complete; i++) { await session.run({ session: 'v', title: '' }); clock += 300; }
  assert.equal(session.complete, true);
  assert.deepEqual(sizes.slice(0, 4), [12, 6, 3, 6], 'halved without waiting, then doubled after a success');
  assert.equal(session.error, ''); assert.equal(session.attempts, 0, 'shrinking is not counted as a failed attempt');
  assert.ok(sizes.slice(4).every(n => n <= 12) && sizes.includes(12), 'back to full batches');
});

test('one line the model keeps answering in the wrong shape stays in English; the episode goes on', async () => {
  let clock = 0, serial = 0, calls = 0;
  const session = new TranslationSession({ id: () => String(++serial), now: () => clock, send: async m => {
    if (m.type !== 'translateWindow') return {};
    calls++;
    if (m.request.cues.some(c => c.text === 'Bad line.')) throw Object.assign(new Error('The model returned invalid JSON.'), { code: 'subtitle_response_invalid', diagnostic: { reason: 'invalid_json' } });
    return { segments: m.request.cues.map(c => ({ sourceIds: [c.id], text: 'ok', start: c.start, end: c.end })) };
  } });
  session.use(lines(['Bad line.', 'Two.', 'Three.'])); session.configure({ provider: 'claude', target: 'zh-CN', enabled: true, concurrency: 1 });
  for (let i = 0; i < 12 && !session.complete; i++) { await session.run({ session: 'v', title: '' }); clock += 300; }
  assert.equal(session.complete, true); assert.equal(session.error, ''); assert.equal(session.lines.size, 2);
  assert.ok(calls <= 6, `bounded: ${calls} calls`);
});

test('a translator broken for every line follows the bounded retries and then waits for the viewer', async () => {
  let clock = 0, serial = 0, calls = 0;
  const session = new TranslationSession({ id: () => String(++serial), now: () => clock, send: async m => {
    if (m.type !== 'translateWindow') return {};
    calls++; throw Object.assign(new Error('The model returned invalid JSON.'), { code: 'subtitle_response_invalid', diagnostic: { reason: 'invalid_json' } });
  } });
  session.use(lines(['One sentence.', 'Another one.', 'A third.', 'A fourth.', 'A fifth.'])); session.configure({ provider: 'claude', target: 'zh-CN', enabled: true, concurrency: 1 });
  for (let i = 0; i < 40; i++) { await session.run({ session: 'v', title: '', position: -10, at: -10 }); clock += 70000; }
  assert.match(session.error, /invalid JSON/); assert.equal(session.skipped.size, 3, 'three lines left in English, then it stops');
  assert.ok(calls <= 14, `never unbounded: ${calls} calls`);
});

test('a request cancelled by a reset or a settings change is not a failure', async () => {
  let clock = 0, serial = 0, calls = 0;
  const session = new TranslationSession({ id: () => String(++serial), now: () => clock, send: async m => {
    if (m.type !== 'translateWindow') return {};
    if (++calls === 1) throw Object.assign(new Error('This operation was aborted'), { code: 'cancelled' });
    if (calls === 2) throw Object.assign(new Error('Translation settings changed'), { code: 'settings_changed' });
    return { segments: m.request.cues.map(c => ({ sourceIds: [c.id], text: 'ok', start: c.start, end: c.end })) };
  } });
  session.use(lines(['One.', 'Two.'])); session.configure({ provider: 'claude', target: 'zh-CN', enabled: true });
  for (let i = 0; i < 4 && !session.complete; i++) { await session.run({ session: 'v', title: '' }); clock += 1100; }
  assert.equal(session.complete, true); assert.equal(session.attempts, 0); assert.equal(session.interrupted, ''); assert.equal(session.error, '');
});

test('a paid translator starts at the viewer, stays 10 minutes ahead, fills in only the 3 minutes before, and goes on as they watch', async () => {
  const { session, asked, advance } = setup(m => ({ segments: segments(m.request.cues) }));
  const ids = () => asked.filter(m => m.type === 'translateWindow').flatMap(m => m.request.cues);
  // Resumed at 5 minutes: the first request is the line on screen.
  await session.run({ ...where, position: 300, at: 300 }); advance();
  assert.ok(ids()[0].start <= 300 && ids()[0].end > 300, `starts at the viewer (${ids()[0].start})`);
  for (let i = 0; i < 200; i++) { await session.run({ ...where, position: 300, at: 300 }); advance(); }
  const first = ids();
  assert.equal(session.ahead, true); assert.equal(session.complete, false);
  const forward = first.filter(c => c.start >= 299);
  assert.ok(forward.at(-1).start < 300 + 600 + 30 && forward.at(-1).start > 850, `stopped near 10 minutes ahead (${forward.at(-1).start})`);
  // Full batches at the limit: one starting under it takes its whole 30 s (never one line per request).
  const batches = asked.filter(m => m.type === 'translateWindow').map(m => m.request.cues.length);
  assert.ok(batches.filter(n => n < 10).length <= 3, `bounded small batches (${batches.join(',')})`);
  assert.ok(first.some(c => c.start < 299 && c.end >= 120), 'then the 3 minutes before the viewer');
  assert.equal(first.some(c => c.end < 120), false, 'nothing older: a part jumped over is not paid for');
  assert.ok(first.findIndex(c => c.start < 299) > first.findIndex(c => c.start > 850), 'ahead first, earlier lines after');
  // Watching on to 15 minutes: on to 25, each line once; the start is translated if they go back to it.
  for (let i = 0; i < 200; i++) { await session.run({ ...where, position: 900, at: 900 }); advance(); }
  assert.ok(ids().some(c => c.start > 1450)); assert.equal(ids().some(c => c.end < 120), false);
  for (let i = 0; i < 50; i++) { await session.run({ ...where, position: 900, at: 0 }); advance(); }
  assert.ok(ids().some(c => c.end < 120), 'going back translates it');
  const all = ids().map(c => c.id);
  assert.equal(new Set(all).size, all.length, 'each line once');
});

test('the viewer place: a lingering line, a long cue, gaps, and the paid limit counted from the furthest point', () => {
  const none = new Map();
  // 1 s after c10 ended (c10 ends at 32.9, c11 starts 33): with a 1.2 s linger c10 is still on screen.
  assert.equal(nextWindow(cues, none, 12, 32.95, Infinity, 1.2)[0].id, 'c10');
  assert.equal(nextWindow(cues, none, 12, 33.5, Infinity, 1.2)[0].id, 'c11');
  // A long earlier cue (a sign over minutes) does not pull the start back.
  const long = [{ id: 'sign', text: 'Sign', start: 0, end: 500 }, ...cues.slice(1)];
  assert.equal(nextWindow(long, none, 12, 300)[0].id, 'c100');
  // A batch never runs over a translated line: its context is the real neighbours.
  const holes = new Map([['c103', {}]]);
  assert.deepEqual(nextWindow(cues, holes, 12, 300).map(c => c.id), ['c100', 'c101', 'c102']);
  // Past the last line: the first untranslated one.
  assert.equal(nextWindow(cues, none, 12, 99999)[0].id, 'c0');
});

test('run: a seek back after watching further, a seek forward, and an unknown place', async () => {
  const { session, asked, advance } = setup(m => ({ segments: segments(m.request.cues) }));
  const first = () => asked.filter(m => m.type === 'translateWindow').at(-1).request.cues[0].id;
  await session.run({ ...where, position: 1500, at: 60 }); advance();
  assert.equal(first(), 'c20', 'a seek back starts at the viewer');
  await session.run({ ...where, position: 1500, at: 1700 }); advance();
  assert.equal(first(), 'c566', 'a seek forward past the old limit starts there');
  const count = asked.length;
  await session.run({ ...where, position: 1500, at: NaN }); advance();
  assert.equal(asked.length, count, 'a paid translator waits while the place is unknown');
});

test('a seek moves where translation goes on; each line is still translated once', () => {
  const held = new Map(cues.slice(0, 5).map(c => [c.id, {}]));
  assert.equal(nextWindow(cues, held, 12, 0)[0].id, 'c5');
  const at = cues[40].start + 0.1;
  assert.equal(nextWindow(cues, held, 12, at)[0].id, 'c40');
  // Everything from the viewer to the end done: the gap before is next.
  const late = new Map([...held, ...cues.slice(40).map(c => [c.id, {}])]);
  assert.equal(nextWindow(cues, late, 12, at)[0].id, 'c5');
});

test('the browser translator is not held back: it costs nothing', () => {
  const session = new TranslationSession({ now: () => 0, builtin: { close() {}, translate: async () => [] }, send: async () => ({ segments: [], missing: [] }) });
  session.use(cues); session.configure({ provider: 'builtin', target: 'zh-CN', enabled: true });
  void session.run({ ...where, position: 0, at: 0 }); assert.equal(session.ahead, false);
});

test('a viewer waiting on an untranslated line gets a short first batch, then full ones', async () => {
  const { session, asked, advance } = setup(m => ({ segments: segments(m.request.cues) }));
  const sizes = () => asked.filter(m => m.type === 'translateWindow').map(m => m.request.cues.length);
  await session.run({ ...where, position: 300, at: 300 }); advance();
  await session.run({ ...where, position: 300, at: 300 }); advance();
  assert.deepEqual(sizes(), [4, 10], 'the line on screen first, then the rest of its 30 s');
});

test('a line that has just ended (still lingering) does not keep every batch short', async () => {
  const { session, asked, advance } = setup(m => ({ segments: segments(m.request.cues) }));
  for (let i = 0; i < 6; i++) { await session.run({ ...where, position: 900, at: 900, linger: 1 }); advance(); }
  const sizes = asked.filter(m => m.type === 'translateWindow').map(m => m.request.cues.length);
  assert.deepEqual(sizes.slice(0, 3), [4, 10, 10]);
});

test('a paid translator sends up to its concurrency of batches at once, each line once, the viewer\'s first', async () => {
  const pending = [];
  const { session, asked } = setup(m => new Promise(resolve => pending.push(() => resolve({ segments: segments(m.request.cues) }))));
  session.configure({ provider: 'google', target: 'zh-CN', enabled: true, concurrency: 4 });
  const run = session.run({ ...where, position: 300, at: 300 }); await Promise.resolve();
  const sent = () => asked.filter(m => m.type === 'translateWindow').map(m => m.request.cues);
  assert.equal(sent().length, 4, 'four batches out at once');
  assert.equal(sent()[0][0].id, 'c100'); assert.equal(sent()[0].length, 4, 'the line on screen first, in a short batch');
  const ids = sent().flat().map(c => c.id); assert.equal(new Set(ids).size, ids.length, 'no line in two batches');
  await session.run({ ...where, position: 300, at: 300 }); assert.equal(sent().length, 4, 'no fifth while four are out');
  pending.splice(0).forEach(done => done()); await run;
  const next = session.run({ ...where, position: 300, at: 300 }); await Promise.resolve(); assert.equal(sent().length, 8);
  pending.splice(0).forEach(done => done()); await next;
});

test('after a seek with every slot out, the line on screen goes at once as one request more', async () => {
  const pending = [];
  const { session, asked } = setup(m => new Promise(resolve => pending.push(() => resolve({ segments: segments(m.request.cues) }))));
  session.configure({ provider: 'google', target: 'zh-CN', enabled: true, concurrency: 4 });
  const sent = () => asked.filter(m => m.type === 'translateWindow').map(m => m.request.cues);
  const run = session.run({ ...where, position: 300, at: 300 }); await Promise.resolve();
  assert.equal(sent().length, 4);
  // The viewer jumps to 15:00 (line 300) while the four batches for 5:00 are out.
  const jump = session.run({ ...where, position: 900, at: 900 }); await Promise.resolve();
  assert.equal(sent().length, 5, 'one more request, for the line on screen');
  assert.equal(sent()[4][0].id, 'c300'); assert.equal(sent()[4].length, 4, 'a short batch');
  await session.run({ ...where, position: 900, at: 900 }); assert.equal(sent().length, 5, 'only one more, and only for the line on screen');
  pending.splice(0).forEach(done => done()); await run; await jump;
  // Under a rate limit (fewer requests at once) nothing more goes out.
  session.cap = 2; const held = session.run({ ...where, position: 1500, at: 1500 }); await Promise.resolve();
  const before = sent().length; await session.run({ ...where, position: 1700, at: 1700 }); assert.equal(sent().length, before, 'no extra request while throttled');
  pending.splice(0).forEach(done => done()); await held;
});

test('batches failing together count as one failed attempt', async () => {
  const { session, advance } = setup(() => Promise.reject(Object.assign(new Error('Network down'), { code: 'network' })));
  session.configure({ provider: 'google', target: 'zh-CN', enabled: true, concurrency: 4 });
  await session.run({ ...where, position: 300, at: 300 });
  assert.equal(session.attempts, 1); assert.equal(session.error, ''); assert.match(session.interrupted, /Network/);
  advance(3000); await session.run({ ...where, position: 300, at: 300 }); assert.equal(session.attempts, 2);
});

test('run: while a paid translator waits for the place (an ad first), the first lines are sent once', async () => {
  const { session, asked, advance } = setup(m => ({ segments: segments(m.request.cues) }));
  const sent = () => asked.filter(m => m.type === 'translateWindow');
  await session.run({ ...where, position: 0, at: NaN }); advance();
  assert.equal(sent().length, 1);
  assert.deepEqual(sent()[0].request.cues.map(c => c.id), ['c0', 'c1', 'c2', 'c3']);
  await session.run({ ...where, position: 0, at: NaN }); advance();
  assert.equal(sent().length, 1, 'only once while the place is unknown');
  await session.run({ ...where, position: 0, at: 0 }); advance();
  assert.equal(sent()[1].request.cues[0].id, 'c4', 'then on from there');
});

test('a rate limit is waited out with fewer requests at once, without counting a failure', async () => {
  let clock = 0, serial = 0, calls = 0, limited = 0, open = 0, most = 0;
  const pending = [];
  const session = new TranslationSession({ id: () => String(++serial), now: () => clock, send: async m => {
    if (m.type !== 'translateWindow') return {};
    calls++; open++; most = Math.max(most, open);
    await new Promise(r => setTimeout(r, 1)); open--;
    if (limited < 4) { limited++; throw Object.assign(new Error('rate limit'), { code: 'rate_limited', diagnostic: { status: 429, retryAfter: 2 } }); }
    return { segments: m.request.cues.map(c => ({ sourceIds: [c.id], text: 'ok', start: c.start, end: c.end })) };
  } });
  session.use(lines(Array.from({ length: 60 }, (_, i) => `Line number ${i}.`))); session.configure({ provider: 'claude', target: 'zh-CN', enabled: true, concurrency: 4 });
  await session.run({ session: 'v', title: '', at: 0 });
  assert.equal(session.attempts, 0, 'not a failure'); assert.equal(session.error, '');
  assert.ok(session.cap < 4, `fewer at once: ${session.cap}`); assert.ok(session.retryAt >= 2000, 'waits what the provider asked');
  assert.match(session.interrupted, /busy/);
  await session.run({ session: 'v', title: '', at: 0 }); assert.equal(calls, 4, 'nothing sent while it waits');
  for (let i = 0; i < 30 && !session.complete; i++) { clock += 2100; await session.run({ session: 'v', title: '', at: 0 }); }
  assert.equal(session.complete, true); assert.equal(session.interrupted, '');
});

test('behind the viewer a paid translator fills in only the last 3 minutes; Chrome\'s own goes back to the start', () => {
  const at = cues[200].start + 0.1, done = new Map(cues.slice(200).map(c => [c.id, {}]));
  const back = nextWindow(cues, done, 12, at, Infinity, 0, 180);
  assert.ok(back.length && back[0].end >= at - 180, 'a gap within 3 minutes is filled');
  const near = new Map([...done, ...cues.filter(c => c.end >= at - 180).map(c => [c.id, {}])]);
  assert.deepEqual(nextWindow(cues, near, 12, at, Infinity, 0, 180), [], 'nothing older for a paid translator');
  assert.equal(nextWindow(cues, near, 12, at)[0].id, 'c0', 'the free translator goes back to the start');
});
// Owner, 2026-12-13: "use chrome translator to translate the first line" while a paid one answers.
test('lines the viewer waits on show Chrome translation until the paid one answers; later batches do not ask Chrome', async () => {
  let answer; const quickAsked = [];
  const builtin = { close() {}, async quick(list, target, signal, each) { quickAsked.push(list.map(c => c.id)); for (const c of list) each({ sourceIds: [c.id], text: `Quick ${c.text}`, quick: true }); } };
  let clock = 0, serial = 0;
  const session = new TranslationSession({ id: () => String(++serial), now: () => clock, builtin,
    send: async m => m.type === 'translateWindow' ? (m.request.cues[0].id === 'c100' ? new Promise(resolve => { answer = () => resolve({ segments: segments(m.request.cues) }); }) : { segments: segments(m.request.cues) }) : {} });
  session.use(cues); session.configure({ provider: 'claude', target: 'zh-CN', enabled: true, concurrency: 1 });
  const pending = session.run({ ...where, position: 300, at: 300 }); await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(quickAsked, [['c100', 'c101', 'c102', 'c103']]);
  assert.equal(session.quick.get('c100').text, 'Quick Line 100'); assert.equal(session.lines.size, 0, 'a stand-in is not a translation');
  answer(); await pending;
  assert.equal(session.lines.get('c100').text, 'Translated Line 100');
  clock += 1000; await session.run({ ...where, position: 300, at: 300 });
  assert.equal(quickAsked.length, 1, 'the batches after it go to the paid translator alone');
  session.use(cues); assert.equal(session.quick.size, 0, 'a new track starts without stand-ins');
});

test('a line without text is never part of a batch', async () => {
  const sent = []; let serial = 0;
  const session = new TranslationSession({ id: () => String(++serial), now: () => 0, send: async m => { if (m.type === 'translateWindow') { sent.push(...m.request.cues); return { segments: segments(m.request.cues) }; } return {}; } });
  session.use([{ id: 'a', start: 0, end: 1, text: 'Hi.' }, { id: 'b', start: 1, end: 2, text: '' }, { id: 'c', start: 2, end: 3, text: 'Bye.' }]);
  session.configure({ provider: 'claude', target: 'zh-CN', enabled: true, concurrency: 1 });
  await session.run({ ...where, position: 0, at: 0 });
  assert.deepEqual(sent.map(c => c.id), ['a', 'c']);
});
test('opened in a pause between lines, the next line due soon is a short batch with the stand-in', async () => {
  const quickAsked = [], sizes = []; let serial = 0;
  const builtin = { close() {}, async quick(list) { quickAsked.push(list.length); } };
  const session = new TranslationSession({ id: () => String(++serial), now: () => 0, builtin, send: async m => { if (m.type === 'translateWindow') { sizes.push(m.request.cues.length); return { segments: segments(m.request.cues) }; } return {}; } });
  // Lines 8 s apart: at 6 s nothing is on screen and the next line starts in 4 s.
  session.use(Array.from({ length: 40 }, (_, i) => ({ id: `g${i}`, text: `Line ${i}`, start: i * 10, end: i * 10 + 2 })));
  session.configure({ provider: 'claude', target: 'zh-CN', enabled: true, concurrency: 1 });
  await session.run({ ...where, position: 6, at: 6 });
  assert.ok(sizes[0] <= 4); assert.equal(quickAsked.length, 1, 'the line due in 4 s is waited on');
});
test('a translator that is behind never goes beyond the requests at once for a line due soon, only for the line on screen', async () => {
  let serial = 0, out = 0, most = 0; const hold = [];
  const session = new TranslationSession({ id: () => String(++serial), now: () => 0, send: m => m.type === 'translateWindow'
    ? (out++, most = Math.max(most, out), new Promise(resolve => hold.push(() => { out--; resolve({ segments: segments(m.request.cues) }); }))) : Promise.resolve({}) });
  const spaced = Array.from({ length: 200 }, (_, i) => ({ id: `s${i}`, text: `Line ${i}`, start: i * 6, end: i * 6 + 2 }));
  session.use(spaced); session.configure({ provider: 'claude', target: 'zh-CN', enabled: true, concurrency: 2 });
  try {
  void session.run({ ...where, position: 0, at: 0 }); await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(most, 2, 'two at once');
  // The viewer moves on to a pause before a line due in 4 s that nobody has: not one request more.
  void session.run({ ...where, position: 200, at: 200 }); await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(most, 2, 'a line due soon waits for a free slot');
  // The viewer seeks to a line on screen: that one goes at once as one request more.
  void session.run({ ...where, position: 601, at: 601 }); await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(most, 3, 'the line on screen goes at once');
  } finally { while (hold.length) hold.shift()(); }
});
test('a network failure right after a rate limit waits and goes on (it once stopped translation for good)', async () => {
  let call = 0;
  const { session, advance } = setup(m => { call++; if (call === 1) throw Object.assign(new Error('Busy'), { code: 'rate_limited', diagnostic: { retryAfter: 2 } }); if (call === 2) throw Object.assign(new Error('Network down'), { code: 'network' }); return { segments: segments(m.request.cues) }; });
  session.configure({ provider: 'google', target: 'zh-CN', enabled: true, concurrency: 2 });
  await session.run(where);
  await session.run(where);
  assert.ok(Number.isFinite(session.retryAt), `retryAt ${session.retryAt}`);
  advance(4000); await session.run(where);
  assert.ok(session.translated > 0, 'translation went on');
});
test('seeks in a row never put more than one request beyond the requests at once', async () => {
  let serial = 0, out = 0, most = 0; const hold = [];
  const session = new TranslationSession({ id: () => String(++serial), now: () => 0, send: m => m.type === 'translateWindow'
    ? (out++, most = Math.max(most, out), new Promise(resolve => hold.push(() => { out--; resolve({ segments: segments(m.request.cues) }); }))) : Promise.resolve({}) });
  session.use(cues); session.configure({ provider: 'claude', target: 'zh-CN', enabled: true, concurrency: 1 });
  try {
    for (const at of [0, 300, 600, 900, 1200]) { void session.run({ ...where, position: at, at }); await new Promise(resolve => setTimeout(resolve, 0)); }
    assert.equal(most, 2);
  } finally { while (hold.length) hold.shift()(); }
});
test('Chrome\'s own translator is tried again every minute for as long as it fails (it costs nothing)', async () => {
  let clock = 0, fails = 0;
  const builtin = { close() {}, translate: async () => { fails++; throw Object.assign(new Error('Chrome’s translator did not answer for 30 s.'), { code: 'builtin_timeout' }); } };
  const session = new TranslationSession({ now: () => clock, builtin, send: async m => m.type === 'translateWindow' ? { segments: [], missing: m.request.cues } : {} });
  session.use(cues); session.configure({ provider: 'builtin', target: 'zh-CN', enabled: true });
  for (let i = 0; i < 8; i++) { await session.run({ ...where, position: 0, at: 0 }); clock += 61000; }
  assert.equal(fails, 8); assert.equal(session.error, '', 'never stops on its own'); assert.match(session.interrupted, /did not answer/);
});
test('a line that Chrome\'s translator hangs on twice stays in English; the rest goes on', async () => {
  let clock = 0; const hang = cues[0].id; let tries = 0;
  const builtin = { close() {}, translate: async list => {
    if (list[0].id === hang) { tries++; throw Object.assign(new Error('Chrome’s translator did not answer for 30 s.'), { code: 'builtin_timeout', cueId: hang }); }
    return list.map(c => ({ sourceIds: [c.id], text: 'T ' + c.text, start: c.start, end: c.end }));
  } };
  const session = new TranslationSession({ now: () => clock, builtin, send: async m => m.type === 'translateWindow' ? { segments: [], missing: m.request.cues } : {} });
  session.use(cues); session.configure({ provider: 'builtin', target: 'zh-CN', enabled: true });
  for (let i = 0; i < 400 && !session.complete; i++) { await session.run({ ...where, position: 0, at: 0 }); clock += 61000; }
  assert.equal(tries, 2); assert.ok(session.skipped.has(hang)); assert.ok(session.complete); assert.equal(session.lines.size, cues.length - 1);
});
