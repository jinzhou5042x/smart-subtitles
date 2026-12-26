// Layout check for the extension's own pages: renders the popup and settings in light and dark,
// wide and narrow, with every optional element shown, and reports text that overlaps other text,
// overflows its box or is cut off. Screenshots go to dist/checks/layout/.
// Run after `npm run build`: node scripts/check-layout.mjs
import { chromium } from 'playwright';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extension = path.join(root, 'dist/extension'), out = path.join(root, 'dist/checks/layout');
await mkdir(out, { recursive: true });
const context = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
const id = new URL(worker.url()).hostname;

// Every leaf with text, and every control, compared with every other: overlapping boxes, text wider
// than its box, and boxes outside the page.
const inspect = () => {
  const visible = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && !e.closest('[hidden]') && !e.closest('details:not([open]) > :not(summary)'); };
  const name = e => `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}${e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\s+/).join('.') : ''} "${(e.textContent || e.value || '').trim().slice(0, 30)}"`;
  const items = [...document.querySelectorAll('button,a,label,input,select,output,kbd,span,p,h1,h2,h3,strong,small,em,b')].filter(e => visible(e) && (e.matches('button,a,input,select,output') || [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())));
  const problems = [];
  for (const e of items) {
    if (e.matches('input[type=range],input[type=checkbox]')) continue;
    // The text's own width, measured: a button's label can spill out of a box too narrow for it.
    const range = document.createRange(); range.selectNodeContents(e);
    const text = range.getBoundingClientRect(), box = e.getBoundingClientRect();
    if (!e.matches('select,input') && text.width > 0 && (text.left < box.left - 1 || text.right > box.right + 1)) problems.push(`text outside its box: ${name(e)} (${Math.round(text.width)} > ${Math.round(box.width)})`);
    if (e.scrollWidth > e.clientWidth + 1 && !e.matches('select,input')) problems.push(`overflows: ${name(e)} (${e.scrollWidth} > ${e.clientWidth})`);
    // Text clamped to a number of rows: its end must not be cut off.
    if (getComputedStyle(e).webkitLineClamp !== 'none' && e.scrollHeight > e.clientHeight + 1) problems.push(`cut off: ${name(e)} (${e.scrollHeight} > ${e.clientHeight})`);
    const r = e.getBoundingClientRect();
    // The narrow page's section strip scrolls sideways by itself.
    if (!e.closest('nav') && r.right > document.documentElement.clientWidth + 1) problems.push(`off the page: ${name(e)}`);
  }
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
    const a = items[i], b = items[j];
    if (a.contains(b) || b.contains(a)) continue;
    // The strip of sections stays over the page while it scrolls.
    if ([a, b].some(e => { return [e.closest('nav'), e.closest('.top')].some(bar => bar && getComputedStyle(bar).position === 'sticky'); })) continue;
    // A floating note (the popup's message) lies over the page on purpose.
    if (getComputedStyle(a).position === 'fixed' || getComputedStyle(b).position === 'fixed') continue;
    // Inline text of one paragraph wraps around its other inline parts: compare line boxes.
    const inline = e => getComputedStyle(e).display === 'inline';
    if (inline(a) && inline(b)) {
      const hit = [...a.getClientRects()].some(p => [...b.getClientRects()].some(q => Math.min(p.right, q.right) - Math.max(p.left, q.left) > 2 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 2));
      if (hit) problems.push(`overlap: ${name(a)} × ${name(b)}`);
      continue;
    }
    const p = a.getBoundingClientRect(), q = b.getBoundingClientRect();
    const x = Math.min(p.right, q.right) - Math.max(p.left, q.left), y = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
    if (x > 2 && y > 2) problems.push(`overlap: ${name(a)} × ${name(b)}`);
  }
  return [...new Set(problems)];
};

const report = [];
// LAYOUT_FONT=Verdana: a wider font, about as wide as the one on Linux.
async function check(page, label) {
  if (process.env.LAYOUT_FONT) await page.evaluate(font => { document.documentElement.style.fontFamily = font; }, process.env.LAYOUT_FONT);
  const problems = await page.evaluate(inspect);
  await page.screenshot({ path: path.join(out, `${label}.png`), fullPage: true });
  report.push([label, problems]);
}

// Two pages at a time (light and dark), each with its own window size.
for (const width of [1920, 1400, 1100, 900, 420, 320]) await Promise.all(['light', 'dark'].map(async scheme => {
  const page = await context.newPage();
  await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
  await page.setViewportSize({ width, height: 900 });
  // With the welcome shown, as on a first install.
  await page.goto(`chrome-extension://${id}/settings.html#welcome`); await page.waitForTimeout(600);
  await check(page, `settings-${scheme}-${width}`);
  // The model chart, with made-up numbers: only its layout is looked at here.
  await page.evaluate(async () => {
    const { renderBenchmark } = await import('./benchmark.js'), { PROVIDERS } = await import('./translators.js');
    const models = Object.entries(PROVIDERS).flatMap(([provider, p]) => (p.models || []).map(([model]) => ({ provider, model }))).map((m, i) => ({ ...m, score: 71 + (i * 37) % 23 + i / 10, usd: 0.015 * 1.42 ** ((i * 7) % 15) }));
    const section = document.getElementById('benchmark'); section.hidden = false;
    renderBenchmark(section, { date: 'SAMPLE', pair: 'English to Chinese', lines: 300, judges: ['Judge A', 'Judge B'], models }, { using: { provider: 'claude', model: 'claude-opus-5-5' } });
    section.querySelector('details').open = true;
  });
  await check(page, `settings-${scheme}-${width}-chart`);
  await page.evaluate(() => { document.getElementById('benchmark').hidden = true; });
  // Each translator opened in turn: only one may be open, and each detail must lay out.
  const rows = await page.locator('[data-provider]').all();
  for (const [n, row] of rows.entries()) {
    await row.click(); await page.waitForTimeout(150);
    const open = await page.locator('[aria-expanded=true]').count();
    if (open > 1) report.push([`settings-${scheme}-${width}`, [`${open} entries open at once after opening entry ${n}`]]);
    // Show every optional piece of the detail, as a saved key, errors and hints would.
    await page.evaluate(() => {
      const d = document.getElementById('detail'); if (!d) return;
      for (const e of d.querySelectorAll('[hidden]')) if (!e.matches('#chatgpt,#cloud') || e.id) e.hidden = false;
      const mask = document.getElementById('keyMask'); if (mask) mask.textContent = '•••• nQAA';
    });
    await check(page, `settings-${scheme}-${width}-${await row.getAttribute('data-provider')}`);
  }
  await page.close();
}));
for (const scheme of ['light', 'dark']) {
  const page = await context.newPage();
  await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 360, height: 600 });
  await page.goto(`chrome-extension://${id}/popup.html`); await page.waitForTimeout(600);
  await check(page, `popup-${scheme}`);
  await page.evaluate(() => { for (const e of document.querySelectorAll('[hidden]')) e.hidden = false; document.getElementById('keys').open = true; document.getElementById('spend').textContent = '$12.30 this video'; document.getElementById('provider').value = 'custom'; document.getElementById('confirmText').textContent = 'Delete this video’s 1,240 saved translated lines and translate it again from where you are? OpenAI bills you for it again.'; document.getElementById('toast').textContent = 'Downloading 12,240 lines (10,000 translated). Options: Settings → Text download.'; document.getElementById('detail').textContent = 'Retry. If that does not help, reload the video.'; });
  await check(page, `popup-${scheme}-everything`);
  await page.close();
}
await context.close();
let failed = 0;
for (const [label, problems] of report) if (problems.length) { failed++; console.log(`\n${label}`); for (const p of problems) console.log('  ' + p); }
console.log(failed ? `\n${failed} views with problems; screenshots in ${out}` : `Layout passed; screenshots in ${out}`);
process.exitCode = failed ? 1 : 0;
