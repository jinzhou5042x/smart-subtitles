// API credentials are saved in this browser profile's local extension storage, encrypted (createVault below)
// and readable only by the extension's own pages and worker, never by content scripts or the video
// site. Each key is kept with the server it was entered for and is never sent to another one.
export class ProfileStore {
  #storage; #vault; #writes = Promise.resolve();
  constructor(storage, vault) { this.#storage = storage; this.#vault = vault; this.ready = this.#initialize(); }
  async #initialize() {
    await Promise.all(['local', 'session'].map(area => this.#storage[area].setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })));
    const [{ profiles = {}, apiKeys = {} }, { apiKeys: sessionKeys = {} }] = await Promise.all([this.#storage.local.get(['profiles', 'apiKeys']), this.#storage.session.get('apiKeys')]);
    // Earlier versions kept keys in plain text: inside the profiles (before 1.0), or only for the
    // Chrome session (to 1.2.5). Both are encrypted into the saved keys once.
    let migrated = Object.keys(sessionKeys).length > 0;
    const metadata = {}, keys = { ...apiKeys };
    for (const [provider, entry] of Object.entries(sessionKeys)) if (!keys[provider] && entry?.key) keys[provider] = entry;
    for (const [provider, profile] of Object.entries(profiles)) {
      metadata[provider] = { baseUrl: profile.baseUrl || '', model: profile.model || '', ...(profile.effort ? { effort: profile.effort } : {}) };
      if (Object.hasOwn(profile, 'key')) {
        migrated = true;
        if (profile.key && !keys[provider]) keys[provider] = { baseUrl: profile.baseUrl, key: profile.key };
      }
    }
    for (const [provider, entry] of Object.entries(keys)) if (typeof entry?.key === 'string') { migrated = true; keys[provider] = { baseUrl: entry.baseUrl, sealed: await this.#vault.seal(entry.key) }; }
    if (migrated) {
      await this.#storage.local.set({ profiles: metadata, apiKeys: keys });
      await this.#storage.session.set({ apiKeys: {} });
    }
  }
  async all() {
    await this.ready;
    const { profiles = {}, apiKeys = {} } = await this.#storage.local.get(['profiles', 'apiKeys']);
    const entries = await Promise.all(Object.entries(profiles).map(async ([provider, p]) => {
      const saved = apiKeys[provider];
      return [provider, { baseUrl: p.baseUrl, model: p.model, effort: p.effort || '', key: saved?.baseUrl === p.baseUrl && saved.sealed ? await this.#vault.open(saved.sealed) : '' }];
    }));
    return Object.fromEntries(entries);
  }
  set(provider, profile) {
    const write = this.#writes.then(async () => {
      await this.ready;
      const sealed = profile?.key ? await this.#vault.seal(profile.key) : null;
      const { profiles = {}, apiKeys = {} } = await this.#storage.local.get(['profiles', 'apiKeys']);
      if (profile) {
        profiles[provider] = { baseUrl: profile.baseUrl, model: profile.model, effort: profile.effort || '' };
        if (sealed) apiKeys[provider] = { baseUrl: profile.baseUrl, sealed };
        else delete apiKeys[provider];
      } else { delete profiles[provider]; delete apiKeys[provider]; }
      await this.#storage.local.set({ profiles, apiKeys });
    });
    this.#writes = write.catch(() => {});
    return write;
  }
}

// Encrypts saved API keys at rest. The AES-GCM key is created by Chrome as non-extractable and kept in
// the extension's own IndexedDB, apart from the encrypted keys in extension storage: a copied
// profile folder or a scan for "sk-…" finds only ciphertext. It cannot stop software that already
// runs as the same user and can drive this browser profile; no extension can without the OS keychain.
const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const decode = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));

export function createVault(loadKey) {
  let key;
  const get = () => key ||= Promise.resolve(loadKey()).catch(error => { key = null; throw error; });
  return {
    async seal(text) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await get(), new TextEncoder().encode(text));
      return { iv: encode(iv), data: encode(data) };
    },
    // A key that cannot be decrypted (its vault was lost) reads as no key: the viewer enters it again.
    async open(sealed) {
      try { return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(sealed.iv) }, await get(), decode(sealed.data))); }
      catch { return ''; }
    },
  };
}

const request = work => new Promise((resolve, reject) => { const r = work(); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
// The vault key of this browser profile, created on first use.
export async function browserKey() {
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open('smart-subtitles-vault', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('keys');
    open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error);
  });
  try {
    const saved = await request(() => db.transaction('keys').objectStore('keys').get('api'));
    if (saved) return saved;
    const created = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    // `add` fails if another context saved one first; then that one is used.
    try { await request(() => db.transaction('keys', 'readwrite').objectStore('keys').add(created, 'api')); return created; }
    catch { return await request(() => db.transaction('keys').objectStore('keys').get('api')); }
  } finally { db.close(); }
}
