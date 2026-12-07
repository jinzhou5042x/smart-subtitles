import test from 'node:test';
import assert from 'node:assert/strict';
import '../extension/session.js';
const { TranslationSession, nextWindow } = globalThis.SubtitleSession;
const cues = Array.from({ length: 600 }, (_, i) => ({ id: `c${i}`, text: `Line ${i}`, start: i * 3, end: i * 3 + 2.9 }));
const segments = cues => cues.map(c => ({ sourceIds: [c.id], text: `Translated ${c.text}`, start: c.start, end: c.end }));
// position: how far the viewer has watched; far enough here for the ahead limit not to apply.
const where = { session: 'video-one', title: 'Test', position: 1e6 };
function setup(handler) { const asked = []; let serial = 0, clock = 0; const session = new TranslationSession({ id: () => String(++serial), now: () => clock, send: async m => { asked.push(m); if (['cancel', 'ping'].includes(m.type)) return {}; return handler(m); } }); session.use(cues); session.configure({ provider: 'google', target: 'zh-CN', enabled: true }); return { session, asked, advance: (ms = 1000) => { clock += ms; } }; }
test('opening a video at 15 minutes still starts translation at the first cue', async () => {
 const { session, asked } = setup(m => ({ segments: segments(m.request.cues) }));
 await session.run({ ...where, time: 900 });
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
  const cues = Array.from({ length: 48 }, (_, i) => ({ id: `c${i}`, text: `Sentence ${i}.`, start: i * 2, end: i * 2 + 1.9 }));
  let clock = 0, serial = 0; const sizes = [];
  const session = new TranslationSession({ id: () => String(++serial), now: () => clock, send: async m => {
    if (m.type !== 'translateWindow') return {};
    sizes.push(m.request.cues.length);
    // The model drops a line from any batch of more than three sentences, until it has done one.
    if (m.request.cues.length > 3 && sizes.length < 4) throw Object.assign(new Error('The translator returned an incomplete subtitle window (expected 12 lines, received 11).'), { code: 'subtitle_response_invalid', diagnostic: { reason: 'count_mismatch' } });
    return { segments: m.request.cues.map(c => ({ sourceIds: [c.id], text: 'ok', start: c.start, end: c.end })) };
  } });
  session.use(cues); session.configure({ provider: 'claude', target: 'zh-CN', enabled: true });
  for (let i = 0; i < 20 && !session.complete; i++) { await session.run({ session: 'v', title: '' }); clock += 300; }
  assert.equal(session.complete, true);
  assert.deepEqual(sizes.slice(0, 4), [12, 6, 3, 6], 'halved without waiting, then doubled after a success');
  assert.equal(session.error, ''); assert.equal(session.attempts, 0, 'shrinking is not counted as a failed attempt');
  assert.ok(sizes.slice(4).every(n => n <= 12) && sizes.includes(12), 'back to full batches');
});

test('one sentence still in the wrong shape follows the bounded retries and then waits for the viewer', async () => {
  let clock = 0, serial = 0, calls = 0;
  const session = new TranslationSession({ id: () => String(++serial), now: () => clock, send: async m => {
    if (m.type !== 'translateWindow') return {};
    calls++; throw Object.assign(new Error('The model returned invalid JSON.'), { code: 'subtitle_response_invalid', diagnostic: { reason: 'invalid_json' } });
  } });
  session.use(lines(['Only one sentence here.'])); session.configure({ provider: 'claude', target: 'zh-CN', enabled: true });
  for (let i = 0; i < 10; i++) { await session.run({ session: 'v', title: '' }); clock += 70000; }
  assert.equal(calls, 4, 'first try plus three timed retries, never unbounded'); assert.match(session.error, /invalid JSON/);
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

test('a paid translator stays 10 minutes ahead of the viewer, in order, and goes on as they watch', async () => {
  const { session, asked, advance } = setup(m => ({ segments: segments(m.request.cues) }));
  for (let i = 0; i < 100; i++) { await session.run({ ...where, position: 30 }); advance(); }
  const first = asked.filter(m => m.type === 'translateWindow').flatMap(m => m.request.cues);
  assert.equal(session.ahead, true); assert.equal(session.complete, false);
  assert.ok(first.at(-1).start <= 30 + 600 + 30 && first.at(-1).start > 600, `stopped near 10 minutes ahead (${first.at(-1).start})`);
  for (let i = 0; i < 100 && !session.complete; i++) { await session.run({ ...where, position: 1800 }); advance(); }
  assert.equal(session.complete, true);
  assert.deepEqual(asked.filter(m => m.type === 'translateWindow').flatMap(m => m.request.cues.map(c => c.id)), cues.map(c => c.id), 'each line once, in order');
});

test('the browser translator is not held back: it costs nothing', () => {
  const session = new TranslationSession({ now: () => 0, builtin: { close() {}, translate: async () => [] }, send: async () => ({ segments: [], missing: [] }) });
  session.use(cues); session.configure({ provider: 'builtin', target: 'zh-CN', enabled: true });
  void session.run({ ...where, position: 0 }); assert.equal(session.ahead, false);
});
