import { cacheIdentity, cacheKeys, legacyCacheKeys, sourceCues, hash } from './translation.js';
// Only the extension origin stores translations. No SQLite or local daemon.
//
// Lines are saved one by one ('lines', by cache key), each tagged with its track: one video for one
// translator, model and language ('tracks', by trackKey). Nothing is removed while the browser holds
// at most LIMIT lines (about 50 MB); past it, whole tracks go until TARGET is left, those least
// likely to be watched again first (owner, 2026-12-13): Shorts; videos watched to the end (free
// translator, then paid); lines saved before tracks were recorded (oldest first); videos left
// midway (free, then paid). Least recently watched first within each; anything watched in the last
// PROTECT days only once nothing else is left, and the tracks being written now never. A track
// records no title or address: its kind, length, furthest place, last watch and whether a paid
// translator made it. The viewer's own folder is never cleaned.
export const LIMIT = 100_000, TARGET = 80_000, PROTECT = 7 * 86400_000;
let database;
function open() {
  return database ||= new Promise((resolve, reject) => {
    const request = indexedDB.open('smart-subtitles', 3);
    request.onupgradeneeded = () => {
      const db = request.result, tx = request.transaction;
      const lines = db.objectStoreNames.contains('lines') ? tx.objectStore('lines') : db.createObjectStore('lines', { keyPath: 'key' });
      if (!lines.indexNames.contains('saved')) lines.createIndex('saved', 'saved');
      if (!lines.indexNames.contains('track')) lines.createIndex('track', 'track');
      if (!db.objectStoreNames.contains('state')) db.createObjectStore('state');
      if (!db.objectStoreNames.contains('tracks')) db.createObjectStore('tracks', { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result); request.onerror = () => { database = null; reject(request.error); };
  });
}
async function transaction(mode, work, name = 'lines') {
  const db = await open();
  return new Promise((resolve, reject) => { const tx = db.transaction(name, mode); const result = work(tx.objectStore(name)); tx.oncomplete = () => resolve(result); tx.onerror = tx.onabort = () => reject(tx.error || new Error('Cache transaction failed')); });
}
const request = r => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
export async function readCache(keys) {
  const values = new Array(keys.length);
  await transaction('readonly', store => keys.forEach((key, i) => { const r = store.get(key); r.onsuccess = () => { values[i] = r.result?.segment; }; }));
  return values;
}

// ---- Tracks ----
const finished = t => t.length > 0 && t.length - t.furthest <= Math.min(300, t.length * 0.1);
// Which group a track is removed in (lower first); the lines saved before tracks are group 3.5.
export const groupOf = (t, now) => (now - t.seen < PROTECT ? 10 : 0) + (t.kind === 'short' ? 1 : finished(t) ? (t.paid ? 3 : 2) : (t.paid ? 5 : 4));
// The order whole tracks are removed in: by group, then least recently watched.
export const cleanupOrder = (tracks, now, keep = new Set()) => tracks.filter(t => !keep.has(t.key))
  .map(t => ({ ...t, group: groupOf(t, now) })).sort((a, b) => a.group - b.group || a.seen - b.seen);
// A track is created or updated: written lines mark it watched now and paid if a paid translator
// made them, adding what they cost (`spent`, US dollars, an estimate: translators.js costOf); the page reports its kind, length and the viewer's place (only for a track with lines).
// A report for a track without lines yet (the page reports before the first lines are saved) waits
// here for them.
const early = new Map();
async function noteTrack(key, change, create = true) {
  await transaction('readwrite', async store => {
    const found = await request(store.get(key));
    if (!found && !create) { early.set(key, { ...early.get(key), ...change, furthest: Math.max(early.get(key)?.furthest || 0, change.furthest || 0) }); if (early.size > 20) early.delete(early.keys().next().value); return; }
    const waiting = early.get(key); early.delete(key);
    const old = found || { key, kind: 'video', length: 0, furthest: 0, seen: 0, paid: false, ...waiting };
    const next = { ...old, ...change, furthest: Math.max(old.furthest, change.furthest || 0), paid: old.paid || !!change.paid, spent: (old.spent || 0) + (change.spent || 0), seen: Date.now() };
    store.put(next); return next.spent;
  }, 'tracks');
}
// What a video's translations for one translator, model and language cost so far (0 when free or unknown).
const spentOn = async key => (await transaction('readonly', store => request(store.get(key)), 'tracks'))?.spent || 0;
export async function trackWatched(key, { kind, length, at }) {
  await noteTrack(key, { ...(kind ? { kind } : {}), ...(length > 0 ? { length } : {}), furthest: at > 0 ? at : 0 }, false);
}
export async function writeCache(keys, segments, track = null) {
  const spent = track ? await noteTrack(track.key, { paid: track.paid, spent: track.spent || 0 }) : 0;
  await transaction('readwrite', store => keys.forEach((key, i) => store.put({ key, segment: segments[i], saved: Date.now(), ...(track ? { track: track.key } : {}) })));
  if (await transaction('readonly', store => request(store.count())) > LIMIT) await cleanUp({ keep: new Set(track ? [track.key] : []) });
  return spent;
}
// Whole tracks out, in cleanupOrder, until `target` lines are left; the lines from before tracks
// were recorded go oldest first, after the finished tracks.
// Called from writeCache, inside the writes' queue: it does not queue itself.
export async function cleanUp({ limit = LIMIT, target = TARGET, now = Date.now(), keep = new Set() } = {}) {
  let total = await transaction('readonly', store => request(store.count()));
  if (total <= limit) return { removed: 0 };
  const tracks = await transaction('readonly', store => request(store.getAll()), 'tracks');
  const order = cleanupOrder(tracks, now, keep);
  const steps = [...order.filter(t => t.group < 3.5), { legacy: true }, ...order.filter(t => t.group > 3.5)];
  let removed = 0;
  for (const step of steps) {
    if (total <= target) break;
    let count = 0;
    if (step.legacy) {
      // Walked oldest first, untagged lines only (counting them would race other tabs' writes).
      let left = total - target;
      await transaction('readwrite', store => { const cursor = store.index('saved').openCursor(); cursor.onsuccess = () => { const c = cursor.result; if (!c || left <= 0) return; if (!c.value.track) { c.delete(); left--; count++; } c.continue(); }; });
    } else {
      await transaction('readwrite', store => { const cursor = store.index('track').openCursor(IDBKeyRange.only(step.key)); cursor.onsuccess = () => { const c = cursor.result; if (c) { c.delete(); count++; c.continue(); } }; });
      await transaction('readwrite', store => store.delete(step.key), 'tracks');
    }
    total -= count; removed += count;
  }
  return { removed };
}
export async function cacheStats() {
  const count = await transaction('readonly', store => request(store.count()));
  const videos = await transaction('readonly', store => request(store.count()), 'tracks');
  const estimate = await navigator.storage.estimate().catch(() => ({}));
  return { count, videos, limit: LIMIT, bytes: estimate.usage || 0 };
}
export async function deleteCache(keys) {
  await transaction('readwrite', store => keys.forEach(key => store.delete(key)));
}
export const clearCache = async () => { await transaction('readwrite', store => store.clear()); await transaction('readwrite', store => store.clear(), 'tracks'); };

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
const folderError = () => problem('Quill Subtitles cannot open your subtitle folder. Reconnect it in Settings, or choose another.');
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
    if (found.length) await writeCache(found.map(i => keys[i]), found.map(i => restored[i]), { key: trackKey, paid: settings.provider !== 'builtin' });
    if (!dir) return;
    const current = record(await readFile(dir, `translation-${trackKey}.json`), identity);
    for (const i of found) current.lines[keys[i]] = restored[i].text;
    // Keep an inspectable original, separately from each language/translator's translations.
    const original = await readFile(dir, `source-${sourceHash}.json`);
    if (!original) await writeFile(dir, `source-${sourceHash}.json`, { version: 1, sourceHash, cues: source });
    else if (original.sourceHash !== sourceHash || await hash(original.cues) !== sourceHash) throw damaged();
    signal?.throwIfAborted(); await writeFile(dir, `translation-${trackKey}.json`, current);
  });
  return { sourceHash, segments: restored.filter(Boolean), info: { trackKey, storage: dir ? 'folder' : 'browser', restored: found.length, total: source.length, spent: await spentOn(trackKey) } };
}

// Returns what the video's translations cost so far, with `spent` (what these lines cost) added.
export async function saveTrackLines(request, settings, profile, keys, segments, signal, spent = 0) {
  // Preserve a successful result even if its disk mirror cannot be written. A retry can restore it.
  return inOrder(async () => {
    const identity = request.sourceHash ? cacheIdentity(request.sourceHash, settings, profile) : null, trackKey = identity && await hash(identity);
    signal?.throwIfAborted(); const total = await writeCache(keys, segments, trackKey ? { key: trackKey, paid: settings.provider !== 'builtin', spent } : null);
    const dir = await directory(); if (!dir) return total;
    if (!identity) throw problem('Reload the video page so its subtitles can be saved.');
    const current = record(await readFile(dir, `translation-${trackKey}.json`), identity);
    keys.forEach((key, i) => { current.lines[key] = segments[i].text; });
    signal?.throwIfAborted(); await writeFile(dir, `translation-${trackKey}.json`, current);
    return total;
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
    await deleteCache([...keys, ...legacy]); await transaction('readwrite', store => store.delete(trackKey), 'tracks');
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
