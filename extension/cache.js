// Only the extension origin stores translations. No SQLite or local daemon.
export const CACHE_LIMIT = 100_000;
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
