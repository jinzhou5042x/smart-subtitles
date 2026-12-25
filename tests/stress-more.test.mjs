// More stress for the translation queue (see stress.test.mjs): thousands of seeded scenarios with a wider mix
// of what happens live: Chrome's own translator (the background answers with `missing`, the page translates
// them and saves them), paid stand-ins (`quick`), failures the viewer must fix (needsUser, then Retry),
// settings changes (requests at once, translator, language, off and on), quiet cancels, replies that come
// back after the track changed, Chinese tracks, the place unknown (ads) and seeks.
// FUZZ_ITERATIONS=20000 npm test runs more of them (default 2000, ~10 s).
import test from 'node:test';
import assert from 'node:assert/strict';
import '../extension/session.js';
const { TranslationSession } = globalThis.SubtitleSession;
const SCENARIOS = Number(process.env.FUZZ_ITERATIONS) || 2000;

function random(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const flush = async (n = 3) => { for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve)); };

function track(rand, name) {
  const count = 1 + Math.floor(rand() * (rand() < 0.1 ? 1500 : 200)), cues = []; let t = rand() * 30;
  for (let i = 0; i < count; i++) {
    const length = 0.2 + rand() * 6;
    const text = rand() < 0.03 ? (rand() < 0.5 ? '' : ' \n ') : `${name} line ${i}`;
    cues.push({ id: `${name}-${i}`, text, start: t, end: t + length });
    // Overlaps, lines starting together, long pauses.
    const step = rand();
    t += step < 0.05 ? 0 : step < 0.15 ? length * rand() : length + (rand() < 0.15 ? 5 + rand() * 400 : rand() * 1.5);
  }
  return cues;
}

const failure = (message, extra = {}) => Object.assign(new Error(message), extra);

// Closes the scenario that ran last: a request left out by a failed assertion keeps its heartbeat timer, and
// the test process then never ends.
let close = () => {};

async function scenario(seed) {
  const rand = random(seed), pick = list => list[Math.floor(rand() * list.length)];
  let clock = 1e6, serial = 0, generation = 0, mode = 'mixed', cues = track(rand, `s${seed}a`);
  let provider = pick(['claude', 'openai', 'google', 'builtin', 'builtin']), target = 'zh-CN', concurrency = 1 + Math.floor(rand() * 8);
  const pending = [], asked = new Map(), inFlight = new Set();
  let out = 0, session, broken = null;
  // An assertion that fails in here would pass for a translator failure (the session catches it and tries
  // again), so it is kept and thrown after the step.
  const checked = answer => m => { try { return answer(m); } catch (e) { broken ||= e; throw e; } };
  const valid = () => new Set(session.cues.map(c => c.id));
  // Chrome's translator, in the page: answers, fails (e.g. a language pack missing) or is cancelled.
  const builtin = {
    quickNote: '',
    async translate(list, language, signal) {
      await flush(1 + Math.floor(rand() * 3));
      if (signal?.aborted) throw failure('Cancelled', { code: 'cancelled' });
      if (mode !== 'ok' && rand() < 0.15) throw failure('The translator timed out', { code: 'builtin_timeout', ...(rand() < 0.5 ? { cueId: list[0].id } : {}) });
      return list.map(c => ({ sourceIds: [c.id], text: `B ${c.text}`, start: c.start, end: c.end }));
    },
    async quick(list, language, signal, each) { await flush(1); if (!signal.aborted && rand() < 0.7) for (const c of list) each({ sourceIds: [c.id], text: `Q ${c.text}`, start: c.start, end: c.end, quick: true }); },
  };
  session = new TranslationSession({ builtin, id: () => String(++serial), now: () => clock, send: checked(m => {
    if (m.type === 'cancel') { for (const job of pending.filter(job => job.epoch === m.epoch)) { pending.splice(pending.indexOf(job), 1); job(true); } return Promise.resolve({}); }
    if (m.type === 'saveBuiltin') return Promise.resolve({});
    if (m.type !== 'translateWindow') return Promise.resolve({});
    const ids = m.request.cues.map(c => c.id), mine = generation, ok = valid();
    assert.ok(ids.length >= 1 && ids.length <= 12, `seed ${seed}: batch of ${ids.length}`);
    assert.equal(new Set(ids).size, ids.length, `seed ${seed}: a line twice in one batch`);
    for (const cue of m.request.cues) {
      assert.ok(cue.text.trim(), `seed ${seed}: empty line sent`);
      assert.ok(ok.has(cue.id), `seed ${seed}: a line of another track sent`);
      assert.ok(!inFlight.has(cue.id), `seed ${seed}: ${cue.id} asked twice at once`);
      // Paid for once: a line already translated is never asked again.
      assert.ok(!session.lines.has(cue.id), `seed ${seed}: ${cue.id} asked though translated`);
      asked.set(cue.id, (asked.get(cue.id) || 0) + 1);
    }
    assert.equal(m.provider, session.selection.provider, `seed ${seed}: sent with another translator`);
    assert.equal(m.request.source ?? 'en', session.source ?? 'en', `seed ${seed}: wrong source language`);
    for (const c of m.request.context) assert.ok(!ids.includes(c.id), `seed ${seed}: a requested line also sent as context`);
    // At most the requests at once (Chrome's own: one), plus one for the line on screen after a seek.
    const current = pending.filter(job => job.epoch === m.request.epoch).length + 1;
    assert.ok(current <= (m.provider === 'builtin' ? 1 : session.selection.concurrency) + 1, `seed ${seed}: ${current} requests out with ${session.selection.concurrency} allowed (${m.provider})`);
    ids.forEach(id => inFlight.add(id)); out++;
    return new Promise((resolve, reject) => pending.push(Object.assign(cancelled => {
      out--; ids.forEach(id => inFlight.delete(id));
      if (cancelled) return reject(failure('Cancelled', { code: 'cancelled' }));
      const answer = () => {
        const segments = m.request.cues.map(c => ({ sourceIds: [c.id], text: `T ${c.text}`, start: c.start, end: c.end }));
        if (m.provider !== 'builtin') return resolve({ segments });
        // Chrome's own: some lines from the cache, the rest for the page to translate.
        const cut = Math.floor(rand() * (segments.length + 1));
        return resolve({ segments: segments.slice(0, cut), missing: m.request.cues.slice(cut) });
      };
      const roll = rand();
      if (mode === 'ok' || roll < 0.5 || mine !== generation) return answer();
      if (roll < 0.62) return reject(failure('Network down', { code: 'network' }));
      if (roll < 0.72) return reject(failure('Busy', { code: 'rate_limited', diagnostic: { retryAfter: rand() < 0.3 ? 0 : 1 + Math.floor(rand() * 120) } }));
      if (roll < 0.82) return reject(failure('The translator’s reply did not match the subtitle lines.', { code: 'subtitle_response_invalid', diagnostic: { reason: 'count' } }));
      if (roll < 0.86) return reject(failure('Cancelled', { code: rand() < 0.5 ? 'cancelled' : 'settings_changed' }));
      if (roll < 0.9) return reject(failure('Key needed', { needsUser: true, code: 'key' }));
      return reject(failure('Server error 500'));
    }, { epoch: m.request.epoch })));
  }) });
  close = () => { session.reset(); while (pending.length) pending.shift()(true); };
  const zh = rand() < 0.2;
  session.use(cues, zh ? 'zh' : 'en');
  session.configure({ provider, target, enabled: true, concurrency });
  let at = rand() < 0.3 ? NaN : rand() * (cues.at(-1).end || 1), position = at;
  for (let step = 0; step < 200; step++) {
    const action = rand();
    if (action < 0.3) void session.run({ session: 'v', title: '', position, at, linger: rand() < 0.5 ? 0 : 0.7 });
    else if (action < 0.55) { for (let n = 1 + Math.floor(rand() * 4); n-- && pending.length;) pending.splice(Math.floor(rand() * pending.length), 1)[0](); }
    else if (action < 0.7) { clock += Math.floor(rand() * 30000); if (Number.isFinite(at)) { at += rand() * 10; position = Math.max(position, at); } }
    else if (action < 0.78) { at = rand() * ((cues.at(-1)?.end || 1) + 60) - 30; position = Math.max(Number.isFinite(position) ? position : 0, at); }
    else if (action < 0.8) at = NaN;
    else if (action < 0.84 && session.error) session.retry();
    else if (action < 0.87) { concurrency = 1 + Math.floor(rand() * 8); session.configure({ provider, target, enabled: true, concurrency }); }
    else if (action < 0.89) { provider = pick(['claude', 'openai', 'google', 'builtin']); generation++; session.configure({ provider, target, enabled: true, concurrency }); }
    else if (action < 0.9) { target = pick(['zh-CN', 'ja', 'es', 'en']); generation++; session.configure({ provider, target, enabled: true, concurrency }); }
    else if (action < 0.91) { generation++; session.configure({ provider, target, enabled: false, concurrency }); session.configure({ provider, target, enabled: true, concurrency }); }
    else if (action < 0.94) { generation++; cues = track(rand, `s${seed}g${generation}`); session.use(cues, rand() < 0.2 ? 'zh' : 'en'); }
    else if (action < 0.95) { generation++; session.reset(); session.use(cues, session.source); }
    await flush();
    if (broken) throw broken;
    assert.ok(session.running >= 0, `seed ${seed}: running ${session.running}`);
    const ok = valid();
    for (const id of session.lines.keys()) assert.ok(ok.has(id), `seed ${seed}: a line of an old track was accepted`);
    for (const id of session.quick.keys()) assert.ok(ok.has(id), `seed ${seed}: a stand-in of an old track kept`);
  }
  // Recovery, as in stress.test.mjs: the translator works again and the viewer presses Retry once it stopped.
  mode = 'ok'; if (!Number.isFinite(at)) at = position = 0;
  const near = () => session.cues.filter(c => c.end > at - 180 && c.start <= Math.max(position, at) + 600);
  for (let round = 0; round < 600; round++) {
    if (session.error) session.retry();
    void session.run({ session: 'v', title: '', position, at });
    while (pending.length) pending.shift()();
    await flush(6); clock += 121000;
    if (broken) throw broken;
    if (!pending.length && !session.running && near().every(c => session.lines.has(c.id) || session.skipped.has(c.id))) break;
  }
  const missing = near().filter(c => !session.lines.has(c.id) && !session.skipped.has(c.id));
  assert.equal(missing.length, 0, `seed ${seed}: ${missing.length} of ${near().length} lines near the viewer never translated (error: ${session.error}, running ${session.running}, held ${session.held})`);
  assert.equal(session.error, '', `seed ${seed}: still stopped after recovery`);
  for (const [id, times] of asked) assert.ok(times <= 40, `seed ${seed}: ${id} asked ${times} times`);
  return serial;
}

test(`the translation queue keeps its limits and recovers, over ${SCENARIOS} wider scenarios`, async t => {
  t.after(() => close());
  let requests = 0;
  for (let seed = 1; seed <= SCENARIOS; seed++) requests += await scenario(seed * 7919);
  assert.ok(requests > SCENARIOS, `the scenarios sent ${requests} requests`);
});
