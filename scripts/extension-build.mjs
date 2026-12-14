import { cp, mkdir, rename, rm, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import { root } from './paths.mjs';

// Development builds only (npm run build, never the store package): the extension reloads itself when a build
// of another version is written to its folder (owner, 2026-12-13: reload a new build without chrome://extensions).
const DEV_RELOAD = `// Development build only: reload when a build of another version lands in this folder (dev-build.json is written last).
const check = async () => {
  try {
    const built = await (await fetch(chrome.runtime.getURL('dev-build.json'), { cache: 'no-store' })).json();
    if (built.version && built.version !== chrome.runtime.getManifest().version) chrome.runtime.reload();
  } catch { /* A build is being written. */ }
};
chrome.alarms.create('smart-subtitles-dev-reload', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === 'smart-subtitles-dev-reload') void check(); });
setInterval(check, 2000);
`;

// The folder Chrome loads is never half there: the build is written beside it and swapped in by two
// renames (deleting and rewriting it in place left Chrome without a manifest for a second or two).
export async function buildExtension(destination, options = {}) {
  const final = path.resolve(destination), dist = path.resolve(root, 'dist');
  if (!final.startsWith(dist + path.sep)) throw new Error('Extension builds must stay inside dist/');
  const next = `${final}.next`, old = `${final}.old`;
  await rm(next, { recursive: true, force: true }); await rm(old, { recursive: true, force: true });
  await write(next, options);
  let moved = false;
  try { await rename(final, old); moved = true; } catch (error) { if (error.code !== 'ENOENT') throw error; }
  try { await rename(next, final); } catch (error) { if (moved) await rename(old, final); throw error; }
  await rm(old, { recursive: true, force: true });
}
async function write(target, { store = false, dev = false }) {
  await mkdir(target, { recursive: true });
  await cp(path.join(root, 'extension'), target, { recursive: true });
  await build({ entryPoints: [path.join(root, 'extension/chatgpt-worker.js')], outfile: path.join(target, 'chatgpt-worker.js'), bundle: true, format: 'esm', platform: 'browser', target: 'chrome127', minify: true, legalComments: 'eof' });
  await rm(path.join(target, 'chatgpt-auth.js'));
  await cp(path.join(root, 'node_modules/jose/LICENSE.md'), path.join(target, 'THIRD_PARTY_LICENSE.txt'));
  if (store) {
    const file = path.join(target, 'manifest.json'), manifest = JSON.parse(await readFile(file, 'utf8'));
    for (const script of manifest.content_scripts) script.matches = script.matches.filter(match => !match.startsWith('http://127.0.0.1'));
    manifest.host_permissions = manifest.host_permissions.filter(match => !match.startsWith('http://127.0.0.1'));
    await writeFile(file, JSON.stringify(manifest, null, 2) + '\n');
  }
  if (dev && !store) {
    const { version } = JSON.parse(await readFile(path.join(target, 'manifest.json'), 'utf8'));
    await writeFile(path.join(target, 'dev-reload.js'), DEV_RELOAD);
    const background = path.join(target, 'background.js');
    await writeFile(background, (await readFile(background, 'utf8')) + "\nimport './dev-reload.js';\n");
    // Last: a reload never starts on a half-written build.
    await writeFile(path.join(target, 'dev-build.json'), JSON.stringify({ version, built: new Date().toISOString() }) + '\n');
  }
}
