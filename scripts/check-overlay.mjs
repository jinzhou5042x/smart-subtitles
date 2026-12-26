// Renders the subtitle overlay (extension/overlay.js) in Chromium with many generated lines and
// checks what the viewer sees: the chosen size unless a line needs more than three rows, then
// only as much smaller as three rows need (not below 70%), never more than three rows above that, the backing never adds a row, a separator bar
// never starts a row, both lines at one size. Screenshots in dist/checks/overlay.
import { chromium } from 'playwright';
import { readFile, mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';

const out = 'dist/checks/overlay';
await mkdir(out, { recursive: true });
const source = await readFile('extension/overlay.js', 'utf8');
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
await page.setContent('<body style="margin:0;background:#223"></body>');
// The overlay's shadow root is closed; open it here so the check can measure.
await page.addScriptTag({ content: source.replace("attachShadow({ mode: 'closed' })", "attachShadow({ mode: 'open' })") });

const words = 'where are you going tonight home we should talk about what happened yesterday at the station I never said that she knows everything about it'.split(' ');
const zh = '你今晚要去哪儿我们应该谈谈昨天在车站发生的事情我从来没说过她什么都知道';
let seed = 7; const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const sentence = n => { const w = Array.from({ length: n }, () => words[Math.floor(random() * words.length)]); w[0] = w[0][0].toUpperCase() + w[0].slice(1); return w.join(' ') + (random() < 0.3 ? '?' : '.'); };
const chinese = n => Array.from({ length: n }, () => zh[Math.floor(random() * zh.length)]).join('') + '。';
const cases = [];
for (let i = 0; i < 240; i++) {
  const kind = i % 4, width = [640, 854, 1280][i % 3];
  const original = kind === 0 ? sentence(3 + Math.floor(random() * 14))
    : kind === 1 ? `- ${sentence(2 + Math.floor(random() * 6))}\n- ${sentence(1 + Math.floor(random() * 6))}`
    : kind === 2 ? `${sentence(3 + Math.floor(random() * 6))}\n${sentence(3 + Math.floor(random() * 6))}`
    : `${sentence(2 + Math.floor(random() * 8))}\n\n${sentence(2 + Math.floor(random() * 8))}`;
  const translated = kind === 3 ? `${chinese(6 + Math.floor(random() * 14))}\n\n${chinese(4 + Math.floor(random() * 14))}` : chinese(6 + Math.floor(random() * 30));
  cases.push({ original, translated, width });
}
// Long enough for more than three rows: these must shrink, and only as far as three rows need.
for (let i = 0; i < 24; i++) cases.push({ original: sentence(30 + Math.floor(random() * 30)), translated: chinese(60 + Math.floor(random() * 60)), width: [640, 854, 1280][i % 3] });
const results = await page.evaluate(cases => cases.map(({ original, translated, width }) => {
  document.querySelectorAll('.box').forEach(b => b.remove());
  const box = document.createElement('div'); box.className = 'box';
  box.style.cssText = `position:absolute;left:0;top:0;width:${width}px;height:${width * 9 / 16}px;background:#456`;
  document.body.append(box);
  const overlay = SubtitleOverlay.createOverlay();
  overlay.draw({ parent: box, rect: box.getBoundingClientRect(), size: 40, lang: 'zh-CN', translated, original, lift: 0 });
  const host = [...box.children].find(e => e.shadowRoot), root = host.shadowRoot;
  const [t, o] = [root.querySelector('.line:not(.original)'), root.querySelector('.line.original')];
  const rows = line => { const css = getComputedStyle(line); return Math.round((line.getBoundingClientRect().height - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom)) / parseFloat(css.lineHeight)); };
  const lineStarts = line => {
    // A bar that starts a row: it sits left of every text piece on its row.
    const bars = [...line.querySelectorAll('.sep')].map(b => b.getBoundingClientRect());
    const range = document.createRange(); range.selectNodeContents(line);
    const pieces = [...range.getClientRects()].filter(r => r.width > 2);
    return bars.some(b => !pieces.some(p => Math.abs((p.top + p.bottom) / 2 - (b.top + b.bottom) / 2) < b.height && p.right <= b.left + 1));
  };
  const free = line => { const w = line.style.width; line.style.width = ''; const r = rows(line); line.style.width = w; return r; };
  const result = { width, original, size: parseFloat(getComputedStyle(host).getPropertyValue('--subtitle-size')),
    rows: [rows(t), rows(o)], free: [free(t), free(o)], barStarts: lineStarts(t) || lineStarts(o),
    sizes: [getComputedStyle(t).fontSize, getComputedStyle(o).fontSize], inside: o.getBoundingClientRect().width <= width + 0.5 && t.getBoundingClientRect().width <= width + 0.5 };
  overlay.remove();
  return result;
}), cases);

let oneRow = 0, shrunk = 0;
for (const r of results) {
  const what = `${r.width}px ${JSON.stringify(r.original)}`;
  assert.deepEqual(r.rows, r.free, `the backing must not add rows: ${what}`);
  assert.equal(r.barStarts, false, `a bar starts a row: ${what}`);
  assert.equal(r.sizes[0], r.sizes[1], `both lines one size: ${what}`);
  assert.ok(r.inside, `wider than the picture: ${what}`);
  assert.ok(r.size >= 40 * (r.width / 640 * 360 / 720) * 0.7 - 0.6, `below the smallest size: ${what}`);
  const full = 40 * (r.width / 640 * 360 / 720), most = Math.max(...r.rows);
  if (r.size < full - 0.6 && r.size > full * 0.7 + 0.6) assert.equal(most, 3, `smaller than three rows need: ${what}`);
  if (r.size > full * 0.7 + 0.6) assert.ok(most <= 3, `more than three rows: ${what}`);
  if (r.size < full - 0.6) shrunk++;
  if (r.rows[1] === 1) oneRow++;
}
// Dashes: speakers lose theirs, numbers and continuing sentences keep theirs.
const rows = await page.evaluate(() => [
  SubtitleOverlay.rows('- Where?\n- Home.'), SubtitleOverlay.rows("It's going to be\n-10 degrees tonight."),
  SubtitleOverlay.rows('I was going to tell her\n—and then he walked in.'), SubtitleOverlay.rows('Wait!\n-'),
  SubtitleOverlay.rows('-- Wait\n-- What?'), SubtitleOverlay.rows('- Where?'),
  SubtitleOverlay.rows('如果我们对此严格，\n无论他走到哪里'), SubtitleOverlay.rows('오늘 밤\n어디 가요?'),
  SubtitleOverlay.rows('>> HEY, YOU SHOULD WRITE\nAN ARTICLE.'), SubtitleOverlay.rows('>> WHERE?\n>> HOME.'),
]);
rows.splice(-2).forEach((got, i) => assert.deepEqual(got, [['HEY, YOU SHOULD WRITE AN ARTICLE.'], ['WHERE?', 'HOME.']][i], '">>" marks a speaker and is never shown'));
rows.splice(-2).forEach((got, i) => assert.deepEqual(got, [['如果我们对此严格，无论他走到哪里'], ['오늘 밤 어디 가요?']][i], 'CJK lines join without a space; Korean keeps it'));
assert.deepEqual(rows, [['Where?', 'Home.'], ["It's going to be -10 degrees tonight."], ['I was going to tell her —and then he walked in.'], ['Wait! -'], ['Wait', 'What?'], ['- Where?']]);
await page.evaluate(() => { document.body.innerHTML = ''; });
const samples = [
  ['你今晚要去哪儿？\n\n回家。', '- Where are you going tonight?\n- Home.'],
  ['如果我们对此严格，无论他走到哪里，他那一年都是四岁。', "If we're being strict about it,\nwherever he went, he was four that year."],
  ['军官1：门关上了！\n\n军官2：留在里面！', 'OFFICER 1: Doors closed!\n\nOFFICER 2: Stay inside!'],
  ['¿Adónde vas esta noche?\n\nA casa.', '- Where are you going tonight?\n- Home.'],
  ['我知道你觉得这不公平，但我们早就说好了，只要有人在车站附近看见他，就马上给我打电话，不管多晚都行，因为这是我们唯一的机会。', "I know you think it's not fair, but we agreed a long time ago that if anybody saw him anywhere near the station, they'd call me right away, no matter how late it was."],
];
for (const [i, [translated, original]] of samples.entries()) {
  await page.evaluate(([translated, original, lang]) => {
    document.body.innerHTML = '';
    const box = document.createElement('div'); box.style.cssText = 'position:absolute;left:0;top:0;width:640px;height:360px;background:#456'; document.body.append(box);
    SubtitleOverlay.createOverlay().draw({ parent: box, rect: box.getBoundingClientRect(), size: 40, lang, translated, original, lift: 0 });
  }, [translated, original, i === 3 ? 'es' : 'zh-CN']);
  await page.screenshot({ path: `${out}/sample-${i + 1}.png`, clip: { x: 0, y: 0, width: 640, height: 360 } });
}
// Colors, no backing, and the translation blurred until the pointer is over the lines.
const looks = await page.evaluate(() => {
  document.body.innerHTML = '';
  const box = document.createElement('div'); box.style.cssText = 'position:absolute;left:0;top:0;width:640px;height:360px'; document.body.append(box);
  const overlay = SubtitleOverlay.createOverlay(), view = { parent: box, rect: box.getBoundingClientRect(), size: 40, lang: 'zh-CN', translated: '你好。', original: 'Hello.', lift: 0 };
  overlay.draw({ ...view, colors: { translation: 'yellow', original: 'gray', background: 'none' }, veil: true });
  const [t, o] = document.querySelector('#smart-subtitles').shadowRoot.querySelectorAll('.line'), css = e => getComputedStyle(e), r = t.getBoundingClientRect(), b = o.getBoundingClientRect();
  return { color: css(t).color, original: css(o).color, background: css(t).backgroundColor, filter: css(t).filter, originalFilter: css(o).filter, gap: [(r.left + r.right) / 2, (r.bottom + b.top) / 2] };
});
assert.equal(looks.color, 'rgb(255, 225, 77)'); assert.equal(looks.original, 'rgb(201, 206, 214)');
assert.equal(looks.background, 'rgba(10, 12, 16, 0)', 'no backing'); assert.match(looks.filter, /blur/); assert.equal(looks.originalFilter, 'none');
// Font, weight and edge: each reaches both lines, an unknown one leaves the default, and another font is measured again.
const types = await page.evaluate(() => {
  const box = document.createElement('div'); box.style.cssText = 'position:absolute;left:0;top:0;width:640px;height:360px'; document.body.append(box);
  const kept = document.querySelector('#smart-subtitles'); kept.id = 'kept';
  const overlay = SubtitleOverlay.createOverlay(),
    host = () => document.querySelector('#smart-subtitles');
  const see = type => { overlay.draw({ parent: box, rect: box.getBoundingClientRect(), size: 40, lang: 'zh-CN', translated: '你好。', original: 'Where are you going tonight?', lift: 0, type }); return [...host().shadowRoot.querySelectorAll('.line')].map(l => { const c = getComputedStyle(l); return { family: c.fontFamily, weight: c.fontWeight, stroke: parseFloat(c.webkitTextStrokeWidth), size: parseFloat(c.fontSize), width: l.getBoundingClientRect().width }; }); };
  const out = [undefined, { font: 'serif', weight: 'bold', edge: 'outline' }, { font: 'wide', weight: 'regular', edge: 'thick' }, { font: 'constructor', weight: 'x', edge: 'y' }].map(see);
  overlay.remove(); box.remove(); kept.id = 'smart-subtitles'; return out;
});
const [plain, serif, wide, unknown] = types;
assert.deepEqual(unknown, plain, 'unknown values are the defaults'); for (const l of plain) { assert.equal(l.weight, '600'); assert.equal(l.stroke, 0); }
for (const l of serif) { assert.match(l.family, /Georgia/); assert.equal(l.weight, '700'); assert.ok(Math.abs(l.stroke / l.size - .11) < .03); }
for (const l of wide) { assert.match(l.family, /Verdana/); assert.equal(l.weight, '400'); assert.ok(l.stroke > serif[0].stroke); }
assert.match(serif[0].family, /SimSun/); assert.notEqual(serif[1].width, plain[1].width);
await page.mouse.move(...looks.gap); await page.waitForTimeout(200);
assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#smart-subtitles').shadowRoot.querySelector('.line')).filter), 'none', 'shown with the pointer between the lines');
await page.mouse.move(5, 5); await page.waitForTimeout(200);
assert.match(await page.evaluate(() => getComputedStyle(document.querySelector('#smart-subtitles').shadowRoot.querySelector('.line')).filter), /blur/, 'blurred again away from them');
// The largest size with long lines: the block stays inside the picture (above it the page or the screen's edge).
const tallest = await page.evaluate(() => {
  document.body.innerHTML = '';
  const box = document.createElement('div'); box.style.cssText = 'position:absolute;left:0;top:0;width:1280px;height:720px'; document.body.append(box);
  const long = 'I know you think it is not fair, but we agreed a long time ago that if anybody saw him anywhere near the station they would call me right away, no matter how late it was.';
  const results = [];
  for (const [lift, notice] of [[0, ''], [120, ''], [120, 'Move your pointer over the video or pause once to sync subtitles']]) {
    SubtitleOverlay.createOverlay().draw({ parent: box, rect: box.getBoundingClientRect(), size: 100, lang: 'zh-CN', translated: '我知道你觉得这不公平，但我们早就说好了，只要有人在车站附近看见他，就马上给我打电话，不管多晚都行，因为这是我们唯一的机会。', original: long, lift, notice });
    const lines = [...document.querySelectorAll('#smart-subtitles')].at(-1).shadowRoot.querySelectorAll('.line'), boxes = [...lines].map(l => l.getBoundingClientRect());
    results.push(Math.min(...boxes.map(r => r.top)));
    document.querySelectorAll('#smart-subtitles').forEach(e => e.remove());
  }
  return results;
});
for (const top of tallest) assert.ok(top >= 0, `the lines go above the picture: top ${top}`);
// Blur on a touch screen (a tap shows it, the tap stays ours), by key (H), and with a still pointer as lines change.
const veil = await page.evaluate(async () => {
  document.body.innerHTML = '';
  const box = document.createElement('div'); box.style.cssText = 'position:absolute;left:0;top:0;width:640px;height:360px'; document.body.append(box);
  let clicks = 0; box.addEventListener('click', () => clicks++);
  const overlay = SubtitleOverlay.createOverlay(), view = { parent: box, rect: box.getBoundingClientRect(), size: 40, lang: 'zh-CN', translated: '你好。', original: 'Hello.', lift: 0, veil: true };
  overlay.draw(view);
  const root = document.querySelector('#smart-subtitles').shadowRoot, line = () => root.querySelector('.line'), blurred = async () => { await new Promise(r => setTimeout(r, 250)); return getComputedStyle(line()).filter !== 'none'; };
  const r = line().getBoundingClientRect(), x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2, out = {};
  const fire = (type, extra = {}) => window.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerId: 7, pointerType: 'touch', isPrimary: true, button: 0, bubbles: true, ...extra }));
  out.start = await blurred();
  fire('pointerdown'); fire('pointerup'); box.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y }));
  out.afterTap = await blurred(); out.clicks = clicks;
  fire('pointerdown'); fire('pointerup'); out.afterSecondTap = await blurred();
  out.keyShown = overlay.toggleShown(); out.afterKey = await blurred(); overlay.toggleShown();
  // A mouse resting where the next line will be: shown when that line is drawn, without moving.
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: 20, pointerType: 'mouse' }));
  out.away = await blurred();
  overlay.draw({ ...view, translated: Array(9).fill('一行').join(String.fromCharCode(10)), original: Array(9).fill('Row').join(String.fromCharCode(10)) });
  const top = root.querySelector('.line').getBoundingClientRect().top;
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: top + 4, pointerType: 'mouse' }));
  overlay.draw({ ...view }); overlay.draw({ ...view, translated: Array(9).fill('一行').join(String.fromCharCode(10)), original: Array(9).fill('Row').join(String.fromCharCode(10)) });
  out.stillPointer = await blurred();
  overlay.draw({ ...view, veil: false }); out.off = await blurred(); out.offKey = overlay.toggleShown();
  return out;
});
assert.deepEqual(veil, { start: true, afterTap: false, clicks: 0, afterSecondTap: true, keyShown: true, afterKey: false, away: true, stillPointer: false, off: false, offKey: null });
await browser.close();
console.log(`Overlay passed: ${results.length} lines at 3 widths, ${oneRow} originals on one row, ${shrunk} made smaller; colors, no backing, the blurred translation by pointer, touch and key, lines inside the picture at the largest size; screenshot in ${out}.`);
