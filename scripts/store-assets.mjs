// Renders the Chrome Web Store images into dist/store/assets (run `npm run build` first):
// five 1280x800 screenshots, the 1280x800 marquee and the 440x280 small promo tile. The popup and
// the settings page are the real ones, from the built extension in Playwright's Chromium, with sample
// settings; only the popup's question to the video tab is answered here. The video picture is an
// illustration: no content or logos of any streaming service, and no site named anywhere (a list of
// brands in the store's images counts as keyword spam: rejected 2026-12-07).
// Never assume the viewer reads Chinese (or any one language): the samples are Spanish, a common
// target for English shows, not the owner's language.
import { chromium } from 'playwright';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { root } from './paths.mjs';

const extension = path.join(root, 'dist/extension'), out = path.join(root, 'dist/store/assets'), work = path.join(out, 'work');
await mkdir(work, { recursive: true });
const context = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true, deviceScaleFactor: 2, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
const id = new URL(worker.url()).hostname;
const dataURL = async file => `data:image/png;base64,${(await readFile(file)).toString('base64')}`;

// Sample settings, saved through the background as the popup would.
const setup = await context.newPage();
await setup.goto(`chrome-extension://${id}/popup.html`);
await setup.evaluate(() => chrome.runtime.sendMessage({ type: 'saveSettings', settings: { enabled: true, target: 'es', provider: 'builtin', fontSize: 60, playbackRate: 1 } }));
await setup.close();

// The popup as it opens on a video whose subtitles are ready.
async function popupShot(file, info) {
  const page = await context.newPage();
  await page.setViewportSize({ width: 360, height: 600 });
  await page.addInitScript(info => {
    chrome.tabs.query = async () => [{ id: 1, url: 'https://www.youtube.com/watch?v=sample', status: 'complete' }];
    chrome.tabs.sendMessage = async (tab, message) => message.type === 'diagnostics' ? { video: true, ...info } : null;
  }, info);
  await page.goto(`chrome-extension://${id}/popup.html`); await page.waitForTimeout(800);
  await page.addStyleTag({ content: '*,*:before,*:after{transition:none!important;animation:none!important}' });
  const height = await page.evaluate(() => Math.ceil(document.body.getBoundingClientRect().height));
  await page.setViewportSize({ width: 360, height }); await page.waitForTimeout(200);
  await page.screenshot({ path: file }); await page.close();
  return dataURL(file);
}
// A section of the settings page, in one column so its text stays readable in the picture, with a margin
// of the page around it; `until`: a selector where the picture ends (above it).
async function settingsShot(file, heading, { prepare = async () => {}, until = '' } = {}) {
  const page = await context.newPage();
  await page.setViewportSize({ width: 940, height: 2600 });
  await page.goto(`chrome-extension://${id}/settings.html`); await page.waitForTimeout(800);
  await prepare(page);
  // Messages that answer a change made here are not part of the picture.
  await page.addStyleTag({ content: '*,*:before,*:after{transition:none!important;animation:none!important}.feedback,.top{display:none!important}' });
  await page.evaluate(() => scrollTo(0, 0)); await page.waitForTimeout(300);
  const clip = await page.evaluate(([heading, until]) => {
    const box = document.querySelector(`section[aria-labelledby="${heading}"]`).getBoundingClientRect(), pad = 28;
    const end = until ? document.querySelector(until).getBoundingClientRect().top - 6 : box.bottom + pad;
    return { x: box.left - pad, y: box.top - pad, width: box.width + pad * 2, height: end - box.top + pad };
  }, [heading, until]);
  await page.screenshot({ path: file, clip }); await page.close();
  return dataURL(file);
}

const popup = await popupShot(path.join(work, 'popup.png'), { tone: 'done', status: 'Subtitles ready', detail: '1,081 lines · Saved in this browser', total: 1081, translated: 1081, complete: true });
// Up to the API providers: their names in a store image would be a list of brands (keyword spam).
const translators = await settingsShot(path.join(work, 'translators.png'), 'translatorHeading', { until: '#kind-api' });
const look = await settingsShot(path.join(work, 'look.png'), 'subtitlesHeading', { until: '#blurRow', prepare: page => page.locator('#translationColor input').nth(1).check() });

// Art direction: quiet and typographic. One flat paper colour, ink-dark type, the product's ink blue as
// the only accent, the product's own pages and subtitle boxes as the pictures. No gradients, no photos.
const icon = `data:image/svg+xml;base64,${(await readFile(path.join(root, 'extension/icon.svg'))).toString('base64')}`;
const INK = '#1d1c19', PAPER = '#f6f5f1', ACCENT = '#3446a8', MUTED = '#a3a09a', BODY = '#55524c';
const serif = (await readFile(path.join(root, 'extension/fonts/newsreader.woff2'))).toString('base64');
const css = `
@font-face{font-family:Newsreader;font-weight:200 800;src:url(data:font/woff2;base64,${serif}) format("woff2")}
*{box-sizing:border-box}
body{margin:0;overflow:hidden;font-family:"Segoe UI Variable Display","Segoe UI",system-ui,sans-serif;-webkit-font-smoothing:antialiased;background:${PAPER};color:${INK}}
.abs{position:absolute}
h1{margin:0;font-family:Newsreader,Georgia,serif;font-weight:500;letter-spacing:-.035em;line-height:1}
.subs{position:absolute;left:0;right:0;display:flex;flex-direction:column;align-items:center;font-family:"Segoe UI Variable Text","Segoe UI",sans-serif}
.subs span{display:block;width:max-content;max-width:94%;line-height:1.22;border-radius:.22em;padding:.1em .5em .14em;color:#fff;font-weight:600;background:#161616}
.subs .o{color:rgba(255,255,255,.9);background:#3b3b3b;margin-top:.3em}
.shot{display:block;border-radius:4px;box-shadow:0 40px 80px -30px rgba(20,20,20,.35),0 0 0 1px rgba(20,20,20,.08)}
.keys{display:flex;gap:36px}
.keys div{display:flex;flex-direction:column;align-items:center;gap:22px;font-size:34px;font-weight:600;color:#444}
.keys b{display:grid;place-items:center;width:168px;height:160px;border-radius:26px;background:#fff;border:2px solid #d9d9d9;box-shadow:0 10px 0 #d9d9d9;font-size:76px;font-weight:600;color:#111}
.keys b.on{background:${ACCENT};border-color:#26347f;box-shadow:0 10px 0 #26347f;color:#fff}`;
const mark = size => `<img src="${icon}" alt="" style="display:block;width:${size}px;height:${size}px">`;
const wordmark = (size = 40) => `<div style="display:flex;align-items:center;gap:${size * .45}px;font-family:Newsreader,Georgia,serif;font-size:${size}px;font-weight:600;letter-spacing:-.01em">${mark(size * 1.5)}Quill Subtitles</div>`;
const hero = (size, lines) => `<h1 style="font-size:${size}px">${lines}</h1>`;
const center = (top, html) => `<div class="abs" style="left:0;right:0;top:${top}px;display:flex;justify-content:center;text-align:center">${html}</div>`;
const subs = (bottom, translation, original, size, originalSize) => `<div class="subs" style="bottom:${bottom}px"><span style="font-size:${size}px">${translation}</span><span class="o" style="font-size:${originalSize}px">${original}</span></div>`;
// The headline on the left, a real page on the right, the pair centred.
const pair = (headline, text, image, width) => `<div class="abs" style="inset:0;display:flex;align-items:center;justify-content:center;gap:72px;padding:0 60px">
<div style="width:520px;flex:none">${wordmark(34)}<div style="margin-top:34px">${headline}</div>
<div style="margin-top:30px;font-size:29px;line-height:1.4;color:${BODY}">${text}</div></div>
<img class="shot" src="${image}" alt="" style="width:${width}px;flex:none"></div>`;

const images = {
  // The product in one look: your language above the English.
  'screenshot-1.png': [1280, 800, `${center(40, wordmark())}
${center(150, hero(112, `Your language on top.<br><span style="color:${MUTED}">English underneath.</span>`))}
${subs(122, 'Mejor no vayamos esta noche.', 'Let’s not go there tonight.', 68, 52)}
<div class="abs" style="left:0;right:0;bottom:44px;text-align:center;font-size:24px;color:#77746e">Right over the player. No account, no server.</div>`],
  // The popup: everything a viewer changes while watching.
  'screenshot-2.png': [1280, 800, pair(hero(96, `Everything<br><span style="color:${ACCENT}">in one click.</span>`), 'Language, translator, size and speed, right from the toolbar.', popup, 400)],
  // The translators: free in Chrome, or what the viewer already pays for.
  'screenshot-3.png': [1280, 800, pair(hero(72, `Free in Chrome.<br><span style="color:${ACCENT}">Or your own AI.</span>`), 'Chrome translates on your computer. Or use your ChatGPT plan or your own API key.', translators, 560)],
  // The look: colours, background, hidden translation.
  'screenshot-4.png': [1280, 800, pair(hero(84, `Subtitles<br><span style="color:${ACCENT}">your way.</span>`), 'Size, colours and background. Hide the translation to test your listening.', look, 560)],
  // Shadowing: the keys, the one that repeats in blue.
  'screenshot-5.png': [1280, 800, `${center(40, wordmark())}
${center(150, hero(112, `Practise one line<br><span style="color:${ACCENT}">at a time.</span>`))}
<div class="abs keys" style="left:0;right:0;top:428px;justify-content:center"><div><b>A</b>Previous</div><div><b class="on">S</b>Again</div><div><b>D</b>Next</div></div>
<div class="abs" style="left:0;right:0;top:704px;text-align:center;font-size:32px;color:${BODY}">Pause after each line, then <b style="color:${INK}">Space</b> for the next.</div>`],
  // The marquee: the headline and the real popup.
  'promo-1280x800.png': [1280, 800, pair(hero(116, `Everything<br><span style="color:${ACCENT}">in one click.</span>`), 'Chrome for free, your ChatGPT plan or your own API key.', popup, 420)],
  // Small in the store's grid: the mark, very large and cropped by the corner, and the name beside it.
  'promo-440x280.png': [440, 280, `<img class="abs" src="${icon}" alt="" style="right:-48px;bottom:-54px;width:240px;height:240px">
<div class="abs" style="left:30px;top:32px;font-family:Newsreader,Georgia,serif;font-weight:600;font-size:60px;letter-spacing:-.04em;line-height:.92">Quill<br>Subtitles</div>`],
};
const page = await context.newPage();
for (const [file, [width, height, body]] of Object.entries(images)) {
  await page.setViewportSize({ width, height });
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${css}body{position:relative;width:${width}px;height:${height}px}</style></head><body>${body}</body></html>`);
  await page.waitForTimeout(150);
  // Rendered at 2× for sharp text; scaled to the store's exact size below.
  await page.screenshot({ path: path.join(work, file) });
}
await page.close();
// Exact pixel sizes: a page at scale 1 draws the 2× image down to the store's size.
const one = await chromium.launch({ channel: 'chromium', headless: true });
const flat = await one.newPage({ deviceScaleFactor: 1 });
for (const [file, [width, height]] of Object.entries(images)) {
  await flat.setViewportSize({ width, height });
  await flat.setContent(`<body style="margin:0"><img src="${await dataURL(path.join(work, file))}" style="display:block;width:${width}px;height:${height}px"></body>`);
  await flat.waitForTimeout(100);
  await flat.screenshot({ path: path.join(out, file) });
  if (file.startsWith('promo-')) await copyFile(path.join(out, file), path.join(root, 'docs/store/assets', file));
}
await one.close(); await context.close();
console.log(`Store images written to ${out}`);
