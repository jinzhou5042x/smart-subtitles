import { $, call, settingsWrites, fillLanguages, bindRange, showSizes, bindSizeLink } from './ui.js';
import { PROVIDERS, KINDS, endpoint, effortsOf, effortFor, effortLabels, EFFORT_NAMES, modelInfo } from './translators.js';
import { CHATGPT_PERMISSIONS } from './chatgpt-permissions.js';
import { withDeadline } from './async.js';
import { cacheFolder, setCacheFolder } from './cache.js';
// Kinds of translator, each with its providers, all from the registry in translators.js.
// Every API provider shares one setup form; other kinds have a setup per provider.
const kindOf = id => PROVIDERS[id]?.kind;
const providersOf = kind => Object.keys(PROVIDERS).filter(id => kindOf(id) === kind);
const panelOf = id => kindOf(id) === 'api' ? 'cloud' : id;
let preferences = {}, profiles = {}, opened = null, editingKey = false;
let accountState = { accounts: [] }, accountsLoaded = false, selectedAccount, loginAction = null, signInError = '', loginAttempt = 0, refreshingAccount = false;

$('version').textContent = 'v' + chrome.runtime.getManifest().version;
fillLanguages($('target'));
// Replaces a select's options only when they changed, so an open list is not rebuilt under the pointer.
function fillSelect(select, items) {
  const key = JSON.stringify(items);
  if (select.dataset.items !== key) { select.dataset.items = key; select.replaceChildren(...items.map(([id, label]) => new Option(label, id))); }
}
const element = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children); return e; };
const svg = path => { const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); icon.setAttribute('viewBox', '0 0 16 16'); icon.setAttribute('aria-hidden', 'true'); icon.innerHTML = `<path d="${path}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`; return icon; };
// One grouped list per kind, one row per provider; the open row's setup unfolds beneath it.
const rows = [];
for (const [kind, { name }] of Object.entries(KINDS)) {
  const items = providersOf(kind).map(id => {
    const chevron = svg('M3.5 6L8 10.5 12.5 6'); chevron.classList.add('chevron');
    // The dot marks the translator in use; the row itself only opens its setup.
    const row = element('button', { type: 'button', className: 'option' }, element('span', { className: 'radio', ariaHidden: 'true' }), element('span', { className: 'label' }, element('span', { className: 'name' }, PROVIDERS[id].short), element('span', { className: 'sub' })), element('span', { className: 'state' }), chevron);
    row.dataset.provider = id; row.setAttribute('aria-controls', 'detail'); row.onclick = () => show(opened === id ? null : id, { focus: true });
    rows.push(row); return row;
  });
  $('kinds').append(element('div', { className: 'kind' }, element('p', { className: 'kind-name' }, name), element('div', { className: 'group' }, ...items)));
}

// Every action answers where it was taken: busy while it runs, then what happened.
// tone: '' (plain), 'busy', 'success' or 'error'.
function say(text, tone = '', out = $('result')) { out.dataset.tone = text ? tone : ''; out.textContent = text; if (out === $('result') && tone !== 'error') $('usageLimit').hidden = true; }
async function run(action, { button, out = $('result'), busy = '' } = {}) {
  say(busy, 'busy', out); if (button) { button.disabled = true; button.setAttribute('aria-busy', 'true'); }
  try { const text = await action(); say(text || '', 'success', out); }
  catch (e) { say(e.message, 'error', out); if (out === $('result')) $('usageLimit').hidden = e.code !== 'subscription_sharing_usage_limit_exceeded'; }
  finally { if (button) { button.disabled = false; button.removeAttribute('aria-busy'); } }
}

const ready = id => kindOf(id) === 'browser' || (id === 'chatgpt' ? !!accountState.accounts.find(a => a.id === accountState.active)?.ready : !!profiles[id]?.configured);
// Set up once, but its sign-in or key ended when Chrome closed.
const lapsed = id => !ready(id) && (id === 'chatgpt' ? accountsLoaded && accountState.accounts.length > 0 : !!profiles[id]);
const needs = id => kindOf(id) === 'subscription' ? 'Sign in again' : 'Key needed';
// What a row says, and its tone: in use and working, in use but stopped, set up, or nothing.
function stateOf(id) {
  if (preferences.provider === id) {
    if (id === 'chatgpt' && !accountsLoaded) return ['', ''];
    return ready(id) ? ['In use', 'active'] : [needs(id), 'warn'];
  }
  return ready(id) && kindOf(id) !== 'browser' ? ['Ready', ''] : lapsed(id) ? [needs(id), ''] : ['', ''];
}
const attention = id => preferences.provider === id && stateOf(id)[1] === 'warn';
// A row's second line: what a translator is set to once it is set up, else what it is.
function subOf(id) {
  if (id === 'chatgpt') {
    const account = accountState.accounts.find(a => a.id === accountState.active && a.ready);
    if (!account) return PROVIDERS.chatgpt.blurb;
    const model = account.models?.find(m => m.slug === account.model)?.name || account.model || '';
    return [account.email, model, account.effort && EFFORT_NAMES[account.effort]].filter(Boolean).join(' · ');
  }
  const p = profiles[id];
  if (kindOf(id) !== 'api' || !p?.configured) return PROVIDERS[id].blurb;
  if (id === 'google') return 'Cloud Translation';
  const model = p.model || PROVIDERS[id].model || '', effort = effortFor(id, model, p.effort);
  let server = ''; try { if (id === 'custom') server = new URL(p.baseUrl).host; } catch {}
  return [modelInfo(id, model)?.[1] || model, effort && EFFORT_NAMES[effort], server].filter(Boolean).join(' · ');
}
const NAMES = { builtin: 'browser translation', chatgpt: 'ChatGPT' };

// Opening a provider only shows its setup; Use, or finishing its setup, switches to it.
function render() {
  for (const row of rows) {
    const id = row.dataset.provider, [label, tone] = stateOf(id), state = row.querySelector('.state');
    row.setAttribute('aria-expanded', String(id === opened));
    row.dataset.active = String(id === preferences.provider);
    row.querySelector('.sub').textContent = subOf(id);
    state.dataset.tone = tone; state.replaceChildren(...(tone === 'active' ? [svg('M3.5 8.5l3 3 6-7')] : tone === 'warn' ? [svg('M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8zM8 5v3.4M8 10.9v.1')] : []), label);
  }
  $('detail').hidden = !opened;
  if (!opened) return;
  const row = rows.find(r => r.dataset.provider === opened);
  if (row.nextElementSibling !== $('detail')) row.after($('detail'));
  // The row says what a provider is; only the browser's own translator needs a word more.
  $('detailBlurb').textContent = 'Translates on this computer with Chrome’s built-in translator. The first time, Chrome downloads the language.';
  $('detailBlurb').hidden = kindOf(opened) !== 'browser';
  // ChatGPT's sign-in view says this itself (the account, "Sign in again").
  $('attention').hidden = !attention(opened) || kindOf(opened) !== 'api';
  $('attention').textContent = 'The saved key could not be read. Enter it again.';
  for (const panel of ['chatgpt', 'cloud']) $(panel).hidden = panelOf(opened) !== panel;
  // API providers switch with Connect; the others with Use once they are ready.
  $('useRow').hidden = kindOf(opened) === 'api' || preferences.provider === opened || !ready(opened);
  $('use').textContent = `Use ${PROVIDERS[opened].short}`;
  // Ready but not in use: switching to it is what the viewer came for (the key is tested again).
  if (kindOf(opened) === 'api') $('connect').textContent = !ready(opened) ? 'Connect' : preferences.provider === opened ? 'Save' : `Use ${PROVIDERS[opened].short}`;
}
function show(id, { focus = false } = {}) {
  const changed = opened !== id;
  if (changed) { say(''); editingKey = false; }
  opened = id;
  if (changed && kindOf(id) === 'api') renderCloud();
  render(); if (id === 'chatgpt') void refreshAccount();
  // Unfold again when moving from one provider to another.
  if (changed && id) $('detail').classList.toggle('again');
  // A key to paste is the next step for a provider without one.
  if (focus && changed && kindOf(id) === 'api' && !profiles[id]?.keyHint && id !== 'custom') $('key').focus();
}
// Esc folds the open provider and returns to its row.
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !opened || document.querySelector('dialog[open]') || e.target.tagName === 'SELECT') return;
  const row = rows.find(r => r.dataset.provider === opened); show(null); row?.focus();
});
$('use').onclick = () => run(async () => {
  const id = opened;
  preferences = await call({ type: 'saveSettings', settings: { provider: id } }); render();
  return `Now using ${NAMES[id] || PROVIDERS[id].name}.`;
}, { button: $('use') });

// Your own API key
function renderCloud() {
  const provider = opened, preset = PROVIDERS[provider], p = profiles[provider] || {};
  // A saved key shows as its last four characters; Change opens the field to replace it.
  const saved = !!p.keyHint && !editingKey;
  $('key').value = ''; $('key').hidden = saved; $('keyHint').hidden = saved;
  $('keySaved').hidden = !saved; $('keyMask').textContent = `•••• ${p.keyHint || ''}`;
  $('key').placeholder = provider === 'custom' ? 'Optional' : 'Paste your key';
  $('guide').hidden = !preset.guide; $('guide').href = preset.guide || '#';
  renderModel();
  // A provider with regions offers them by name; Other takes a URL of its own (a workspace address).
  const regions = preset.regions || [], savedUrl = p.baseUrl || '';
  $('regionRow').hidden = !regions.length;
  if (regions.length) {
    $('region').replaceChildren(...regions.map(([name, url]) => new Option(name, url)), new Option('Other…', ''));
    $('region').value = !savedUrl || regions.some(([, url]) => url === savedUrl) ? savedUrl || regions[0][1] : '';
  }
  $('baseUrl').value = savedUrl || preset.baseUrl || '';
  showServer();
  $('endpointHelp').textContent = regions.length ? 'Your workspace base URL from Model Studio.' : '';
  // Change and Remove sit with the saved key; a local server set up without a key removes from below.
  $('cancelKey').hidden = !(editingKey && p.keyHint);
  $('secureText').textContent = `Your key is encrypted on this computer and sent only to ${provider === 'custom' ? 'your server' : preset.short}. Never to us or the video site.`;
  $('removeSetup').hidden = !profiles[provider] || !!p.keyHint;
}
// Model: the provider's models by name, or Other to type one; effort: the levels that model accepts.
const listed = () => PROVIDERS[opened]?.models || [];
const chosenModel = () => listed().length && $('modelChoice').value ? $('modelChoice').value : $('model').value.trim();
function renderModel() {
  const provider = opened, preset = PROVIDERS[provider], p = profiles[provider] || {}, models = listed();
  const saved = p.model || preset.model || '';
  $('modelRow').hidden = provider === 'google';
  $('modelChoice').hidden = !models.length;
  fillSelect($('modelChoice'), [...models.map(([id, name]) => [id, name]), ['', 'Other model…']]);
  $('modelChoice').value = models.some(([id]) => id === saved) ? saved : '';
  $('model').value = saved;
  showModel(p.effort);
}
function showModel(effort = $('cloudEffort').value) {
  $('model').hidden = listed().length > 0 && !!$('modelChoice').value;
  const levels = effortsOf(opened, chosenModel());
  $('cloudEffortRow').hidden = !levels.length;
  fillSelect($('cloudEffort'), effortLabels(levels));
  if (levels.length) $('cloudEffort').value = effortFor(opened, chosenModel(), effort);
}
// Tests the key with one short line, then saves and uses it; a failing setup never replaces a working one.
function connect({ button = $('connect'), done } = {}) {
  const provider = opened, switching = preferences.provider !== provider;
  const chosen = PROVIDERS[provider].regions && $('region').value;
  let baseUrl; try { baseUrl = endpoint(provider, { baseUrl: chosen || $('baseUrl').value }); } catch (error) { say(error.message, 'error'); return; }
  // Requested directly in the click, while user activation is present.
  const permission = chrome.permissions.request({ origins: [new URL(baseUrl).origin + '/*'] });
  void run(async () => {
    if (!await permission) throw new Error('Chrome did not allow access to this server. Click Connect and choose Allow.');
    try {
      preferences = await call({ type: 'connectProfile', provider, profile: { baseUrl, model: chosenModel(), effort: $('cloudEffort').value, key: $('key').value } });
    } catch (error) { if (done) renderModel(); throw error; }   // back to what is saved
    profiles = await call({ type: 'profiles' }); editingKey = false; renderCloud(); render();
    return switching ? `Connected. Now using ${PROVIDERS[provider].name}.` : done || 'Saved.';
  }, { button, busy: 'Testing…' });
}
$('cloud').onsubmit = e => { e.preventDefault(); connect(); };
// With a working setup, a new model or effort is tested and saved at once; before it, Connect saves it.
const configured = () => !!profiles[opened]?.configured;
$('modelChoice').onchange = () => {
  if (!$('modelChoice').value) $('model').value = '';   // Other: a name of the viewer's own
  showModel();
  if (!$('modelChoice').value) { say(''); $('model').focus(); return; }
  if (configured()) connect({ button: $('modelChoice'), done: `Model: ${$('modelChoice').selectedOptions[0].text}.` });
};
$('model').oninput = () => showModel();
$('cloudEffort').onchange = () => {
  if (configured()) connect({ button: $('cloudEffort'), done: `Effort: ${EFFORT_NAMES[$('cloudEffort').value] || $('cloudEffort').value}.` });
};
const showServer = () => { const preset = PROVIDERS[opened]; $('endpointRow').hidden = !!preset?.baseUrl || (!!preset?.regions && !!$('region').value); };
$('region').onchange = () => { showServer(); if (!$('region').value) $('baseUrl').focus(); };
$('changeKey').onclick = () => { editingKey = true; say(''); renderCloud(); $('key').focus(); };
$('cancelKey').onclick = () => { editingKey = false; say(''); renderCloud(); };
const removeProfile = button => run(async () => {
  const provider = opened, wasActive = preferences.provider === provider;
  preferences = await call({ type: 'removeProfile', provider }); profiles = await call({ type: 'profiles' });
  renderCloud(); render();
  return wasActive ? 'Removed. Now using browser translation.' : 'Removed.';
}, { button });
$('remove').onclick = () => removeProfile($('remove'));
$('removeSetup').onclick = () => removeProfile($('removeSetup'));

// ChatGPT
const accountCall = (action, extra = {}) => withDeadline(call({ type: 'chatgptAccount', action, ...extra }), action === 'begin' ? 23000 : 12000, action === 'begin' ? 'ChatGPT did not open. Please try again.' : 'The connection did not respond. Reload this page and try again.');
function renderChatgpt() {
  const accounts = accountState.accounts, account = accounts.find(a => a.id === selectedAccount);
  const phase = loginAction || accountState.login?.phase || 'idle', busy = phase !== 'idle';
  const error = busy ? '' : signInError || accountState.loginError;
  const connected = !busy && !error && !!account?.sharing;
  const views = {
    permission: ['Allow the connection in Chrome', 'Choose Allow in Chrome’s prompt, near the address bar.', 'Waiting for Chrome…'],
    opening: ['Opening ChatGPT…', '', 'Opening ChatGPT…'],
    waiting: ['Finish signing in on OpenAI', 'Use your personal account in the new tab and allow plan usage.', 'Waiting for sign-in…'],
    verifying: ['Finishing sign-in…', '', 'Finishing sign-in…'],
    cancelling: ['Cancelling sign-in…', '', 'Cancelling…'],
  };
  // [title, detail, button]. A returning account is named by itself with one button; a first
  // connection is just the button. Titles appear only for progress and problems.
  const name = account?.email || 'Your ChatGPT account';
  const view = views[phase] || (error ? ['Could not connect', error, 'Try again']
    : account?.connected && account.plan === 'denied' ? ['Plan usage was not allowed', 'Work accounts cannot share their plan. Use another account and pick your personal one.', 'Try again']
    : account?.connected ? [name, 'Allow plan usage to translate with it.', 'Continue']
    : account ? [name, '', 'Sign in again']
    : ['', '', 'Continue with ChatGPT']);
  $('loginPanel').hidden = connected; $('chatgptReady').hidden = !connected;
  $('loginPanel').dataset.state = busy ? phase : error ? 'error' : 'idle';
  $('accountStatus').textContent = view[0]; $('loginDetail').textContent = view[1];
  $('signin').textContent = view[2]; $('signin').disabled = busy; $('signin').hidden = phase === 'waiting';
  $('returnLogin').hidden = phase !== 'waiting';
  $('cancelLogin').hidden = !busy; $('cancelLogin').disabled = phase === 'cancelling';
  const back = accounts.find(a => a.id === accountState.active && a.sharing);
  $('otherAccount').hidden = busy || !(account || back);
  $('otherAccount').textContent = account ? 'Use another account' : `Back to ${back?.email || 'the connected account'}`;
  $('personalNote').hidden = busy || !!account;
  if (connected) {
    const options = [...accounts.map(a => [a.id, `${a.email || 'ChatGPT account'} · ${a.id.slice(-6)}`]), ['', 'Add another account…']];
    fillSelect($('account'), options);
    $('account').value = selectedAccount;
    const models = [...(account.models.some(m => m.slug === account.model) ? [] : [['', 'Choose a model']]), ...account.models.map(m => [m.slug, m.name])];
    fillSelect($('chatgptModel'), models);
    if (document.activeElement !== $('chatgptModel')) $('chatgptModel').value = account.models.some(m => m.slug === account.model) ? account.model : '';
    // Effort: the levels the chosen model accepts; Low is the default and the fastest for subtitles.
    const efforts = account.models.find(m => m.slug === account.model)?.efforts || [];
    $('effortRow').hidden = !efforts.length;
    fillSelect($('chatgptEffort'), effortLabels(efforts));
    if (document.activeElement !== $('chatgptEffort') && efforts.length) $('chatgptEffort').value = efforts.includes(account.effort) ? account.effort : efforts[0];
    $('testChatgpt').disabled = !account.ready || account.id !== accountState.active;
  }
}
async function refreshAccount() {
  if (refreshingAccount) return;
  refreshingAccount = true;
  try {
    const previousActive = accountState.active;
    accountState = await accountCall('status'); accountsLoaded = true;
    if (selectedAccount === undefined || (accountState.active && accountState.active !== previousActive)) selectedAccount = accountState.active || (accountState.accounts.length === 1 ? accountState.accounts[0].id : '');
    const active = accountState.accounts.find(a => a.id === accountState.active);
    if (active?.ready && !active.welcomed) {
      preferences = await call({ type: 'settings' });
      opened = 'chatgpt'; say('Connected. Now using ChatGPT.', 'success');
      await accountCall('welcome'); active.welcomed = true;
    }
    render(); renderChatgpt();
  } catch (e) { signInError = e.message; renderChatgpt(); }
  finally { refreshingAccount = false; }
}
$('signin').onclick = () => {
  if (loginAction || accountState.login) return;
  const attempt = ++loginAttempt;
  signInError = ''; loginAction = 'permission'; say(''); renderChatgpt();
  // Start the permission request synchronously in the click; preserve user activation.
  let permission;
  try { permission = chrome.permissions.request(CHATGPT_PERMISSIONS); }
  catch (e) { loginAction = null; signInError = e.message; renderChatgpt(); return; }
  void (async () => {
    try {
      const allowed = await withDeadline(permission, 45000, 'Chrome is still waiting for permission. Close its prompt, then try again.');
      if (attempt !== loginAttempt) return;
      if (!allowed) throw new Error('Connection permission was declined. Try again and choose Allow in Chrome’s prompt.');
      loginAction = 'opening'; renderChatgpt();
      const account = accountState.accounts.find(a => a.id === selectedAccount);
      await accountCall('begin', { accountId: selectedAccount || '', enablePlan: !!account?.connected && !account.sharing });
    } catch (e) { if (attempt === loginAttempt) signInError = e.message; }
    finally { if (attempt === loginAttempt) { loginAction = null; await refreshAccount(); renderChatgpt(); } }
  })();
};
$('cancelLogin').onclick = async () => {
  ++loginAttempt; loginAction = 'cancelling'; signInError = ''; renderChatgpt();
  try { await accountCall('cancel'); say('Sign-in cancelled.'); }
  catch (e) { signInError = e.message; }
  finally { loginAction = null; await refreshAccount(); renderChatgpt(); }
};
$('returnLogin').onclick = async () => { try { await accountCall('focus'); } catch (e) { signInError = e.message; await refreshAccount(); } };
$('otherAccount').onclick = () => {
  signInError = ''; say('');
  selectedAccount = accountState.accounts.some(a => a.id === selectedAccount) ? '' : accountState.active;
  renderChatgpt();
};
// Choosing an account, model or effort while ChatGPT is not in use only saves it; Use switches.
// Returns whether ChatGPT is the translator in use.
async function useChatgpt(choice) {
  const using = preferences.provider === 'chatgpt';
  await accountCall('use', { ...choice, activate: using });
  preferences = await call({ type: 'settings' }); await refreshAccount();
  return using;
}
$('account').onchange = () => run(async () => {
  signInError = ''; selectedAccount = $('account').value;
  const account = accountState.accounts.find(a => a.id === selectedAccount);
  if (!account?.ready) { renderChatgpt(); return ''; }
  return await useChatgpt({ accountId: account.id, model: account.model }) ? `Now using ${account.email || 'this account'}.` : 'Account selected.';
});
$('chatgptModel').onchange = () => run(async () => {
  if (!$('chatgptModel').value) return '';
  const name = $('chatgptModel').selectedOptions[0].text;
  await useChatgpt({ accountId: selectedAccount, model: $('chatgptModel').value });
  return `Model: ${name}.`;
});
$('chatgptEffort').onchange = () => run(async () => {
  const effort = $('chatgptEffort').value;
  await useChatgpt({ accountId: selectedAccount, model: $('chatgptModel').value, effort });
  return `Effort: ${EFFORT_NAMES[effort] || effort}.`;
});
$('signout').onclick = () => run(async () => {
  const r = await accountCall('signOut', { accountId: selectedAccount });
  if (preferences.provider === 'chatgpt') { preferences = await call({ type: 'saveSettings', settings: { provider: 'builtin' } }); await refreshAccount(); return `${r.message} Now using browser translation.`; }
  await refreshAccount(); return r.message;
}, { button: $('signout') });
$('testChatgpt').onclick = () => run(async () => `Connected: ${(await call({ type: 'testProfile', provider: 'chatgpt' })).text}`, { button: $('testChatgpt'), busy: 'Testing…' });

// Subtitles
$('target').onchange = () => run(async () => {
  preferences = await call({ type: 'saveSettings', settings: { target: $('target').value } });
  renderPreview();
  return `Subtitles now in ${$('target').selectedOptions[0].text}.`;
}, { out: $('targetResult') });
for (const name of ['fontSize', 'originalFontSize']) bindRange(name, next => { preferences = next; }, e => say(e.message, 'error', $('subtitlesResult')));
bindSizeLink(next => { preferences = next; renderPreview(); say(next.linkSizes ? 'Both lines now share one size.' : 'Translation and original now have their own sizes.', 'success', $('subtitlesResult')); }, e => say(e.message, 'error', $('subtitlesResult')));
// The preview draws the overlay's two lines as they look on a 1280-pixel-wide player: the
// translation and the original each at its own chosen size, each shrunk to fit one line as on the video.
const SAMPLES = { 'zh-CN': '我觉得我们今晚不该去那里。', 'zh-TW': '我覺得我們今晚不該去那裡。', yue: '我覺得我哋今晚唔應該去嗰度。', ja: '今夜はそこに行かないほうがいいと思う。',
  ko: '오늘 밤에는 거기 가지 않는 게 좋겠어.', es: 'No creo que debamos ir allí esta noche.', fr: 'Je ne pense pas qu’on devrait y aller ce soir.', de: 'Ich finde, wir sollten heute Abend nicht dorthin gehen.',
  it: 'Non credo che dovremmo andarci stasera.', pt: 'Acho que não devíamos ir lá hoje à noite.', ru: 'Не думаю, что нам стоит идти туда сегодня.', vi: 'Tôi nghĩ tối nay chúng ta không nên đến đó.' };
function renderPreview() {
  const size = Number($('fontSize').value) || preferences.fontSize, originalSize = preferences.linkSizes !== false ? size : Number($('originalFontSize').value) || preferences.originalFontSize || size;
  const screen = $('preview'), width = screen.clientWidth, scale = width / 1280 || 0.4;
  const language = globalThis.SubtitleLanguages.get(preferences.target);
  $('previewTranslated').textContent = SAMPLES[preferences.target] || `${language?.name || 'Translation'}: the translation appears here.`;
  for (const [line, px] of [[$('previewTranslated'), size], [$('previewOriginal'), originalSize]]) {
    line.style.fontSize = `${px * scale}px`;
    if (width && line.scrollWidth > width * 0.92) line.style.fontSize = `${px * scale * width * 0.92 / line.scrollWidth}px`;
  }
}
for (const name of ['fontSize', 'originalFontSize']) $(name).addEventListener('input', () => renderPreview());
new ResizeObserver(() => renderPreview()).observe($('preview'));
function renderSubtitles() {
  if (document.activeElement !== $('target')) $('target').value = preferences.target;
  showSizes(preferences);
  renderPreview();
  for (const key of ['exportTimestamps', 'exportTranslation']) $(key).checked = !!preferences[key];
}
for (const key of ['exportTimestamps', 'exportTranslation']) $(key).onchange = () => run(async () => {
  preferences = await call({ type: 'saveSettings', settings: { [key]: $(key).checked } });
  return `${key === 'exportTimestamps' ? 'Timestamps' : 'Translation'} ${preferences[key] ? 'included in' : 'excluded from'} TXT export.`;
}, { out: $('exportResult') });

// Saved translations
let folderHandle = null;
async function refreshFolder() {
  folderHandle = await cacheFolder();
  const permission = folderHandle ? await folderHandle.queryPermission({ mode: 'readwrite' }).catch(() => 'denied') : '';
  $('cacheFolderStatus').textContent = folderHandle ? `${folderHandle.name ? `Folder “${folderHandle.name}”` : 'A folder'} · ${permission === 'granted' ? 'connected' : 'reconnect to continue'}` : 'This browser';
  $('reconnectFolder').hidden = !folderHandle || permission === 'granted';
  $('browserStorage').hidden = !folderHandle;
  $('chooseFolder').textContent = folderHandle ? 'Change…' : 'Choose folder…';
}
$('chooseFolder').onclick = () => run(async () => {
  if (typeof showDirectoryPicker !== 'function') throw new Error('This Chrome version cannot select a database folder. Update Chrome, or use browser storage.');
  let handle;
  try { handle = await showDirectoryPicker({ id: 'subtitle-database', mode: 'readwrite' }); }
  catch (error) { if (error.name === 'AbortError') return ''; throw error; }
  await setCacheFolder(handle); await call({ type: 'cacheFolderChanged' }); await refreshCache();
  return 'Database folder connected. Saved subtitles will be reused automatically.';
}, { button: $('chooseFolder'), out: $('databaseResult'), busy: 'Choosing database folder…' });
$('reconnectFolder').onclick = () => run(async () => {
  if (!folderHandle || await folderHandle.requestPermission({ mode: 'readwrite' }) !== 'granted') throw new Error('Allow access to reconnect your subtitle database.');
  await call({ type: 'cacheFolderChanged' }); await refreshCache(); return 'Database folder reconnected.';
}, { button: $('reconnectFolder'), out: $('databaseResult'), busy: 'Reconnecting…' });
$('browserStorage').onclick = () => run(async () => {
  await setCacheFolder(null); await call({ type: 'cacheFolderChanged' }); await refreshCache();
  return 'Now using browser storage. Your folder files have been kept.';
}, { button: $('browserStorage'), out: $('databaseResult'), busy: 'Switching storage…' });
async function refreshCache() {
  try {
    await refreshFolder();
    const stats = await call({ type: 'cacheStats' });
    $('cacheBytes').textContent = stats.count ? `${stats.count.toLocaleString('en-US')} lines · ${(stats.bytes / 1048576).toFixed(1)} MB` : 'None yet';
    $('clear').disabled = !stats.count && !folderHandle;
  } catch { $('cacheBytes').textContent = 'Unavailable'; }
}
$('clear').onclick = () => $('clearDialog').showModal();
$('cancelClear').onclick = () => $('clearDialog').close();
$('confirmClear').onclick = () => { $('clearDialog').close(); void run(async () => { await call({ type: 'clearCache' }); await refreshCache(); return 'Saved translations cleared.'; }, { button: $('clear'), out: $('databaseResult'), busy: 'Clearing…' }); };

// Keep the page in step with the popup and with sign-in finishing in another tab.
setInterval(async () => {
  if (document.hidden) return;
  // A read that a change on this page overtook would put back the value from before it.
  try { const before = settingsWrites(), latest = await call({ type: 'settings' }); if (before >= 0 && before === settingsWrites()) { preferences = latest; renderSubtitles(); render(); } } catch {}
  if (opened === 'chatgpt' || accountState.login || loginAction || preferences.provider === 'chatgpt') void refreshAccount();
}, 2000);
setInterval(() => { if (!document.hidden) void refreshCache(); }, 15000);
try {
  [preferences, profiles] = await Promise.all([call({ type: 'settings' }), call({ type: 'profiles' })]);
  renderSubtitles(); void refreshCache();
  if (preferences.provider === 'chatgpt') await refreshAccount(); else void refreshAccount();
  // Open what was asked for; without a request, the translator in use when it needs the viewer.
  const requested = location.hash.slice(1);
  show(PROVIDERS[requested] ? requested : attention(preferences.provider) ? preferences.provider : null);
  if (requested === 'database') $('databaseHeading').scrollIntoView({ block: 'start' });
} catch (e) { say(e.message, 'error', $('subtitlesResult')); }
