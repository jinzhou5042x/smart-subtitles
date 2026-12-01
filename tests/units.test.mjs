import test from 'node:test';
import assert from 'node:assert/strict';
import '../extension/units.js';
import '../extension/session.js';
const U = globalThis.SubtitleUnits, { TranslationSession, nextWindow } = globalThis.SubtitleSession;
const lines = texts => texts.map((text, i) => ({ id: `c${i}`, text, start: i * 2, end: i * 2 + 1.9 }));
const grouped = texts => U.units(lines(texts)).map(g => g.map(c => c.text));

test('every line is its own unit, even when a sentence runs over several lines', () => {
  assert.deepEqual(grouped(["I don't think we should", 'go there tonight.', 'Why not?']), [["I don't think we should"], ['go there tonight.'], ['Why not?']]);
  assert.deepEqual(grouped(['If you go,', 'I go too.']), [['If you go,'], ['I go too.']]);
  assert.deepEqual(grouped(['I was going to...', '...say that.']), [['I was going to...'], ['...say that.']]);
});

test('a translator gets one item per line and every line gets exactly its own translation', () => {
  const cues = lines(['The nearly $6 billion bank', 'shuttered its stores on Friday.', 'It was the seventh.']);
  const units = U.toUnits(cues);
  assert.deepEqual(units.cues.map(c => [c.id, c.text, c.start, c.end]), [['c0', 'The nearly $6 billion bank', 0, 1.9], ['c1', 'shuttered its stores on Friday.', 2, 3.9], ['c2', 'It was the seventh.', 4, 5.9]]);
  const segments = units.expand([{ text: '这家近60亿美元的银行' }, { text: '周五关闭了所有网点。' }, { text: '这是第七家。' }]);
  assert.deepEqual(segments.map(s => [s.sourceIds[0], s.text, s.start, s.end]), [['c0', '这家近60亿美元的银行', 0, 1.9], ['c1', '周五关闭了所有网点。', 2, 3.9], ['c2', '这是第七家。', 4, 5.9]]);
});

test('batches take the next untranslated lines in order, at most the limit', () => {
  const cues = Array.from({ length: 60 }, (_, i) => ({ id: `c${i}`, text: i % 3 === 2 ? `end ${i}.` : `part ${i}`, start: i * 2, end: i * 2 + 1.9 }));
  const done = new Map(); let next = 0;
  while (done.size < cues.length) {
    const window = nextWindow(cues, done);
    assert.ok(window.length > 0 && window.length <= 12);
    assert.deepEqual(window.map(c => c.id), cues.slice(next, next + window.length).map(c => c.id), 'in track order');
    next += window.length; for (const c of window) done.set(c.id, {});
  }
  assert.deepEqual(nextWindow(cues, new Map(), 1).map(c => c.id), ['c0'], 'a batch of one is one line');
});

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
