// Renders the Chrome Web Store images into dist/store/assets with headless Chrome:
// two 1280x800 screenshots, a 1280x800 promo image and the 440x280 small promo tile. The video picture is an
// illustration (no content or logos of any streaming service); the popup is the real popup with sample data.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from './paths.mjs';
import '../extension/sites.js';
// The services named on the promo tile: the ones the registry says work, most recent first.
const sites = [...globalThis.SubtitleSites.names].reverse();

const chrome = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find(p => p && existsSync(p));
if (!chrome) throw new Error('Chrome not found; set CHROME_PATH');
const out = path.join(root, 'dist/store/assets'), work = path.join(out, 'work');
await mkdir(work, { recursive: true });
// Uses the built extension (npm run build), which includes the shared language list.
const ext = file => pathToFileURL(path.join(root, 'dist/extension', file)).href;
const shot = (page, file, width, height, scale = 1) => execFileSync(chrome, ['--headless=new', '--disable-gpu', '--allow-file-access-from-files', '--hide-scrollbars', `--force-device-scale-factor=${scale}`, `--window-size=${width},${height}`, '--virtual-time-budget=3000', `--screenshot=${path.join(out, file)}`, pathToFileURL(page).href], { stdio: 'ignore' });

// The real popup, rendered with sample settings and status.
// height: the popup's rendered height for this state, so the image ends where the popup does.
async function popup(target, info, height, scale = 2) {
  const stub = `globalThis.chrome = { runtime: { sendMessage: async m => m.type === 'settings' ? { ok: true, data: { enabled: true, target: '${target}', provider: 'builtin', fontSize: 60, originalFontSize: 60, playbackRate: 1, pauseAfterLine: false, repeatLine: 1 } } : { ok: true, data: {} } },
    tabs: { query: async () => [{ id: 1, url: 'https://www.hulu.com/watch/sample' }], sendMessage: async () => (${JSON.stringify({ video: true, ...info })}), create() {} } };`;
  const html = (await readFile(path.join(root, 'extension/popup.html'), 'utf8'))
    .replace('href="popup.css"', `href="${ext('popup.css')}"`).replace('src="icon.svg"', `src="${ext('icon.svg')}"`)
    .replace('<script src="popup.js" type="module"></script>', `<style>*,*:before,*:after{transition:none!important}</style><script>${stub}</script><script src="${ext('popup.js')}" type="module"></script>`);
  const file = path.join(work, `popup-${target}.html`); await writeFile(file, html);
  shot(file, `work/popup-${target}.png`, 360, height, scale);
  return pathToFileURL(path.join(out, `work/popup-${target}.png`)).href;
}
// One point per image, and that point is the biggest thing in it: the two subtitle lines, the
// keys, the popup. Solid colours only (black, white, the product's green), one sans-serif family,
// headlines in two tones. Subtitles are drawn exactly as the overlay draws them; no picture of any
// real title and no service's logo. Never assume the viewer reads Chinese (or any one language):
// the samples are Spanish, a common target for English shows, not the owner's language.
const icon = ext('icon.svg'), GREEN = '#0f7f4d';
const css = `
*{box-sizing:border-box}
body{margin:0;overflow:hidden;font-family:"Segoe UI Variable Display","Segoe UI",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
.abs{position:absolute}
h1{margin:0;font-weight:700;letter-spacing:-.035em;line-height:1.04}
h1 .dim{opacity:.48}
.brand{display:flex;align-items:center;gap:16px;font-size:38px;font-weight:700;letter-spacing:-.02em}
.brand img{display:block;width:56px;height:56px}
.subs{position:absolute;left:0;right:0;display:flex;flex-direction:column;align-items:center;font-family:"Segoe UI Variable Text","Segoe UI","Microsoft YaHei UI","Microsoft YaHei",sans-serif}
.subs span{display:block;width:max-content;max-width:94%;line-height:1.22;border-radius:.22em;padding:.1em .5em .14em;color:#fff;font-weight:600;letter-spacing:.005em;background:#161616;text-shadow:none}
.subs .o{color:rgba(255,255,255,.9);background:#3b3b3b;margin-top:.3em}
.keys b.on{background:#13a865;border-color:#0f8a52;box-shadow:0 10px 0 #0f8a52;color:#fff}
.popup{position:absolute;overflow:hidden;border-radius:16px;box-shadow:0 30px 70px -20px rgba(0,0,0,.55),0 0 0 1px rgba(0,0,0,.08)}
.popup img{display:block;width:100%}
.keys{display:flex;gap:36px}
.keys div{display:flex;flex-direction:column;align-items:center;gap:22px;font-size:34px;font-weight:600;color:#444}
.keys b{display:grid;place-items:center;width:168px;height:160px;border-radius:26px;background:#fff;border:2px solid #d9d9d9;box-shadow:0 10px 0 #d9d9d9;font-size:76px;font-weight:600;color:#111}`;
// The body has the image's size: headless Chrome keeps windows at least ~500 px wide, so the viewport is not the image.
const page = (body, width, height) => `<!doctype html><html><head><meta charset="utf-8"><title>Smart Subtitles</title><style>${css}body{position:relative;width:${width}px;height:${height}px}</style></head><body>${body}</body></html>`;
const brand = color => `<div class="brand" style="color:${color}"><img src="${icon}" alt="">Smart Subtitles</div>`;
const subs = (bottom, translation, original, size, originalSize) => `<div class="subs" style="bottom:${bottom}px"><span style="font-size:${size}px">${translation}</span><span class="o" style="font-size:${originalSize}px">${original}</span></div>`;
const works = `Works on ${sites.slice(0, -1).join(', ')} and ${sites.at(-1)}`;

// Centred compositions: the name small at the top, one big two-tone headline, then the thing itself.
// Art direction: quiet and typographic. One flat paper colour, ink-dark type, the product's
// green as the only accent, and the product's own subtitle boxes as the picture. No gradients,
// no photos, no colour for its own sake.
const INK = '#141414', PAPER = '#f4f2ed', ACCENT = '#13a865';
const mark = size => `<img src="${icon}" alt="" style="display:block;width:${size}px;height:${size}px">`;
const wordmark = (size = 40) => `<div style="display:flex;align-items:center;gap:${size * .45}px;font-size:${size}px;font-weight:700;letter-spacing:-.02em;color:${INK}">${mark(size * 1.5)}Smart Subtitles</div>`;
const canvas = () => `<div class="abs" style="inset:0;background:${PAPER}"></div>`;
const hero = (size, lines) => `<h1 style="font-size:${size}px;font-weight:800;letter-spacing:-.045em;line-height:.98">${lines}</h1>`;
const center = (top, html) => `<div class="abs" style="left:0;right:0;top:${top}px;display:flex;justify-content:center;text-align:center">${html}</div>`;
const shots = {
  // The product in one look: your language above the English.
  'screenshot-1.png': [1280, 800, `${canvas()}
${center(40, wordmark())}
${center(150, `<div style="color:${INK}">${hero(112, `Your language on top.<br><span style="color:#a3a09a">English underneath.</span>`)}</div>`)}
${subs(122, 'Mejor no vayamos esta noche.', 'Let’s not go there tonight.', 68, 52)}
<div class="abs" style="left:0;right:0;bottom:44px;text-align:center;font-size:24px;color:#77746e">${works}</div>`],
  // Shadowing: the keys, the one that repeats in green.
  'screenshot-2.png': [1280, 800, `${canvas()}
${center(40, wordmark())}
${center(150, `<div style="color:${INK}">${hero(112, `Practise one line<br><span style="color:${ACCENT}">at a time.</span>`)}</div>`)}
<div class="abs keys" style="left:0;right:0;top:428px;justify-content:center"><div><b>A</b>Previous</div><div><b class="on">S</b>Again</div><div><b>D</b>Next</div></div>
<div class="abs" style="left:0;right:0;top:704px;text-align:center;font-size:32px;color:#55524c">Pause after each line, then <b style="color:${INK}">Space</b> for the next.</div>`],
};
for (const [file, [width, height, body]] of Object.entries(shots)) {
  const html = path.join(work, file.replace('.png', '.html'));
  await writeFile(html, page(body, width, height));
  shot(html, file, width, height);
}

// The popup as it opens from the toolbar, and the small tile. Copied to docs/store/assets too.
const promoPopup = await popup('es', { tone: 'done', status: 'Subtitles ready', detail: 'Saved in this browser', total: 1081, translated: 1081, complete: true }, 402, 3);
const promos = {
  // The headline and the real popup side by side, the pair centred.
  'promo-1280x800.png': [1280, 800, `${canvas()}
<div class="abs" style="inset:0;display:flex;align-items:center;justify-content:center;gap:80px">
<div style="width:580px;color:${INK}">${wordmark(46)}
<div style="margin-top:36px">${hero(116, `Everything<br><span style="color:${ACCENT}">in one click.</span>`)}</div>
<div style="margin-top:36px;font-size:32px;line-height:1.4;color:#55524c">Chrome for free, your ChatGPT plan or your own API key.</div></div>
<div class="popup" style="position:relative;width:420px;flex:none;box-shadow:0 40px 80px -30px rgba(20,20,20,.35),0 0 0 1px rgba(20,20,20,.08)"><img src="${promoPopup}" alt=""></div></div>`],
  // Small in the store's grid: deep green, the mark drawn in mint, and the name in two tones like
  // the two subtitle lines, with room around it.
  'promo-440x280.png': [440, 280, `<div class="abs" style="inset:0;background:#0f3a2b"></div>
<svg class="abs" style="left:30px;top:28px" width="54" height="54" viewBox="0 0 128 128"><rect x="21" y="27" width="86" height="74" rx="16" fill="none" stroke="#8fe3b5" stroke-width="9"/><rect x="37" y="68" width="54" height="10" rx="5" fill="#8fe3b5"/><rect x="47" y="83" width="34" height="10" rx="5" fill="#8fe3b5" opacity=".55"/></svg>
<div class="abs" style="left:30px;bottom:30px">${hero(74, `<span style="color:#f4f2ed">Smart</span><br><span style="color:#8fe3b5">Subtitles</span>`).replace('line-height:.98', 'line-height:.9')}</div>`],
};
for (const [file, [width, height, body]] of Object.entries(promos)) {
  const html = path.join(work, file.replace('.png', '.html'));
  await writeFile(html, page(body, width, height));
  shot(html, file, width, height);
  await copyFile(path.join(out, file), path.join(root, 'docs/store/assets', file));
}
console.log(`Store images written to ${out}`);
