// Stress: the translation queue under random tracks, settings, translator failures and viewer moves,
// seeded so a failure is repeated exactly (the seed is in the message). Invariants after every step:
// never more requests at once than allowed (plus the one for the line on screen), no line asked twice
// at the same time, no empty or foreign line sent, no line of an old track accepted, bounded retries;
// and once the translator works again, everything near the viewer is translated (recovery).
import test from 'node:test';
import assert from 'node:assert/strict';
import '../extension/session.js';
const { TranslationSession } = globalThis.SubtitleSession;

function random(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const flush = async (n = 3) => { for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve)); };

function track(rand, name) {
  const count = 5 + Math.floor(rand() * 300), cues = []; let t = rand() * 30;
  for (let i = 0; i < count; i++) {
    const length = 0.4 + rand() * 6;
    // Some lines overlap the next, some leave long pauses, a few are empty (a sound label taken out).
    const text = rand() < 0.03 ? (rand() < 0.5 ? '' : '   ') : `${name} line ${i}`;
    cues.push({ id: `${name}-${i}`, text, start: t, end: t + length });
    t += rand() < 0.1 ? length * rand() : length + (rand() < 0.15 ? 5 + rand() * 40 : rand() * 1.5);
  }
  return cues;
}

// Closes the scenario that ran last: a request left out by a failed assertion keeps its heartbeat timer, and
// the test process then never ends.
let close = () => {};

async function scenario(seed) {
  const rand = random(seed), pick = list => list[Math.floor(rand() * list.length)];
  let clock = 0, serial = 0, cues = track(rand, `t${seed}a`), generation = 0, mode = 'mixed';
  const concurrency = 1 + Math.floor(rand() * 8), provider = pick(['claude', 'google', 'openai']);
  const pending = [], asked = new Map(), inFlight = new Set();
  let out = 0, most = 0, broken = null;
  // An assertion that fails in here would pass for a translator failure (the session catches it and tries
  // again), so it is kept and thrown after the step.
  const checked = answer => m => { try { return answer(m); } catch (e) { broken ||= e; throw e; } };
  const session = new TranslationSession({ id: () => String(++serial), now: () => clock, send: checked(m => {
    // The background aborts every request of a cancelled epoch.
    if (m.type === 'cancel') { for (const job of pending.filter(job => job.epoch === m.epoch)) { pending.splice(pending.indexOf(job), 1); job(true); } return Promise.resolve({}); }
    if (m.type !== 'translateWindow') return Promise.resolve({});
    const ids = m.request.cues.map(c => c.id), mine = generation, valid = new Set(cues.map(c => c.id));
    // Sent: lines with text, of the current track, at most 12, none already out.
    assert.ok(ids.length >= 1 && ids.length <= 12, `seed ${seed}: batch of ${ids.length}`);
    for (const cue of m.request.cues) {
      assert.ok(cue.text.trim(), `seed ${seed}: empty line sent`);
      assert.ok(valid.has(cue.id), `seed ${seed}: a line of another track sent`);
      assert.ok(!inFlight.has(cue.id), `seed ${seed}: ${cue.id} asked twice at once`);
      asked.set(cue.id, (asked.get(cue.id) || 0) + 1);
    }
    ids.forEach(id => inFlight.add(id)); out++; most = Math.max(most, out);
    return new Promise((resolve, reject) => pending.push(Object.assign(cancelled => {
      out--; ids.forEach(id => inFlight.delete(id));
      if (cancelled) return reject(Object.assign(new Error('Cancelled'), { code: 'cancelled' }));
      const roll = rand();
      if (mode === 'ok' || roll < 0.55 || mine !== generation) return resolve({ segments: m.request.cues.map(c => ({ sourceIds: [c.id], text: `T ${c.text}`, start: c.start, end: c.end })) });
      if (roll < 0.7) return reject(Object.assign(new Error('Network down'), { code: 'network' }));
      if (roll < 0.8) return reject(Object.assign(new Error('Busy'), { code: 'rate_limited', diagnostic: { retryAfter: 1 + Math.floor(rand() * 5) } }));
      if (roll < 0.9) return reject(Object.assign(new Error('The translator’s reply did not match the subtitle lines.'), { code: 'subtitle_response_invalid', diagnostic: { reason: 'count' } }));
      if (roll < 0.95) return reject(Object.assign(new Error('Cancelled'), { code: 'cancelled' }));
      return reject(new Error('Server error 500'));
    }, { epoch: m.request.epoch })));
  }) });
  close = () => { session.reset(); while (pending.length) pending.shift()(true); };
  session.use(cues); session.configure({ provider, target: 'zh-CN', enabled: true, concurrency });
  let at = rand() < 0.3 ? NaN : rand() * (cues.at(-1).end || 1), position = at;
  for (let step = 0; step < 160; step++) {
    const action = rand();
    if (action < 0.35) void session.run({ session: 'v', title: '', position, at, linger: rand() < 0.5 ? 0 : 0.7 });
    else if (action < 0.65) { for (let n = 1 + Math.floor(rand() * 3); n-- && pending.length;) pending.splice(Math.floor(rand() * pending.length), 1)[0](); }
    else if (action < 0.8) { clock += Math.floor(rand() * 20000); if (Number.isFinite(at)) { at += rand() * 10; position = Math.max(position, at); } }
    else if (action < 0.88) { at = rand() * (cues.at(-1).end || 1); position = Math.max(Number.isFinite(position) ? position : 0, at); }
    else if (action < 0.91) { at = NaN; }
    else if (action < 0.94 && session.error) session.retry();
    else if (action < 0.96) { generation++; cues = track(rand, `t${seed}g${generation}`); session.use(cues); }
    await flush();
    if (broken) throw broken;
    // At most the requests at once, plus one for the line on screen after a seek.
    assert.ok(out <= concurrency + 1, `seed ${seed}: ${out} requests out with ${concurrency} allowed`);
    const valid = new Set(cues.map(c => c.id));
    for (const id of session.lines.keys()) assert.ok(valid.has(id), `seed ${seed}: a line of an old track was accepted`);
  }
  // Recovery: the translator works again; the viewer retries once if it stopped. Everything from 3 minutes
  // before the viewer to 10 minutes after is then translated or, for a line the model never answered, skipped.
  mode = 'ok'; if (!Number.isFinite(at)) at = position = 0;
  for (let round = 0; round < 400; round++) {
    if (session.error) session.retry();
    void session.run({ session: 'v', title: '', position, at });
    while (pending.length) pending.shift()();
    await flush(); clock += 61000;
    if (broken) throw broken;
    const wanted = cues.filter(c => c.text.trim() && c.end > at - 180 && c.start <= Math.max(position, at) + 600);
    if (!pending.length && wanted.every(c => session.lines.has(c.id) || session.skipped.has(c.id))) break;
  }
  const wanted = cues.filter(c => c.text.trim() && c.end > at - 180 && c.start <= Math.max(position, at) + 600);
  const missing = wanted.filter(c => !session.lines.has(c.id) && !session.skipped.has(c.id));
  assert.equal(missing.length, 0, `seed ${seed}: ${missing.length} of ${wanted.length} lines near the viewer never translated (error: ${session.error})`);
  assert.equal(session.error, '', `seed ${seed}: still stopped after recovery`);
  // Bounded: no line was paid for without end.
  for (const [id, times] of asked) assert.ok(times <= 40, `seed ${seed}: ${id} asked ${times} times`);
  return { most, requests: serial };
}

test('the translation queue keeps its limits and recovers, over 300 random scenarios', async t => {
  t.after(() => close());
  let requests = 0;
  for (let seed = 1; seed <= 300; seed++) requests += (await scenario(seed)).requests;
  assert.ok(requests > 1000, `the scenarios sent ${requests} requests`);
});
