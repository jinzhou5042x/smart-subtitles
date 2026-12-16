import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
const source = await readFile(new URL('../extension/builtin.js', import.meta.url), 'utf8');
const cues = [{ id: 'a', text: 'Hello\nthere', start: 1, end: 2 }];
function harness(Translator) {
  const nodes = [], events = [];
  const element = tag => { const node = { tag, style: {}, append() {}, remove() { this.removed = true; }, attachShadow() { return { append() {} }; } }; nodes.push(node); return node; };
  const scope = { Translator, setInterval: () => 1, clearInterval() {}, setTimeout, clearTimeout, AbortController, AbortSignal, DOMException, Event, navigator: { userActivation: { isActive: false } }, document: { createElement: element, body: { append() {} }, addEventListener() {}, removeEventListener() {} }, dispatchEvent: e => events.push(e.type) };
  vm.runInNewContext(source, scope);
  return { client: new scope.SubtitleBuiltin.BuiltinTranslator(), nodes, events, scope };
}
test('download waits for an actual button; closing invalidates a late language-pack result', async () => {
  let resolve, created = 0, destroyed = 0, signal;
  const h = harness({ availability: async () => 'downloadable', create: options => { created++; signal = options.signal; return new Promise(r => { resolve = r; }); } });
  await assert.rejects(h.client.translate(cues, 'es'), /Click the green button/);
  assert.equal(created, 0);
  h.nodes.find(n => n.tag === 'button').onclick(); assert.equal(created, 1);
  h.client.close(); assert.equal(signal.aborted, true);
  resolve({ destroy() { destroyed++; } }); await new Promise(r => setImmediate(r));
  assert.equal(h.client.instance, null); assert.equal(destroyed, 1); assert.deepEqual(h.events, []);
});
test('changing language during availability cannot create an obsolete translator', async () => {
  let resolve, created = 0;
  const h = harness({ availability: () => new Promise(r => { resolve = r; }), create: () => { created++; } });
  const pending = h.client.translate(cues, 'es'); h.client.close(); resolve('available');
  await assert.rejects(pending, { name: 'AbortError' }); assert.equal(created, 0);
});
test('a prepared translator keeps cue timing and aborts stale output', async () => {
  let translated, destroyed = 0;
  const h = harness({ availability: async () => 'available', create: async () => ({ destroy() { destroyed++; }, translate: async text => { translated = text; return 'Hola'; } }) });
  const result = await h.client.translate(cues, 'es');
  assert.equal(translated, 'Hello there'); assert.equal(result[0].text, 'Hola'); assert.equal(result[0].start, 1);
  const stop = new AbortController(); stop.abort();
  await assert.rejects(h.client.translate(cues, 'es', stop.signal), { name: 'AbortError' });
  h.client.close(); assert.equal(destroyed, 1);
});
test('missing browser support and unsupported languages give an actionable error', async () => {
  for (const api of [undefined, { availability: async () => 'unavailable' }]) {
    await assert.rejects(harness(api).client.translate(cues, 'es'), error => error.needsUser && /another translator/.test(error.message));
  }
});
// Live 2026-12-13: a translator stays tied to the signal it was created with; the creation time limit
// firing 10 s later made every translation fail ("TimeoutError" from the 4th Short on).
const dying = () => {
  let created = 0;
  return { count: () => created, api: { availability: async () => 'available', create: async ({ signal }) => { created++;
    return { destroy() {}, translate: async text => { if (signal.aborted) throw new DOMException('gone', 'TimeoutError'); return `T ${text}`; } }; } } };
};
test('a cancelled request does not break the translator for the next one', async () => {
  const fake = dying(), h = harness(fake.api), stop = new AbortController();
  await h.client.translate(cues, 'es', stop.signal); stop.abort();
  const again = await h.client.translate(cues, 'es', new AbortController().signal);
  assert.equal(again[0].text, 'T Hello there'); assert.equal(fake.count(), 1, 'the same translator, still working');
});
test('the stand-in for a paid translator survives cancelled requests and only uses an installed language', async () => {
  const fake = dying(), h = harness(fake.api), got = [];
  const first = new AbortController();
  await h.client.quick(cues, 'es', first.signal, s => got.push(s.text)); first.abort();
  await h.client.quick(cues, 'es', new AbortController().signal, s => got.push(s.text));
  assert.deepEqual(got, ['T Hello there', 'T Hello there']); assert.equal(h.client.quickNote, 'ok 1');
  const missing = harness({ availability: async () => 'downloadable', create: () => assert.fail('no download for a stand-in') });
  await missing.client.quick(cues, 'es', null, () => assert.fail('nothing shown'));
  assert.equal(missing.client.quickNote, 'language downloadable'); assert.equal(missing.nodes.length, 0, 'no download button');
});
test('a language on disk but "downloadable" on this site is unlocked by the viewer\'s click, never without one or for a new language', async () => {
  let availability = 'downloadable', created = 0;
  const h = harness({ availability: async () => availability, create: async () => { created++; return { destroy() {}, translate: async () => 'Hola' }; } });
  const packs = []; h.client.onPack = target => packs.push(target);
  // Never seen on disk: a click does nothing (that takes the button and a real download).
  h.scope.navigator.userActivation.isActive = true;
  await h.client.unlock('es'); assert.equal(created, 0);
  // Seen available on another site: no click, nothing; a click, unlocked (no button, no download).
  h.client.packs.add('es'); h.scope.navigator.userActivation.isActive = false;
  await h.client.unlock('es'); assert.equal(created, 0);
  h.scope.navigator.userActivation.isActive = true;
  await h.client.unlock('es'); assert.equal(created, 1);
  assert.equal(h.client.quickNote, 'unlocked by a click');
  const shown = []; await h.client.quick(cues, 'es', null, s => shown.push(s.text)); assert.deepEqual(shown, ['Hola']);
  await h.client.unlock('es'); assert.equal(created, 1, 'once');
  // Chrome's own translator waiting for its button goes on after the unlock.
  const w = harness({ availability: async () => availability, create: async () => ({ destroy() {}, translate: async () => 'Hola' }) });
  w.client.packs.add('es');
  await assert.rejects(w.client.translate(cues, 'es'), /Click the green button/);
  w.scope.navigator.userActivation.isActive = true; await w.client.unlock('es');
  assert.deepEqual(w.events, ['smart-subtitles-builtin-ready']);
  assert.equal((await w.client.translate(cues, 'es'))[0].text, 'Hola');
  // Available anywhere: remembered as on disk.
  availability = 'available'; const n = harness({ availability: async () => 'available', create: async () => ({ destroy() {}, translate: async () => 'Hola' }) });
  const noted = []; n.client.onPack = t => noted.push(t);
  await n.client.quick(cues, 'es', null, () => {}); assert.deepEqual(noted, ['es']);
  assert.deepEqual(packs, []);
});
test('a line Chrome does not answer in time gives one plain sentence, not Chrome\'s repeated prefix', async () => {
  const prefix = "Failed to execute 'translate' on 'Translator': ";
  let mode = 'timeout';
  const h = harness({ availability: async () => 'available', create: async () => ({ destroy() {}, translate: async () => {
    if (mode === 'timeout') throw new DOMException(prefix.repeat(4) + 'signal timed out.', 'TimeoutError');
    throw new DOMException(prefix.repeat(2) + 'Other failure.', 'OperationError');
  } }) });
  await assert.rejects(h.client.translate(cues, 'es'), e => e.code === 'builtin_timeout' && /did not answer for 30 s/.test(e.message) && !/Failed to execute/.test(e.message));
  assert.equal(h.client.instance, null, 'a translator that timed out is replaced');
  mode = 'other';
  await assert.rejects(h.client.translate(cues, 'es'), e => e.message === 'Other failure.' && e.name === 'OperationError');
});
