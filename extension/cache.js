import { cacheIdentity, cacheKeys, legacyCacheKeys, sourceCues, hash } from './translation.js';
// Only the extension origin stores translations. No SQLite or local daemon.
const CACHE_LIMIT = 100_000;
let database;
function open() {
  return database ||= new Promise((resolve, reject) => {
    const request = indexedDB.open('smart-subtitles', 2);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('lines')) request.result.createObjectStore('lines', { keyPath: 'key' }).createIndex('saved', 'saved');
      if (!request.result.objectStoreNames.contains('state')) request.result.createObjectStore('state');
    };
    request.onsuccess = () => resolve(request.result); request.onerror = () => { database = null; reject(request.error); };
  });
}
async function transaction(mode, work, name = 'lines') {
  const db = await open();
  return new Promise((resolve, reject) => { const tx = db.transaction(name, mode); const result = work(tx.objectStore(name)); tx.oncomplete = () => resolve(result); tx.onerror = tx.onabort = () => reject(tx.error || new Error('Cache transaction failed')); });
}
export async function readCache(keys) {
  const values = new Array(keys.length);
  await transaction('readonly', store => keys.forEach((key, i) => { const r = store.get(key); r.onsuccess = () => { values[i] = r.result?.segment; }; }));
  return values;
}
export async function writeCache(keys, segments) {
  await transaction('readwrite', store => keys.forEach((key, i) => store.put({ key, segment: segments[i], saved: Date.now() })));
  await transaction('readwrite', store => {
    const count = store.count(); count.onsuccess = () => {
      let remove = count.result - CACHE_LIMIT; if (remove <= 0) return;
      const cursor = store.index('saved').openCursor(); cursor.onsuccess = () => { if (cursor.result && remove-- > 0) { cursor.result.delete(); cursor.result.continue(); } };
    };
  });
}
export async function cacheStats() {
  let count = 0;
  await transaction('readonly', store => { const request = store.count(); request.onsuccess = () => { count = request.result; }; });
  const estimate = await navigator.storage.estimate().catch(() => ({}));
  return { count, limit: CACHE_LIMIT, bytes: estimate.usage || 0 };
}
export async function deleteCache(keys) {
  await transaction('readwrite', store => keys.forEach(key => store.delete(key)));
}
export const clearCache = () => transaction('readwrite', store => store.clear());

// Directory handles are structured-cloned in the extension origin, never Chrome JSON storage.
export async function cacheFolder() {
  let handle = null;
  await transaction('readonly', store => { const r = store.get('folder'); r.onsuccess = () => { handle = r.result || null; }; }, 'state');
  return handle;
}
export async function setCacheFolder(handle) {
  if (handle && handle.kind !== 'directory') throw new Error('Choose a database folder');
  await transaction('readwrite', store => handle ? store.put(handle, 'folder') : store.delete('folder'), 'state');
}

// Whole tracks: restored at once by their content hash, saved to the viewer's folder when one is chosen.

const problem = message => Object.assign(new Error(message), { needsUser: true, code: 'subtitle_database' });
const folderError = () => problem('Smart Subtitles cannot open your subtitle folder. Reconnect it in Settings, or choose another.');
const damaged = () => problem('A file in your subtitle folder is damaged. Choose another folder in Settings, or save in this browser instead.');
let writes = Promise.resolve();
function inOrder(work) { const next = writes.then(work); writes = next.catch(() => {}); return next; }
async function directory() {
  const root = await cacheFolder();
  if (!root) return null;
  try {
    if (await root.queryPermission({ mode: 'readwrite' }) !== 'granted') throw folderError();
    return await root.getDirectoryHandle('smart-subtitles-db', { create: true });
  } catch { throw folderError(); }
}
async function readFile(dir, name) {
  try {
    const file = await (await dir.getFileHandle(name)).getFile();
    if (file.size > 50_000_000) throw damaged();
    try { return JSON.parse(await file.text()); } catch { throw damaged(); }
  } catch (error) { if (error.name === 'NotFoundError') return null; throw error.code === 'subtitle_database' ? error : folderError(); }
}
async function writeFile(dir, name, value) {
  let stream;
  try {
    stream = await (await dir.getFileHandle(name, { create: true })).createWritable();
    await stream.write(JSON.stringify(value)); await stream.close(); stream = null;
  } catch { throw folderError(); }
  finally { if (stream) await stream.abort().catch(() => {}); }
}
function record(data, identity) {
  if (!data) return { version: 1, identity, lines: {} };
  if (data.version !== 1 || JSON.stringify(data.identity) !== JSON.stringify(identity) || !data.lines || typeof data.lines !== 'object' || Array.isArray(data.lines)) throw damaged();
  if (Object.entries(data.lines).some(([key, text]) => !/^[a-f0-9]{64}$/.test(key) || typeof text !== 'string' || !text.trim() || text.length > 6000)) throw damaged();
  return data;
}
const segment = (cue, text) => typeof text === 'string' && text.trim() && text.length <= 6000 ? { sourceIds: [cue.id], start: cue.start, end: cue.end, text } : undefined;

// Restore the entire source before starting the translation queue. Source identity contains no
// signed URL, video route, cue ID or temporary session identifier.
export async function restoreTrack(request, settings, profile, signal) {
  const source = sourceCues(request.cues);
  const sourceHash = await hash(source);
  request = { ...request, sourceHash };
  const identity = cacheIdentity(sourceHash, settings, profile), trackKey = await hash(identity);
  const keys = await cacheKeys(request, settings, profile);
  const dir = await directory();
  const data = dir ? record(await readFile(dir, `translation-${trackKey}.json`), identity) : null;
  const saved = await readCache(keys);
  let restored = saved.map((value, i) => segment(request.cues[i], data?.lines[keys[i]] ?? value?.text));
  // Reuse versions through 1.3.4 once, without paying to translate old records again.
  if (restored.some(value => !value)) {
    const previous = await readCache(await legacyCacheKeys(request, settings, profile));
    restored = restored.map((value, i) => value || segment(request.cues[i], previous[i]?.text));
  }
  const found = restored.flatMap((value, i) => value ? [i] : []);
  await inOrder(async () => {
    signal?.throwIfAborted();
    if (found.length) await writeCache(found.map(i => keys[i]), found.map(i => restored[i]));
    if (!dir) return;
    const current = record(await readFile(dir, `translation-${trackKey}.json`), identity);
    for (const i of found) current.lines[keys[i]] = restored[i].text;
    // Keep an inspectable original, separately from each language/translator's translations.
    const original = await readFile(dir, `source-${sourceHash}.json`);
    if (!original) await writeFile(dir, `source-${sourceHash}.json`, { version: 1, sourceHash, cues: source });
    else if (original.sourceHash !== sourceHash || await hash(original.cues) !== sourceHash) throw damaged();
    signal?.throwIfAborted(); await writeFile(dir, `translation-${trackKey}.json`, current);
  });
  return { sourceHash, segments: restored.filter(Boolean), info: { trackKey, storage: dir ? 'folder' : 'browser', restored: found.length, total: source.length } };
}

export async function saveTrackLines(request, settings, profile, keys, segments, signal) {
  // Preserve a successful result even if its disk mirror cannot be written. A retry can restore it.
  await inOrder(async () => {
    signal?.throwIfAborted(); await writeCache(keys, segments);
    const dir = await directory(); if (!dir) return;
    if (!request.sourceHash) throw problem('Reload the video page so its subtitles can be saved.');
    const identity = cacheIdentity(request.sourceHash, settings, profile), trackKey = await hash(identity);
    const current = record(await readFile(dir, `translation-${trackKey}.json`), identity);
    keys.forEach((key, i) => { current.lines[key] = segments[i].text; });
    signal?.throwIfAborted(); await writeFile(dir, `translation-${trackKey}.json`, current);
  });
}

export async function checkTrackStorage(sourceHash) {
  if (await directory() && !/^[a-f0-9]{64}$/.test(sourceHash || '')) throw problem('Reload the video page so its subtitles can be saved.');
}

// This video's translations for the translator, model and language in use, in the browser and the
// folder; its original subtitles, and other translators' or languages' records, stay.
export async function clearTrack(request, settings, profile, signal) {
  const sourceHash = await hash(sourceCues(request.cues));
  request = { ...request, sourceHash };
  const keys = await cacheKeys(request, settings, profile), legacy = await legacyCacheKeys(request, settings, profile);
  const trackKey = await hash(cacheIdentity(sourceHash, settings, profile));
  return inOrder(async () => {
    signal?.throwIfAborted();
    const saved = await readCache(keys), dir = await directory();
    const file = dir ? await readFile(dir, `translation-${trackKey}.json`).catch(() => null) : null;
    const cleared = keys.filter((key, i) => saved[i] || file?.lines?.[key]).length;
    await deleteCache([...keys, ...legacy]);
    if (file) try { await dir.removeEntry(`translation-${trackKey}.json`); } catch (error) { if (error.name !== 'NotFoundError') throw folderError(); }
    return { cleared };
  });
}

export async function clearTrackCache() {
  await inOrder(async () => {
    const dir = await directory();
    if (dir) for await (const [name, handle] of dir.entries()) {
      if (handle.kind === 'file' && /^translation-[a-f0-9]{64}\.json$/.test(name)) await dir.removeEntry(name);
    }
    await clearCache();
  });
}
