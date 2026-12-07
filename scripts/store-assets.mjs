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
const grain = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240"><filter id="n"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" stitchTiles="stitch"/><feColorMatrix values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 .5 0"/></filter><rect width="240" height="240" filter="url(#n)"/></svg>')}")`;
const css = `
*{box-sizing:border-box}
body{margin:0;overflow:hidden;font-family:"Segoe UI Variable Display","Segoe UI",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
.abs{position:absolute}
h1{margin:0;font-weight:700;letter-spacing:-.035em;line-height:1.04}
h1 .dim{opacity:.48}
.brand{display:flex;align-items:center;gap:14px;font-size:30px;font-weight:700;letter-spacing:-.02em}
.brand img{display:block;width:46px;height:46px}
.film{background:#0b0b0b}
.film:before{content:"";position:absolute;inset:0;background-image:${grain};opacity:.07;mix-blend-mode:screen}
.subs{position:absolute;left:0;right:0;display:flex;flex-direction:column;align-items:center;font-family:"Segoe UI Variable Text","Segoe UI","Microsoft YaHei UI","Microsoft YaHei",sans-serif}
.subs span{display:block;width:max-content;max-width:94%;line-height:1.22;border-radius:.22em;padding:.1em .5em .14em;color:#fff;font-weight:600;letter-spacing:.005em;background:rgba(40,42,46,.62);box-shadow:inset 0 0 0 1px rgba(255,255,255,.06);text-shadow:0 1px 2px rgba(0,0,0,.6)}
.subs .o{color:rgba(255,255,255,.88);background:rgba(40,42,46,.42);margin-top:.3em}
.popup{position:absolute;overflow:hidden;border-radius:16px;box-shadow:0 30px 70px -20px rgba(0,0,0,.55),0 0 0 1px rgba(0,0,0,.08)}
.popup img{display:block;width:100%}
.keys{display:flex;gap:36px}
.keys div{display:flex;flex-direction:column;align-items:center;gap:24px;font-size:27px;font-weight:600;color:#444}
.keys b{display:grid;place-items:center;width:168px;height:160px;border-radius:26px;background:#fff;border:2px solid #d9d9d9;box-shadow:0 10px 0 #d9d9d9;font-size:76px;font-weight:600;color:#111}`;
// The body has the image's size: headless Chrome keeps windows at least ~500 px wide, so the viewport is not the image.
const page = (body, width, height) => `<!doctype html><html><head><meta charset="utf-8"><title>Smart Subtitles</title><style>${css}body{position:relative;width:${width}px;height:${height}px}</style></head><body>${body}</body></html>`;
const brand = color => `<div class="brand" style="color:${color}"><img src="${icon}" alt="">Smart Subtitles</div>`;
const subs = (bottom, translation, original, size, originalSize) => `<div class="subs" style="bottom:${bottom}px"><span style="font-size:${size}px">${translation}</span><span class="o" style="font-size:${originalSize}px">${original}</span></div>`;
const works = `Works on ${sites.slice(0, -1).join(', ')} and ${sites.at(-1)}`;

// Centred compositions: the name small at the top, one big two-tone headline, then the thing itself.
const top = color => `<div class="abs" style="left:0;right:0;top:48px;display:flex;justify-content:center">${brand(color)}</div>`;
const headline = (color, text, at = 128, size = 96) => `<h1 class="abs" style="left:0;right:0;top:${at}px;text-align:center;font-size:${size}px;color:${color}">${text}</h1>`;
const shots = {
  // The product in one look: the translation above the original, large, on a dark picture.
  'screenshot-1.png': [1280, 800, `<div class="abs film" style="inset:0"></div>
${top('#fff')}
${headline('#fff', 'Your language on top.<br><span class="dim">English underneath.</span>')}
${subs(150, 'Mejor no vayamos esta noche.', 'Let’s not go there tonight.', 76, 58)}
<div class="abs" style="left:0;right:0;bottom:56px;text-align:center;font-size:22px;color:rgba(255,255,255,.62)">${works}</div>`],
  // Shadowing: the three keys.
  'screenshot-2.png': [1280, 800, `<div class="abs" style="inset:0;background:#f3f3f1"></div>
${top('#111')}
${headline('#111', 'Practise one line <span class="dim">at a time.</span>', 150)}
<div class="abs keys" style="left:0;right:0;top:330px;justify-content:center"><div><b>A</b>Previous line</div><div><b>S</b>Again</div><div><b>D</b>Next line</div></div>
<div class="abs" style="left:0;right:0;top:632px;text-align:center;font-size:28px;line-height:1.5;color:#444">Turn on <span style="color:#111;font-weight:600">Pause after each line</span> and the video stops after every subtitle.<br>Press Space to go on, or slow it down to 0.5×.</div>`],
};
for (const [file, [width, height, body]] of Object.entries(shots)) {
  const html = path.join(work, file.replace('.png', '.html'));
  await writeFile(html, page(body, width, height));
  shot(html, file, width, height);
}

// The popup as it opens from the toolbar, and the small tile. Copied to docs/store/assets too.
const promoPopup = await popup('es', { tone: 'done', status: 'Subtitles ready', detail: 'Saved in this browser', total: 1081, translated: 1081, complete: true }, 402, 3);
const promos = {
  // The headline and the popup side by side, the pair centred on the image.
  'promo-1280x800.png': [1280, 800, `<div class="abs" style="inset:0;background:${GREEN}"></div>
<div class="abs" style="inset:0;display:flex;align-items:center;justify-content:center;gap:72px">
<div style="width:540px;color:#fff">${brand('#fff')}<h1 style="margin-top:28px;font-size:104px">Everything<br>in one click.</h1>
<div style="margin-top:28px;font-size:29px;line-height:1.5;color:rgba(255,255,255,.85)">Pick a language and who translates: Chrome for free, your ChatGPT plan, or your own API key.</div></div>
<div class="popup" style="position:relative;width:480px;flex:none"><img src="${promoPopup}" alt=""></div></div>`],
  // Small in the store's grid: the name is the biggest thing, with one short bilingual line.
  'promo-440x280.png': [440, 280, `<div class="abs film" style="inset:0"></div>
<div class="abs" style="left:28px;top:28px;display:flex;align-items:center;gap:12px;color:#fff;font-size:34px;font-weight:700;letter-spacing:-.025em"><img src="${icon}" alt="" style="width:44px;height:44px">Smart Subtitles</div>
${subs(34, '¿Estás seguro?', 'Are you sure?', 40, 28)}`],
};
for (const [file, [width, height, body]] of Object.entries(promos)) {
  const html = path.join(work, file.replace('.png', '.html'));
  await writeFile(html, page(body, width, height));
  shot(html, file, width, height);
  await copyFile(path.join(out, file), path.join(root, 'docs/store/assets', file));
}
console.log(`Store images written to ${out}`);
