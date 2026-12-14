import test from 'node:test';
import assert from 'node:assert/strict';
import '../extension/probe.js';
const { createProbe } = globalThis.SubtitleProbe;

// A page: elements with children, text nodes, and textContent as a browser computes it.
function element(...children) {
  const node = { nodeType: 1, childNodes: [], parentNode: null, isConnected: true,
    get textContent() { return this.childNodes.map(c => c.nodeType === 3 ? c.nodeValue : c.textContent).join(''); },
    set(...next) { this.childNodes = next.map(c => typeof c === 'string' ? { nodeType: 3, nodeValue: c, parentNode: this } : Object.assign(c, { parentNode: this })); return this; } };
  return node.set(...children);
}
const cues = [{ start: 5.007, end: 6.34, text: 'I find it incumbent\nthat you see' }, { start: 6.373, end: 8.273, text: 'the inside of\na prison cell.' }, { start: 12, end: 13.5, text: 'Because he’s my brother.' }];

test('the player\'s own captions are found by their text and timed against the file', () => {
  // The player draws each line of a subtitle in its own element and replaces them per subtitle.
  const region = element(), body = element(element('Some menu'), element(element(region)));
  const probe = createProbe({ root: () => body });
  const show = text => region.set(...(text ? text.split('\n').map(line => element(line)) : []));
  let now = 0;
  const at = time => probe.sample(time, cues, now += 600);
  at(4); assert.deepEqual(probe.summary(), { measured: 0, searches: 0, found: false }, 'nothing is searched for between subtitles');
  // The player shows the first line 0.05 s after the file's time and keeps it 0.3 s too long.
  at(5.02); assert.equal(probe.summary().found, false, 'its captions are off or not drawn yet');
  show(cues[0].text); at(5.057); assert.equal(probe.summary().found, true);
  // Found only now, so this line's appearance was not seen; measuring starts with the next change.
  show(cues[1].text); at(6.64);
  show(''); at(8.5);
  show(cues[2].text); at(12.1);
  show(''); at(13.9);
  const result = probe.summary();
  assert.equal(result.measured, 3);
  assert.deepEqual(result.last[1], [0.267, 0.227, 3.727], 'second line: appeared 0.267 s late, stayed 0.227 s after its end, then a pause');
  assert.deepEqual(result.last[2], [0.1, 0.4, null]);
  assert.equal(result.beforeAnotherLine.lines, 1); assert.equal(result.beforeAPause.lines, 2);
  assert.equal(result.beforeAPause.disappears, 0.227);
});

test('other text on the page is not taken for captions, and a removed caption region is found again', () => {
  const region = element(), holder = element(region), body = element(element('I find it'), holder);
  const probe = createProbe({ root: () => body, limit: 2 });
  let now = 0; const at = time => probe.sample(time, cues, now += 600);
  at(5.1); assert.equal(probe.summary().found, false, 'a part of the line elsewhere on the page is not the caption');
  region.set(element('I find it incumbent'), element('that you see')); at(5.2); assert.equal(probe.summary().found, true);
  region.isConnected = false; holder.isConnected = false;
  const again = element(element('the inside of'), element('a prison cell.')); body.set(element('I find it'), element(again));
  at(6.4); at(6.5); assert.equal(probe.summary().found, true, 'the player replaced its caption element');
  again.set(); at(8.4); again.set(element('Because he’s my brother.')); at(12.05); again.set(); at(13.6); again.set(element('x')); at(14);
  assert.equal(probe.summary().measured, 2, 'it stops at its limit');
});

const { createHealth } = globalThis.SubtitleProbe;
// Plays from `from` for `seconds`, reading the clock every 0.15 s; `title` maps the element's time.
function play(health, { from = 0, seconds = 60, title = t => t, start = 0, length = 3000 } = {}) {
  for (let s = 0; s <= seconds; s += 0.15) health.sample({ media: from + s, title: title(from + s), playing: true, now: start + s * 1000, length });
  return start + seconds * 1000;
}

test('a clock that moves with the element is healthy', () => {
  const health = createHealth();
  play(health, { title: t => t - 43.126 });
  const report = health.report({ measured: 0 });
  assert.equal(report.ok, true); assert.ok(report.stretches >= 2, 'the minute was measured');
});

test('a clock that gains on the element is reported as drift', () => {
  const health = createHealth();
  play(health, { title: t => t * 1.05 });
  const report = health.report();
  assert.deepEqual(report.issues, ['drift']); assert.ok(report.drifts.every(d => d > 0.9 && d < 1.1), report.drifts.join());
});

test('seeks, pauses and ads start a stretch again instead of counting as drift', () => {
  const health = createHealth();
  let now = play(health, { seconds: 15 });
  // A seek 600 s ahead: the title follows, the element jumped.
  now = play(health, { from: 615, seconds: 15, start: now });
  // An ad of 30 s: the title is unknown meanwhile, then the element is 30 s further and the title not.
  for (let s = 0; s <= 30; s += 0.15) health.sample({ media: 630 + s, title: NaN, playing: true, now: now + s * 1000 });
  now += 30000;
  now = play(health, { from: 660, seconds: 25, title: t => t - 30, start: now });
  // A pause of a minute: the element does not move, the wall clock does.
  health.sample({ media: 685, title: 655, playing: false, now: now + 60000 });
  play(health, { from: 685, seconds: 25, title: t => t - 30, start: now + 60000 });
  assert.equal(health.report().ok, true, JSON.stringify(health.report()));
});

test('a clock past the end of the title and captions out of step with the player are reported', () => {
  const health = createHealth();
  play(health, { from: 2500, seconds: 5, title: t => t + 600, length: 2700 });
  assert.deepEqual(health.report().issues, ['past-end']);
  const fine = createHealth();
  assert.deepEqual(fine.report({ measured: 8, all: { appears: 0.1 } }).issues, []);
  assert.deepEqual(fine.report({ measured: 3, all: { appears: 2 } }).issues, [], 'too few lines to tell');
  assert.deepEqual(fine.report({ measured: 8, all: { appears: -1.4 } }).issues, ['player']);
});

test('a clock that jumps while the element plays on is reported at once', () => {
  const health = createHealth();
  // Two seconds after the timeline was replaced: the title 49 s back, the element 2 s further.
  const now = play(health, { from: 3120, seconds: 3, title: t => t - 404 });
  play(health, { from: 3123.15, seconds: 2, title: t => t - 453, start: now + 150 });
  assert.deepEqual(health.report().issues, ['drift']); assert.ok(health.report().drifts[0] < -48, health.report().drifts.join());
});
