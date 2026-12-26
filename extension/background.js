import './languages.js';
import './sites.js';
import { readSubtitleResource } from './network.js';
import { DEFAULTS, sitesOf, PROVIDERS, isColor, BACKING_NAMES, FONT_NAMES, WEIGHT_NAMES, EDGE_NAMES, endpoint, effortFor, savedEffort, patience, costOf } from './translators.js';
import { validateWindow, validateSegments, cacheKeys, translateRemote } from './translation.js';
import { readCache, cacheStats, restoreTrack, saveTrackLines, clearTrack, clearTrackCache, checkTrackStorage, trackWatched } from './cache.js';
import { chatgpt, beginLogin, finishLogin, clearLoginRule, loginStatus, cancelLogin, focusLogin } from './chatgpt-connection.js';
import { ProfileStore, createVault, browserKey } from './profiles.js';

const profileStore = new ProfileStore(chrome.storage, createVault(browserKey));
const active = new Map();
const pathOf = url => url?.split(/[?#]/)[0];
const isPage = sender => !!sender.tab && !!globalThis.SubtitleSites.identify(sender.url);
const isUI = sender => ['popup.html', 'settings.html'].some(file => pathOf(sender.url) === chrome.runtime.getURL(file));
const clientOf = sender => `tab-${sender.tab.id}-${sender.frameId || 0}`;
// The language to translate into until the viewer chooses one: the browser's own language, else the
// first other language the viewer reads (navigator.languages), else Spanish. English is a source on most sites, so
// English is never the default (a viewer who wants English for a Chinese video chooses it).
function defaultTarget() {
  const L = globalThis.SubtitleLanguages;
  for (const tag of [chrome.i18n?.getUILanguage?.(), ...(navigator.languages || [])]) { const language = L.match(tag); if (language && !/^en\b/i.test(tag)) return language.code; }
  return 'es';
}
async function settings() {
  const { preferences = {} } = await chrome.storage.local.get('preferences');
  // One size for both lines (2026-12-12): sizes saved per line before then are dropped.
  const { originalFontSize, linkSizes, ...saved } = preferences;
  return { ...DEFAULTS, target: defaultTarget(), ...saved, ...sitesOf(saved) };
}
// Every change to the preferences reads and writes them in turn, so a dragged subtitle position
// and a setting saved at the same moment cannot overwrite each other.
let preferenceWrites = Promise.resolve();
function updatePreferences(change) {
  const write = preferenceWrites.then(async () => { const next = await change(await settings()); await chrome.storage.local.set({ preferences: next }); return next; });
  preferenceWrites = write.catch(() => {});
  return write;
}
// What each API translator cost, by month (the popup and Settings show it): an estimate from the
// tokens each reply reports (costOf), kept for 12 months. `unpriced` counts replies from a model
// with no price known. ChatGPT plans and Chrome's own translator are not billed per line.
const monthOf = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
const COUNTS = ['input', 'cached', 'output', 'characters'];
let spendWrites = Promise.resolve();
function recordSpend(provider, cost) {
  const write = spendWrites.then(async () => {
    const { spending = {} } = await chrome.storage.local.get('spending');
    const month = monthOf(), old = spending[month]?.[provider] || {};
    const next = { usd: (old.usd || 0) + (cost.usd || 0), unpriced: (old.unpriced || 0) + (cost.usd === null ? 1 : 0), requests: (old.requests || 0) + 1,
      ...Object.fromEntries(COUNTS.map(k => [k, (old[k] || 0) + (cost[k] || 0)])) };
    const months = Object.entries({ ...spending, [month]: { ...spending[month], [provider]: next } }).sort(([a], [b]) => a.localeCompare(b)).slice(-12);
    await chrome.storage.local.set({ spending: Object.fromEntries(months) });
    return next;
  });
  spendWrites = write.catch(() => {});
  return write;
}
// A reply billed outside a video's translation (Connect, Test, a reply whose lines were refused).
function countSpend(provider, p, usage) {
  if (PROVIDERS[provider]?.kind !== 'api') return Promise.resolve(null);
  return recordSpend(provider, costOf(provider, p.model || PROVIDERS[provider].model, usage)).catch(() => null);
}
async function spending() {
  const { spending = {} } = await chrome.storage.local.get('spending');
  return { month: monthOf(), byProvider: spending[monthOf()] || {} };
}
// An API translator's settings as they would be saved: checked, with the saved key kept only for
// the same server. Nothing is stored here.
async function candidateProfile(provider, input = {}) {
  if (PROVIDERS[provider]?.kind !== 'api') throw new Error('Invalid translator');
  const previous = (await profileStore.all())[provider] || {};
  const p = { baseUrl: endpoint(provider, input), model: String(input.model || PROVIDERS[provider].model || '').trim().slice(0, 120) };
  // An effort only for a listed model, and only one it accepts.
  p.effort = effortFor(provider, p.model, String(input.effort || ''));
  // Never silently send an existing key to a newly selected host.
  p.key = String(input.key || (previous.baseUrl === p.baseUrl ? previous.key || '' : '')).trim();
  if (p.key.length > 1000 || /[\r\n]/.test(p.key)) throw new Error('Invalid API key');
  if (!p.key && provider !== 'custom') throw new Error('Enter your API key');
  if (provider !== 'google' && !p.model) throw new Error('Enter the model name from your provider');
  if (!await chrome.permissions.contains({ origins: [new URL(p.baseUrl).origin + '/*'] })) throw new Error('Allow access to this API server first');
  return p;
}
const testRequest = { title: '', session: 'connection-test', epoch: 'test', context: [], cues: [{ id: 'test', start: 0, end: 1, text: 'Hello.' }] };
async function profile(provider) {
  if (provider === 'chatgpt') {
    const { chatgptMetadata = {} } = await chrome.storage.local.get('chatgptMetadata');
    const account = chatgptMetadata.accounts?.find(a => a.id === chatgptMetadata.active);
    return { model: account?.model || PROVIDERS.chatgpt.model, effort: account?.effort || 'low' };
  }
  return (await profileStore.all())[provider] || {};
}
// One request to the translator in use: ChatGPT through its worker, every other one by its API.
const translateWith = (s, p, request, signal) => s.provider === 'chatgpt' ? chatgpt('translate', { request, target: s.target }, signal) : translateRemote(s, p, request, signal);
function cancelAll() { for (const set of active.values()) for (const controller of set) controller.abort(); active.clear(); }
// Pages hear of changes one after another, each time with the settings as they are then: two
// quick changes (0.75× then 0.70×) could otherwise arrive in the wrong order and leave the first.
let broadcasts = Promise.resolve();
function broadcast(resetTranslations = false) {
  if (resetTranslations) cancelAll();
  const sent = broadcasts.then(async () => {
    const next = await settings();
    const tabs = await chrome.tabs.query({ url: globalThis.SubtitleSites.matches });
    // A page that never answers does not hold up later changes.
    const told = tab => Promise.race([chrome.tabs.sendMessage(tab.id, { type: 'settingsChanged', settings: next, resetTranslations }), new Promise(r => setTimeout(r, 3000))]);
    await Promise.allSettled(tabs.map(told));
    return next;
  });
  broadcasts = sent.catch(() => {});
  return sent;
}
// Uses `provider` from now on; every page starts its translation again with it.
async function switchTo(provider) {
  choice++;
  await updatePreferences(current => ({ ...current, provider }));
  return broadcast(true);
}

async function saveSettings({ settings: changes = {} }) {
  if (changes.target !== undefined && !globalThis.SubtitleLanguages.get(changes.target)) throw new Error('Unsupported language');
  if (changes.provider !== undefined && !PROVIDERS[changes.provider]) throw new Error('Unknown translator');
  if (changes.provider !== undefined) choice++;
  let old;
  const next = await updatePreferences(current => {
    old = current; const next = { ...current };
    if (typeof changes.enabled === 'boolean') next.enabled = changes.enabled;
    if (changes.target !== undefined) next.target = changes.target;
    // Sites turned off in Settings → Sites: known services only.
    if (Array.isArray(changes.offSites)) next.offSites = [...new Set(changes.offSites)].filter(id => globalThis.SubtitleSites.services.some(s => s.id === id && !s.development));
    if (changes.provider !== undefined) next.provider = changes.provider;
    // Size of both lines: 18–100 px on a picture 720 px high (it scales with the picture).
    if (Number.isFinite(changes.fontSize)) next.fontSize = Math.max(18, Math.min(100, Math.round(changes.fontSize)));
    // What is shown: both lines, the translation only, or the original only (nothing is translated).
    if (['both', 'translation', 'original'].includes(changes.display)) next.display = changes.display;
    // The translation blurred until the pointer is over the subtitles; the lines' colors and backing.
    if (typeof changes.blurTranslation === 'boolean') next.blurTranslation = changes.blurTranslation;
    for (const key of ['translationColor', 'originalColor']) if (isColor(changes[key])) next[key] = changes[key];
    for (const [key, names] of Object.entries({ background: BACKING_NAMES, fontFamily: FONT_NAMES, fontWeight: WEIGHT_NAMES, textEdge: EDGE_NAMES })) if (Object.hasOwn(names, changes[key] ?? '')) next[key] = changes[key];
    // Requests a paid translator may have out at once (1–8).
    if (Number.isFinite(changes.concurrency)) next.concurrency = Math.max(1, Math.min(8, Math.round(changes.concurrency)));
    // Height above the bottom, a fraction of the picture (0 = the bottom): dragging the preview in
    // Settings or Move back to the bottom; dragging on a video saves through savePosition.
    if (Number.isFinite(changes.subtitleOffset)) next.subtitleOffset = Math.max(0, Math.min(.85, changes.subtitleOffset));
    // Playback speed: 0.5× to 2× in steps of 0.05.
    if (Number.isFinite(changes.playbackRate)) next.playbackRate = Math.max(0.5, Math.min(2, Math.round(changes.playbackRate * 20) / 20));
    // Shadowing: pause after each line; play each line 1, 2, 3 or 5 times, or 0: until the viewer moves on.
    if (typeof changes.pauseAfterLine === 'boolean') next.pauseAfterLine = changes.pauseAfterLine;
    for (const key of ['exportTimestamps', 'exportTranslation']) if (typeof changes[key] === 'boolean') next[key] = changes[key];
    if ([0, 1, 2, 3, 5].includes(changes.repeatLine)) next.repeatLine = changes.repeatLine;
    return next;
  });
  return broadcast(next.provider !== old.provider || next.target !== old.target || next.enabled !== old.enabled || String(next.offSites) !== String(old.offSites));
}
async function listProfiles() {
  const profiles = await profileStore.all();
  // The last four characters only, so the page can show which key is saved.
  return Object.fromEntries(Object.entries(profiles).map(([id, { key, ...rest }]) => [id, { ...rest, configured: !!key || id === 'custom', keyHint: key.length > 8 ? key.slice(-4) : key ? '••••' : '' }]));
}
// Test first, save only what worked, then switch to it: a wrong key never replaces a working one.
// A test takes seconds: one overtaken by a newer one, or by removing the provider, saves nothing.
// Nor does it take back a translator chosen meanwhile: `choice` counts those.
let choice = 0;
const setups = new Map(), newSetup = provider => { setups.set(provider, (setups.get(provider) || 0) + 1); return setups.get(provider); };
async function connectProfile({ provider, profile: input }) {
  const pick = ++choice, mine = newSetup(provider), overtaken = () => { if (setups.get(provider) !== mine) throw Object.assign(new Error('A newer change replaced this one.'), { code: 'cancelled' }); };
  const p = await candidateProfile(provider, input);
  const result = await translateRemote({ ...await settings(), provider }, p, testRequest, AbortSignal.timeout(patience(p.effort))).catch(error => { if (error.usage) void countSpend(provider, p, error.usage); overtaken(); throw error; });
  void countSpend(provider, p, result.usage); overtaken();
  await profileStore.set(provider, p);
  return pick === choice ? switchTo(provider) : settings();
}
async function removeProfile({ provider }) {
  if (PROVIDERS[provider]?.kind !== 'api') throw new Error('Invalid translator');
  newSetup(provider);
  await profileStore.set(provider, null);
  // Removing the translator in use falls back to the browser's own, which needs no setup.
  return (await settings()).provider === provider ? switchTo('builtin') : settings();
}
async function testProfile({ provider }) {
  const s = { ...await settings(), provider };
  const p = await profile(provider);
  const result = await translateWith(s, p, testRequest, AbortSignal.timeout(provider === 'chatgpt' ? 90000 : patience(savedEffort(provider, p))));
  void countSpend(provider, p, result.usage);
  return { text: result.segments[0].text, usage: result.usage };
}
async function providerReady({ provider }) {
  if (!PROVIDERS[provider]) throw new Error('Unknown translator');
  if (provider === 'builtin') return true;
  if (provider === 'chatgpt') { const state = await chatgpt('status'); return !!state.accounts.find(a => a.id === state.active)?.ready; }
  const p = await profile(provider); return !!(p.key || (provider === 'custom' && p.baseUrl && p.model));
}
async function chatgptCallback({ params }, sender) {
  const state = await finishLogin(sender, params);
  if (state.accounts.find(a => a.id === state.active)?.ready) await switchTo('chatgpt');
  return { connected: true };
}
const ACCOUNT_ACTIONS = {
  begin: ({ accountId, enablePlan }) => beginLogin({ accountId, enablePlan }),
  status: () => loginStatus(),
  models: ({ accountId }) => chatgpt('models', { accountId }),
  welcome: () => chatgpt('welcome'),
  cancel: () => cancelLogin(),
  focus: () => focusLogin(),
  async signOut({ accountId }) {
    cancelAll();
    const result = await chatgpt('signOut', { accountId });
    await clearLoginRule(); await broadcast(true);
    return result;
  },
  // Choosing an account or model while another translator is in use only saves the choice.
  async use({ accountId, model, effort, activate = true }) {
    if (activate) cancelAll();
    await chatgpt('use', { accountId, model, effort });
    if (activate) await switchTo('chatgpt');
    return {};
  },
};
function chatgptAccount(message) {
  if (!Object.hasOwn(ACCOUNT_ACTIONS, message.action)) throw new Error('Unknown account action');
  return ACCOUNT_ACTIONS[message.action](message);
}
function cancelWindow({ epoch }, sender) {
  for (const controller of active.get(clientOf(sender)) || []) if (controller.epoch === epoch) controller.abort();
  return {};
}
// A page's requests: those of its current translation run (one epoch) go side by side, up to
// MAX_AT_ONCE (the page asks for at most its concurrency setting); one of a new run (a reset, a
// new video, other settings) aborts the earlier run's. `work` gets the settings, which must still
// be those the page asked with, and the request's signal.
const MAX_AT_ONCE = 8;
const settingsChanged = () => Object.assign(new Error('Translation settings changed'), { code: 'settings_changed' });
async function forClient(message, sender, request, work, { enabled = true } = {}) {
  const client = clientOf(sender), running = active.get(client) || new Set();
  for (const old of running) if (old.epoch !== request.epoch) { old.abort(); running.delete(old); }
  if (running.size >= MAX_AT_ONCE) [...running][0].abort();
  const controller = new AbortController(); controller.epoch = request.epoch; running.add(controller); active.set(client, running);
  try {
    const s = await settings();
    controller.signal.throwIfAborted();
    if ((enabled && !s.enabled) || s.provider !== message.provider || s.target !== message.target) throw settingsChanged();
    return await work(s, await profile(s.provider), controller.signal);
  } finally { running.delete(controller); if (!running.size && active.get(client) === running) active.delete(client); }
}
function restoreSubtitleTrack(message, sender) {
  const request = validateWindow(message.request, 20000);
  if (request.cues.reduce((size, cue) => size + cue.text.length, 0) > 5_000_000) throw new Error('Subtitle track is too large');
  return forClient(message, sender, request, async (s, p, signal) => { const result = await restoreTrack(request, s, p, signal); signal.throwIfAborted(); return result; });
}
// A page's subtitle window: what the cache holds, the rest from the translator in use. For the
// browser's translator the page translates the rest itself and stores it with `saveBuiltin`.
function translateWindow(message, sender) {
  const request = validateWindow(message.request);
  let context;
  return forClient(message, sender, request, async (s, p, cancel) => {
    const keys = await cacheKeys(request, s, p);
    context = { provider: s.provider, model: p.model || PROVIDERS[s.provider]?.model || '', target: s.target, windowSize: request.cues.length, start: request.cues[0].start, end: request.cues.at(-1).end };
    if (message.type === 'saveBuiltin') {
      if (s.provider !== 'builtin') throw new Error('Browser translator only');
      await saveTrackLines(request, s, p, keys, validateSegments(message.segments, request.cues), cancel); return {};
    }
    const cached = await readCache(keys), missing = request.cues.filter((_, i) => !cached[i]);
    cancel.throwIfAborted();
    if (missing.length) await checkTrackStorage(request.sourceHash);
    if (!missing.length || s.provider === 'builtin') return { segments: cached.filter(Boolean), missing, cached: !missing.length };
    if (s.provider !== 'chatgpt' && !p.key && s.provider !== 'custom') throw Object.assign(new Error('Add your API key in Settings.'), { needsUser: true });
    // Each line gets its own translation. Only the translator's call has a time limit: a reply that
    // came in time is saved however long the save waits behind other writes (it was paid for).
    const timeout = AbortSignal.any([cancel, AbortSignal.timeout(s.provider === 'chatgpt' ? 100000 : patience(savedEffort(s.provider, p)))]);
    // Paid for once the reply came, whether or not its lines can be used (a wrong shape is billed too).
    let result;
    try { result = await translateWith(s, p, { ...request, cues: missing }, timeout); }
    catch (error) { if (error.usage) void countSpend(s.provider, p, error.usage); throw error; }
    const cost = PROVIDERS[s.provider].kind === 'api' ? costOf(s.provider, p.model || PROVIDERS[s.provider].model, result.usage) : null;
    // ChatGPT's worker replies are checked here; the API translators' were checked in translateRemote.
    const segments = validateSegments(result.segments, missing);
    // Saved even when cancelled meanwhile: it was paid for, and its cost belongs to the video.
    const [month, video] = await Promise.all([cost ? recordSpend(s.provider, cost).catch(() => null) : null,
      saveTrackLines(request, s, p, keys.filter((_, i) => !cached[i]), segments, null, cost?.usd || 0)]);
    return { segments: [...cached.filter(Boolean), ...segments], usage: result.usage, missing: [],
      ...(cost ? { spent: { video: video || 0, priced: cost.usd !== null, month: month ? { usd: month.usd, unpriced: month.unpriced } : null } } : {}) };
  }).catch(error => {
    if (error.code === 'subtitle_response_invalid') error.diagnostic = { ...error.diagnostic, ...context };
    throw error;
  });
}
// Translate this video again: its saved lines for the translator in use are removed first.
function clearVideo(message, sender) {
  const request = validateWindow(message.request, 20000);
  return forClient(message, sender, request, (s, p, signal) => clearTrack(request, s, p, signal), { enabled: false });
}

// Every message, with who may send it: 'ui' (the popup and settings), 'page' (a video page),
// 'any' of those two, or 'callback' (the ChatGPT sign-in callback page).
let packWrites = Promise.resolve();
const HANDLERS = {
  ping: ['any', () => ({})],
  // Languages Chrome's translator has on disk (it reports them per site; builtin.js unlocks one with a click).
  languagePacks: ['page', async () => (await chrome.storage.local.get('languagePacks')).languagePacks || []],
  languagePack: ['page', ({ target }) => {
    // A pack from English is named by its target ('fr'); from another language by both ('zh>fr', builtin.js).
    const [from, to] = String(target).includes('>') ? String(target).split('>') : ['en', target];
    if (!['en', 'zh'].includes(from) || !globalThis.SubtitleLanguages.get(to)) throw new Error('Unsupported language');
    const next = packWrites.then(async () => {
      const { languagePacks = [] } = await chrome.storage.local.get('languagePacks');
      if (!languagePacks.includes(target)) await chrome.storage.local.set({ languagePacks: [...languagePacks, target] });
      return {};
    });
    packWrites = next.catch(() => {});
    return next;
  }],
  settings: ['any', () => settings()],
  saveSettings: ['ui', saveSettings],
  savePosition: ['page', ({ subtitleOffset }) => {
    if (!Number.isFinite(subtitleOffset)) throw new Error('Invalid position');
    return updatePreferences(current => ({ ...current, subtitleOffset: Math.max(0, Math.min(.85, subtitleOffset)) }));
  }],
  // P on the video turns the pause after each line on or off.
  setPauseAfterLine: ['page', ({ on }) => saveSettings({ settings: { pauseAfterLine: on === true } })],
  // Video shortcuts may change speed only, never other privileged settings.
  setPlaybackRate: ['page', ({ playbackRate }) => {
    if (!Number.isFinite(playbackRate)) throw new Error('Invalid playback speed');
    return saveSettings({ settings: { playbackRate } });
  }],
  profiles: ['ui', listProfiles],
  connectProfile: ['ui', connectProfile],
  removeProfile: ['ui', removeProfile],
  clearCache: ['ui', async () => { cancelAll(); await clearTrackCache(); await broadcast(true); return {}; }],
  cacheFolderChanged: ['ui', async () => { cancelAll(); await broadcast(true); return {}; }],
  cacheStats: ['ui', () => cacheStats()],
  spending: ['ui', spending],
  testProfile: ['ui', testProfile],
  providerReady: ['ui', providerReady],
  chatgptCallback: ['callback', chatgptCallback],
  chatgptAccount: ['ui', chatgptAccount],
  subtitleResource: ['page', ({ url }, sender) => {
    if (!globalThis.SubtitleSites.subtitleResource(url, sender.url)) throw new Error('This player may not request that file');
    return readSubtitleResource(url);
  }],
  cancel: ['page', cancelWindow],
  restoreTrack: ['page', restoreSubtitleTrack],
  clearVideo: ['page', clearVideo],
  translateWindow: ['page', translateWindow],
  saveBuiltin: ['page', translateWindow],
  // How far the viewer got in a video whose translations are saved: for the cache's clean-up order.
  trackWatched: ['page', async ({ trackKey, kind, length, at }) => {
    const seconds = value => Number.isFinite(value) && value >= 0 && value < 86400 ? value : 0;
    if (!/^[a-f0-9]{64}$/.test(trackKey || '') || !['short', 'video'].includes(kind)) throw new Error('Invalid track');
    await trackWatched(trackKey, { kind, length: seconds(length), at: seconds(at) }); return {};
  }],
};
const REFUSED = { ui: 'Settings page only', page: 'Player only', callback: 'Unexpected sign-in callback.' };
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!message || typeof message !== 'object' || sender.id !== chrome.runtime.id || message.target === 'chatgpt-runtime') return;
  const callback = message.type === 'chatgptCallback' && pathOf(sender.url) === chrome.runtime.getURL('auth-callback.html');
  const from = isUI(sender) ? 'ui' : isPage(sender) ? 'page' : callback ? 'callback' : null;
  if (!from) return;
  (async () => {
    await profileStore.ready;
    if (!Object.hasOwn(HANDLERS, message.type)) throw new Error('Unknown message');
    const [allowed, handle] = HANDLERS[message.type];
    if (allowed !== from && !(allowed === 'any' && from !== 'callback')) throw new Error(REFUSED[allowed]);
    return handle(message, sender);
  })().then(data => respond({ ok: true, data }), error => respond({ ok: false, error: error.name === 'TimeoutError' ? 'The translator took too long to answer.' : error.message,
    // Aborted by a reset, a newer request or a settings change: nothing for the viewer to see.
    code: error.name === 'AbortError' ? 'cancelled' : error.code || '', needsUser: !!error.needsUser,
    ...(error.diagnostic ? { diagnostic: error.diagnostic } : {}) }));
  return true;
});
// A first install opens the welcome: choose a language, pin the button, play a video.
chrome.runtime.onInstalled.addListener(({ reason }) => { if (reason === 'install') void chrome.tabs.create({ url: chrome.runtime.getURL('settings.html#welcome') }); });
chrome.tabs.onRemoved.addListener(tabId => { for (const [client, running] of active) if (client.startsWith(`tab-${tabId}-`)) { for (const controller of running) controller.abort(); active.delete(client); } });
