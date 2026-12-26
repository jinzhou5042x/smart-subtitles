import { $, call, settingsWrites, fillLanguages, bindRange, showRange, onChoose, choice } from './ui.js';
import { DEFAULTS, CHATGPT_PERMISSIONS, PROVIDERS, KINDS, COLOR_NAMES, isColor, BACKING_NAMES, FONT_NAMES, WEIGHT_NAMES, EDGE_NAMES, endpoint, effortsOf, effortFor, savedEffort, recommendedEffort, effortLabels, EFFORT_NAMES, modelInfo, money, aboutMoney, episodeCost, PRICES_CHECKED } from './translators.js';
import './sites.js';
import RESULTS from './benchmark-results.js';
import { renderBenchmark } from './benchmark.js';
import { withDeadline } from './network.js';
import { cacheFolder, setCacheFolder } from './cache.js';
// Kinds of translator, each with its providers, all from the registry in translators.js.
// Every API provider shares one setup form; other kinds have a setup per provider.
const kindOf = id => PROVIDERS[id]?.kind;
const providersOf = kind => Object.keys(PROVIDERS).filter(id => kindOf(id) === kind);
const panelOf = id => kindOf(id) === 'api' ? 'cloud' : id;
let preferences = {}, profiles = {}, opened = null, editingKey = false;
// What the viewer typed in a provider's form and has not saved: kept when the form folds or another
// provider opens, so nothing typed is lost; gone once saved.
const drafts = {};
// Chrome's own translator exists only in desktop Chrome with the Translator API.
const builtinAvailable = typeof globalThis.Translator !== 'undefined';
let accountState = { accounts: [] }, accountsLoaded = false, selectedAccount, loginAction = null, signInError = '', loginAttempt = 0, refreshingAccount = false, accountUnread = false;
// What failed for a provider whose setup is no longer the open one: said when it is opened again.
const notes = {};

$('version').textContent = 'v' + chrome.runtime.getManifest().version;
fillLanguages($('target'));
for (const o of document.querySelectorAll('#concurrency option')) o.replaceWith(choice(o.text, o.value));
// Replaces a select's options only when they changed, so an open list is not rebuilt under the pointer.
function fillSelect(select, items) {
  const key = JSON.stringify(items);
  if (select.dataset.items !== key) { select.dataset.items = key; select.replaceChildren(...items.map(([id, label]) => choice(label, id))); }
}
const element = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children); return e; };
const svg = path => { const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); icon.setAttribute('viewBox', '0 0 16 16'); icon.setAttribute('aria-hidden', 'true'); icon.innerHTML = `<path d="${path}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`; return icon; };
// One grouped list per kind, one row per provider; the open row's setup unfolds beneath it.
const rows = [];
for (const [kind, { name, blurb }] of Object.entries(KINDS)) {
  const items = providersOf(kind).map(id => {
    const chevron = svg('M3.5 6L8 10.5 12.5 6'); chevron.classList.add('chevron');
    // The dot marks the translator in use; the row itself only opens its setup.
    const row = element('button', { type: 'button', className: 'option' }, element('span', { className: 'radio', ariaHidden: 'true' }), element('span', { className: 'label' }, element('span', { className: 'name' }, PROVIDERS[id].short), element('span', { className: 'sub' })), element('span', { className: 'price' }), element('span', { className: 'state' }), chevron);
    row.dataset.provider = id; row.setAttribute('aria-controls', 'detail'); row.onclick = () => show(opened === id ? null : id, { focus: true });
    rows.push(row); return row;
  });
  const heading = element('h3', { className: 'kind-name', id: `kind-${kind}` }, name, element('span', { className: 'kind-blurb' }, blurb));
  // The keys stand in two columns of their own: a setup opens in its own column, under its own line, and moves nothing beside it.
  const half = Math.ceil(items.length / 2), columns = kind === 'api' ? [items.slice(0, half), items.slice(half)] : [items];
  const group = element('div', { className: 'group', role: 'group' }, ...columns.map(column => element('div', { className: 'column' }, ...column))); group.setAttribute('aria-labelledby', heading.id);
  $(kind === 'api' ? 'apiKinds' : 'kinds').append(element('div', { className: 'kind' }, heading, group));
}

// Every action answers where it was taken: busy while it runs, then what happened.
// tone: '' (plain), 'busy', 'success' or 'error'.
function say(text, tone = '', out = $('result')) { out.dataset.tone = text ? tone : ''; out.textContent = text; if (out === $('result') && tone !== 'error') $('usageLimit').hidden = true; }
const runs = new WeakMap(), clears = new WeakMap(), jobs = new Map();   // jobs: what still runs for each provider
async function run(action, { button, out = $('result'), busy = '' } = {}) {
  // The providers share one setup form: an answer that comes after another one was opened is kept for its own.
  const at = opened, mine = () => out !== $('result') || opened === at, focused = document.activeElement === button, id = {};
  clearTimeout(clears.get(out)); say(busy, 'busy', out);
  if (button) { hold(button, id); if (out === $('result')) jobs.set(at, { button, id, busy }); }
  try {
    const text = await action();
    if (mine()) say(text || '', 'success', out);
    // On a section's own line, what only confirms goes away again.
    if (out !== $('result')) clears.set(out, setTimeout(() => { if (out.dataset.tone === 'success') say('', '', out); }, 6000));
  } catch (e) {
    // Overtaken by a newer change, which says what happened.
    if (e.code === 'cancelled') { if (mine() && out.dataset.tone === 'busy' && jobs.get(at)?.id === id) say('', '', out); }
    else if (mine()) { say(e.message, 'error', out); if (out === $('result')) $('usageLimit').hidden = e.code !== 'subscription_sharing_usage_limit_exceeded'; }
    else if (at) notes[at] = e.message;
  } finally {
    if (jobs.get(at)?.id === id) jobs.delete(at);
    if (button && runs.get(button) === id) {
      release(button);
      // A disabled button loses the keyboard's place: given back, or to its translator's line when it is gone.
      if (focused && document.activeElement === document.body) (button.disabled || !button.offsetParent ? rows.find(r => r.dataset.provider === opened) : button)?.focus({ preventScroll: true });
    }
  }
}
function hold(button, id) { runs.set(button, id); button.disabled = true; button.setAttribute('aria-busy', 'true'); }
function release(button) { runs.delete(button); button.disabled = false; button.removeAttribute('aria-busy'); }

const ready = id => kindOf(id) === 'browser' ? builtinAvailable : (id === 'chatgpt' ? !!accountState.accounts.find(a => a.id === accountState.active)?.ready : !!profiles[id]?.configured);
// Set up once, but its sign-in or key ended when Chrome closed.
const lapsed = id => !ready(id) && (id === 'chatgpt' ? accountsLoaded && accountState.accounts.length > 0 : !!profiles[id]);
const needs = id => kindOf(id) === 'subscription' ? 'Sign in again' : 'Key needed';
// What a row says, and its tone: in use and working, in use but stopped, set up, or nothing.
function stateOf(id) {
  if (preferences.provider === id) {
    if (id === 'chatgpt' && !accountsLoaded) return accountUnread ? ['Could not check', 'warn'] : ['', ''];
    return ready(id) ? ['In use', 'active'] : [needs(id), 'warn'];
  }
  if (kindOf(id) === 'browser' && !builtinAvailable) return ['Not available', ''];
  return ready(id) && kindOf(id) !== 'browser' ? ['Ready', ''] : lapsed(id) ? [needs(id), ''] : ['', ''];
}
const attention = id => preferences.provider === id && stateOf(id)[1] === 'warn';
// What an API translator cost this month (background.js recordSpend), for its row: '' when nothing yet.
let spending = { month: '', byProvider: {} };
const monthName = () => spending.month ? new Date(`${spending.month}-15`).toLocaleString('en', { month: 'long' }) : '';
function spendOf(id) {
  const s = spending.byProvider[id]; if (kindOf(id) !== 'api' || !s?.requests) return '';
  if (s.usd > 0 || !s.unpriced) return `${aboutMoney(s.usd)} this month`;
  const tokens = (s.input || 0) + (s.cached || 0) + (s.output || 0);
  return `${tokens.toLocaleString()} tokens this month`;
}
const spendNote = id => !spendOf(id) ? '' : !spending.byProvider[id].usd && spending.byProvider[id].unpriced ? 'No price is known for this model, so its tokens are counted.' : `The month’s figure is our estimate, with prices checked ${PRICES_CHECKED}${spending.byProvider[id]?.unpriced ? ' (a model with no known price is not in it)' : ''}; your bill from ${PROVIDERS[id].company || PROVIDERS[id].short} is exact.`;
async function refreshSpending() { try { spending = await call({ type: 'spending' }); } catch {} }
// A row's second line: what a translator is set to once it is set up, else what it is.
function subOf(id) {
  if (id === 'chatgpt') {
    const account = accountState.accounts.find(a => a.id === accountState.active && a.ready);
    if (!account) return PROVIDERS.chatgpt.blurb;
    const model = account.models?.find(m => m.slug === account.model)?.name || account.model || '';
    return [account.email, model, account.effort && EFFORT_NAMES[account.effort]].filter(Boolean).join(' · ');
  }
  const p = profiles[id];
  if (kindOf(id) === 'browser' && !builtinAvailable) return 'Needs an up-to-date Chrome on a computer.';
  // Before it is set up: a price says more than who bills; what remains to say is in the setup.
  if (kindOf(id) === 'api' && !p?.configured) return PROVIDERS[id].row || '';
  if (kindOf(id) !== 'api') return PROVIDERS[id].blurb;
  if (id === 'google') return 'Cloud Translation';
  const model = p.model || PROVIDERS[id].model || '', effort = savedEffort(id, p);
  let server = ''; try { if (id === 'custom') server = new URL(p.baseUrl).host; } catch {}
  // The row says the provider already: "Opus 5.6", not "Claude Opus 5.6".
  return [(modelInfo(id, model)?.[1] || model).replace(`${PROVIDERS[id].short} `, ''), effort && EFFORT_NAMES[effort], server].filter(Boolean).join(' · ');
}
// What an episode costs, from its cheapest model to its dearest; '' once it is set up (its line names the model).
function priceOf(id) {
  if (kindOf(id) !== 'api' || profiles[id]?.configured) return '';
  const costs = (id === 'google' ? [['']] : PROVIDERS[id].models || []).map(([model]) => episodeCost(id, model)).filter(c => c !== null).map(c => Math.max(c, 0.01)).sort((a, b) => a - b);
  const low = money(costs[0]), high = money(costs.at(-1));
  return !costs.length ? '' : low === high ? low : `${low} – ${high}`;
}
const subWithSpend = id => [subOf(id), spendOf(id)].filter(Boolean).join(' · ');

// Opening a provider only shows its setup; Use, or finishing its setup, switches to it.
function render() {
  for (const row of rows) {
    const id = row.dataset.provider, [label, tone] = stateOf(id), state = row.querySelector('.state');
    row.setAttribute('aria-expanded', String(id === opened));
    row.dataset.active = String(id === preferences.provider);
    row.querySelector('.sub').textContent = subWithSpend(id); row.querySelector('.sub').title = spendNote(id);
    row.querySelector('.price').textContent = label ? '' : priceOf(id);
    state.dataset.tone = tone; state.replaceChildren(...(tone === 'active' ? [svg('M3.5 8.5l3 3 6-7')] : tone === 'warn' ? [svg('M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8zM8 5v3.4M8 10.9v.1')] : []), label);
  }
  renderChart();
  $('detail').hidden = !opened;
  if (!opened) return;
  const row = rows.find(r => r.dataset.provider === opened);
  if (row.nextElementSibling !== $('detail')) row.after($('detail'));
  // What the row has no room for: how Chrome works, who bills, what a free tier means.
  $('detailBlurb').textContent = kindOf(opened) === 'api' ? PROVIDERS[opened].blurb : 'Translates on this computer with Chrome’s built-in translator. The first time, Chrome downloads the language.';
  $('detailBlurb').hidden = kindOf(opened) === 'subscription' || opened === 'custom';
  // How the month's figure was made, in words anyone can reach, not only under the pointer.
  $('spendNote').textContent = spendNote(opened);
  // ChatGPT's sign-in view says this itself (the account, "Sign in again").
  $('attention').hidden = !attention(opened) || kindOf(opened) !== 'api';
  $('attention').textContent = opened === 'custom' ? 'This server’s setup could not be read. Enter it again.' : 'The saved key could not be read. Paste it again.';
  for (const panel of ['chatgpt', 'cloud']) $(panel).hidden = panelOf(opened) !== panel;
  // API providers switch with Connect; the others with Use once they are ready.
  $('useRow').hidden = kindOf(opened) === 'api' || preferences.provider === opened || !ready(opened);
  $('use').textContent = `Use ${PROVIDERS[opened].short}`;
  // ChatGPT, signed in: Use comes first, before Test and Sign out.
  if (opened === 'chatgpt') $('chatgptActions').prepend($('useRow')); else if ($('useRow').parentNode !== $('detail')) $('result').before($('useRow'));
  // Ready but not in use: switching to it is what the viewer came for (the key is tested again).
  if (kindOf(opened) === 'api') $('connect').textContent = !ready(opened) ? 'Connect' : preferences.provider === opened ? 'Save' : `Use ${PROVIDERS[opened].short}`;
}
let settling = null;
function show(id, { focus = false } = {}) {
  const changed = opened !== id, row = rows.find(r => r.dataset.provider === (id || opened)), top = row?.getBoundingClientRect().top;
  if (changed) {
    keepDraft(); say('');
    // The form is shared: a question, a test still running or an answer of the last one does not carry over.
    for (const id of ['remove', 'removeSetup', 'signout']) disarm($(id));
    for (const id of ['connect', 'modelChoice', 'cloudEffort', 'use']) release($(id));
    const job = jobs.get(id); if (job) hold(job.button, job.id);
    editingKey = !!drafts[id]?.key || (attention(id) && kindOf(id) === 'api' && id !== 'custom');
  }
  opened = id;
  if (changed && kindOf(id) === 'api') renderCloud();
  if (changed && jobs.get(id)) say(jobs.get(id).busy, 'busy');
  if (changed && notes[id]) { say(notes[id], 'error'); delete notes[id]; }
  render(); if (id === 'chatgpt') void refreshAccount();
  // The second click of a double click must not land on a list of the setup that just opened.
  if (focus && changed && id) { $('detail').style.pointerEvents = 'none'; clearTimeout(settling); settling = setTimeout(() => { $('detail').style.pointerEvents = ''; }, 350); }
  // The line that was clicked stays under the pointer when a setup above it closes.
  if (focus && row) scrollBy({ top: row.getBoundingClientRect().top - top, behavior: 'instant' });
  // A key to paste is the next step for a provider without one.
  if (focus && changed && kindOf(id) === 'api' && (!profiles[id]?.keyHint || editingKey) && id !== 'custom') {
    $('key').focus({ preventScroll: true });
    if ($('key').getBoundingClientRect().bottom > innerHeight) $('key').scrollIntoView({ block: 'nearest' });
  }
}
function keepDraft() {
  if (kindOf(opened) !== 'api') return;
  const draft = { key: $('key').value, model: $('model').value, baseUrl: $('baseUrl').value };
  if (draft.key || draft.model !== (profiles[opened]?.model || PROVIDERS[opened].model || '') || draft.baseUrl !== (profiles[opened]?.baseUrl || PROVIDERS[opened].baseUrl || '')) drafts[opened] = draft; else delete drafts[opened];
}
// Esc folds the open provider and returns to its row (what was typed is kept for when it opens again).
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !opened || document.querySelector('dialog[open]') || e.target.closest?.('select')) return;
  const row = rows.find(r => r.dataset.provider === opened); show(null); row?.focus();
});
$('use').onclick = () => run(async () => {
  const id = opened;
  preferences = await call({ type: 'saveSettings', settings: { provider: id } }); render();
  return `Now using ${PROVIDERS[id].short}.`;
}, { button: $('use') });

// Your own API key
function renderCloud() {
  const provider = opened, preset = PROVIDERS[provider], p = profiles[provider] || {};
  // A saved key shows as its last four characters; Change opens the field to replace it.
  const saved = !!p.keyHint && !editingKey;
  const draft = drafts[provider] || {};
  $('key').value = draft.key || ''; $('key').hidden = saved; $('keyHint').hidden = saved;
  $('keySaved').hidden = !saved; $('keyMask').textContent = `•••• ${p.keyHint || ''}`;
  $('key').placeholder = provider === 'custom' ? 'Optional' : 'Paste your key';
  $('guide').hidden = !preset.guide; $('guide').href = preset.guide || '#';
  renderModel();
  // A provider with regions offers them by name; Other takes a URL of its own (a workspace address).
  const regions = preset.regions || [], savedUrl = p.baseUrl || '';
  $('regionRow').hidden = !regions.length;
  if (regions.length) {
    $('region').replaceChildren(...regions.map(([name, url]) => choice(name, url)), new Option('Other…', ''));
    $('region').value = !savedUrl || regions.some(([, url]) => url === savedUrl) ? savedUrl || regions[0][1] : '';
  }
  $('baseUrl').value = draft.baseUrl ?? (savedUrl || preset.baseUrl || '');
  if (draft.model !== undefined) $('model').value = draft.model;
  showServer();
  // Other or local server: the server first (the one thing it needs), then its model, then a key if it wants one.
  const custom = provider === 'custom', fields = $('cloudFields');
  if (custom) fields.prepend($('endpointRow')); else fields.append($('endpointRow'));
  $('baseUrl').placeholder = custom ? 'http://localhost:11434/v1' : regions.length ? 'https://….aliyuncs.com/compatible-mode/v1' : 'https://your-provider.example/v1';
  $('model').placeholder = custom ? 'For example llama3.1' : 'Model name from your provider';
  $('endpointHelp').textContent = regions.length ? 'Your workspace address from Model Studio.' : custom ? 'Any OpenAI-compatible server. For a model on this computer (for example Ollama or LM Studio), its http://localhost address.' : '';
  // Change and Remove sit with the saved key; a local server set up without a key removes from below.
  $('cancelKey').hidden = !(editingKey && p.keyHint);
  $('secureText').textContent = `Your key is encrypted on this computer and sent only to ${provider === 'custom' ? 'your server' : preset.company || preset.short}, never to us or the video site.`;
  $('secure').hidden = custom && !p.keyHint && !$('key').value;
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
  fillSelect($('modelChoice'), [...models.map(([id, name]) => { const usd = RESULTS?.models.find(m => m.provider === provider && m.model === id)?.usd ?? episodeCost(provider, id); return [id, usd === null ? name : `${name} · ${aboutMoney(usd)}`]; }), ['', 'Other model…']]);
  $('modelChoice').value = models.some(([id]) => id === saved) ? saved : '';
  $('model').value = saved;
  showModel(p.model ? savedEffort(provider, p) : '');   // '' is the recommended one, never the level left in the list by another provider
}
function showModel(effort = $('cloudEffort').value) {
  $('model').hidden = listed().length > 0 && !!$('modelChoice').value;
  const levels = effortsOf(opened, chosenModel());
  $('cloudEffortRow').hidden = !levels.length;
  fillSelect($('cloudEffort'), effortLabels(levels, recommendedEffort(opened, chosenModel())));
  if (levels.length) $('cloudEffort').value = effortFor(opened, chosenModel(), effort);
}
// Tests the key with one short line, then saves and uses it; a failing setup never replaces a working one.
function connect({ button = $('connect'), done } = {}) {
  const provider = opened, switching = preferences.provider !== provider;
  const chosen = PROVIDERS[provider].regions && $('region').value;
  // Nothing to test without a key: said before Chrome asks for access to the server.
  if (provider !== 'custom' && !$('key').value.trim() && !profiles[provider]?.keyHint) { say('Paste your API key first.', 'error'); $('key').focus(); return; }
  let baseUrl; try { baseUrl = endpoint(provider, { baseUrl: chosen || $('baseUrl').value }); } catch (error) { say(error.message, 'error'); if (!$('endpointRow').hidden) $('baseUrl').focus(); return; }
  // Requested directly in the click, while user activation is present.
  const permission = chrome.permissions.request({ origins: [new URL(baseUrl).origin + '/*'] });
  const sent = { model: chosenModel(), effort: $('cloudEffort').value, key: $('key').value }, form = () => JSON.stringify([$('key').value, chosenModel(), $('baseUrl').value]), before = form(), typed = { model: $('model').value, baseUrl: $('baseUrl').value };
  // What was typed or chosen while this one was tested stays in the form.
  const untouched = () => form() === before && !$('modelChoice').dataset.pending && !$('cloudEffort').dataset.pending;
  void run(async () => {
    if (!await permission) throw new Error('Chrome did not allow access to this server. Try again and choose Allow.');
    try {
      preferences = await call({ type: 'connectProfile', provider, profile: { baseUrl, ...sent } });
    } catch (error) { if (done && opened === provider && error.code !== 'cancelled' && untouched()) renderModel(); throw error; }   // back to what is saved
    profiles = await call({ type: 'profiles' });
    const draft = drafts[provider];
    if (opened !== provider) { if (draft && draft.key === sent.key && draft.model === typed.model && draft.baseUrl === typed.baseUrl) delete drafts[provider]; }
    else if (untouched()) { delete drafts[provider]; editingKey = false; renderCloud(); }
    render();
    return switching && preferences.provider === provider ? `Connected. Now using ${PROVIDERS[provider].short}.` : done || 'Saved.';
  }, { button, busy: done ? 'Testing the new choice with one line…' : 'Testing with one line…' });
}
$('cloud').onsubmit = e => { e.preventDefault(); connect(); };
// With a working setup, a new model or effort is tested and saved at once; before it, Connect saves it.
const configured = () => !!profiles[opened]?.configured;
// Another model starts at its own recommended level: what suits a strong one is too little for a small one.
$('modelChoice').addEventListener('change', () => showModel(''));
onChoose($('modelChoice'), () => {
  // Other: a name of the viewer's own, saved with Connect (or Save); the model in use stays until then.
  if (!$('modelChoice').value) { say(configured() ? `Type the model’s name, then ${$('connect').textContent}. Until then ${profiles[opened]?.model || 'the saved model'} stays in use.` : 'Type the model’s name.'); $('model').select(); $('model').focus(); return; }
  if (configured()) connect({ button: $('modelChoice'), done: `Model: ${$('modelChoice').selectedOptions[0].text}.` });
});
$('model').oninput = () => showModel();
onChoose($('cloudEffort'), () => {
  if (configured()) connect({ button: $('cloudEffort'), done: `Thinking: ${EFFORT_NAMES[$('cloudEffort').value] || $('cloudEffort').value}.` });
});
const showServer = () => { const preset = PROVIDERS[opened]; $('endpointRow').hidden = !!preset?.baseUrl || (!!preset?.regions && !!$('region').value); };
$('region').onchange = () => { showServer(); if (!$('region').value) $('baseUrl').focus(); };
$('changeKey').onclick = () => { editingKey = true; say(''); renderCloud(); $('key').focus(); };
$('cancelKey').onclick = () => { editingKey = false; delete drafts[opened]; say(''); renderCloud(); };
$('key').oninput = () => { $('secure').hidden = opened === 'custom' && !$('key').value && !profiles.custom?.keyHint; };
// What cannot be undone asks once, in place: the button turns into the question for 8 seconds.
function disarm(button) { if (button.dataset.confirm !== 'true') return; clearTimeout(button.confirmTimer); delete button.dataset.confirm; button.textContent = button.dataset.label; }
function confirmFirst(button, question, action) {
  if (button.dataset.confirm !== 'true') {
    button.dataset.label = button.textContent; button.dataset.confirm = 'true'; button.textContent = question;
    clearTimeout(button.confirmTimer); button.confirmTimer = setTimeout(() => disarm(button), 8000);
    return;
  }
  disarm(button); action();
}
const removeProfile = button => confirmFirst(button, preferences.provider === opened ? 'Remove and use Chrome?' : 'Remove? Click again', () => run(async () => {
  const provider = opened, wasActive = preferences.provider === provider;
  preferences = await call({ type: 'removeProfile', provider }); profiles = await call({ type: 'profiles' }); delete drafts[provider];
  if (opened === provider) renderCloud();
  render();
  return wasActive ? 'Removed. Now using Chrome.' : 'Removed.';
}, { button }));
$('remove').onclick = () => removeProfile($('remove'));
$('removeSetup').onclick = () => removeProfile($('removeSetup'));

// ChatGPT
const accountCall = (action, extra = {}) => withDeadline(call({ type: 'chatgptAccount', action, ...extra }), action === 'begin' ? 23000 : 12000, action === 'begin' ? 'ChatGPT did not open. Try again.' : 'The connection did not respond. Reload this page and try again.');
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
  // Another account helps when this one's plan cannot be used, not after any error (a declined permission).
  $('otherAccount').hidden = busy || !(account || back) || (!!error && account?.plan !== 'denied');
  $('otherAccount').textContent = account ? 'Use another account' : `Back to ${back?.email || 'the connected account'}`;
  $('personalNote').hidden = busy || !!account;
  if (connected) {
    // An account by its email; the id's end only tells apart two accounts with the same email.
    const email = a => a.email || 'ChatGPT account', twins = a => accounts.filter(b => email(b) === email(a)).length > 1;
    const options = accounts.map(a => [a.id, twins(a) ? `${email(a)} · ${a.id.slice(-6)}` : email(a)]);
    fillSelect($('account'), options);
    $('account').value = selectedAccount;
    const models = [...(account.models.some(m => m.slug === account.model) ? [] : [['', 'Choose a model']]), ...account.models.map(m => [m.slug, m.name])];
    fillSelect($('chatgptModel'), models);
    if (document.activeElement !== $('chatgptModel') && !$('chatgptModel').dataset.pending) $('chatgptModel').value = account.models.some(m => m.slug === account.model) ? account.model : '';
    // Effort: the levels the chosen model accepts; Low is the default and the fastest for subtitles.
    const efforts = account.models.find(m => m.slug === account.model)?.efforts || [];
    $('effortRow').hidden = !efforts.length;
    fillSelect($('chatgptEffort'), effortLabels(efforts));
    if (document.activeElement !== $('chatgptEffort') && !$('chatgptEffort').dataset.pending && efforts.length) $('chatgptEffort').value = efforts.includes(account.effort) ? account.effort : efforts[0];
    $('testChatgpt').disabled = !account.ready || account.id !== accountState.active;
  }
}
async function refreshAccount() {
  if (refreshingAccount) return;
  refreshingAccount = true;
  try {
    const previousActive = accountState.active;
    accountState = await accountCall('status'); accountsLoaded = true; accountUnread = false;
    if (selectedAccount === undefined || (accountState.active && accountState.active !== previousActive)) selectedAccount = accountState.active || (accountState.accounts.length === 1 ? accountState.accounts[0].id : '');
    const active = accountState.accounts.find(a => a.id === accountState.active);
    if (active?.ready && !active.welcomed) {
      preferences = await call({ type: 'settings' });
      opened = 'chatgpt'; say('Connected. Now using ChatGPT.', 'success');
      await accountCall('welcome'); active.welcomed = true;
    }
    render(); renderChatgpt();
  } catch (e) { signInError = e.message; accountUnread = !accountsLoaded; render(); renderChatgpt(); }
  finally { refreshingAccount = false; }
}
$('signin').onclick = () => {
  if (loginAction || accountState.login) return;
  // The account could not be read: read it again, rather than sign in anew.
  if (accountUnread) { signInError = ''; void refreshAccount(); return; }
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
$('addAccount').onclick = () => { signInError = ''; say(''); selectedAccount = ''; renderChatgpt(); $('signin').focus(); };
onChoose($('chatgptModel'), () => run(async () => {
  if (!$('chatgptModel').value) return '';
  const name = $('chatgptModel').selectedOptions[0].text;
  await useChatgpt({ accountId: selectedAccount, model: $('chatgptModel').value });
  return `Model: ${name}.`;
}));
onChoose($('chatgptEffort'), () => run(async () => {
  const effort = $('chatgptEffort').value;
  await useChatgpt({ accountId: selectedAccount, model: $('chatgptModel').value, effort });
  return `Thinking: ${EFFORT_NAMES[effort] || effort}.`;
}));
$('signout').onclick = () => confirmFirst($('signout'), preferences.provider === 'chatgpt' ? 'Sign out and use Chrome?' : 'Sign out? Click again', () => run(async () => {
  const r = await accountCall('signOut', { accountId: selectedAccount });
  if (preferences.provider === 'chatgpt') { preferences = await call({ type: 'saveSettings', settings: { provider: 'builtin' } }); await refreshAccount(); return `${r.message} Now using Chrome.`; }
  await refreshAccount(); return r.message;
}, { button: $('signout') }));
$('testChatgpt').onclick = () => run(async () => `It works: “Hello.” → “${(await call({ type: 'testProfile', provider: 'chatgpt' })).text}”`, { button: $('testChatgpt'), busy: 'Translating one line…' });

// Subtitles
onChoose($('target'), () => run(async () => {
  preferences = await call({ type: 'saveSettings', settings: { target: $('target').value } });
  renderPreview();
  return `Translating into ${$('target').selectedOptions[0].text.split(' — ')[0]}.`;
}, { out: $('targetResult') }));
$('concurrency').onchange = () => run(async () => {
  preferences = await call({ type: 'saveSettings', settings: { concurrency: Number($('concurrency').value) } });
  return preferences.concurrency === 1 ? 'One request at a time.' : `Up to ${preferences.concurrency} requests at once.`;
}, { out: $('targetResult') });
const DISPLAY = { both: ['', 'Showing the translation above the original.'], translation: ['The original shows only until a line is translated.', 'Showing the translation only.'],
  original: ['Nothing is translated while this is chosen.', 'Showing the original only. Nothing is translated meanwhile.'] };
$('display').onchange = () => run(async () => {
  preferences = await call({ type: 'saveSettings', settings: { display: $('display').value } });
  renderSubtitles(); return DISPLAY[preferences.display][1];
}, { out: $('subtitlesResult') });
// Hide the translation, and the lines' colors: saved at once, shown in the preview.
// Colors are picked by sight: a dot each, with its name for a screen reader and under the pointer.
for (const id of ['translationColor', 'originalColor'])
  $(id).append(...Object.entries(COLOR_NAMES).map(([value, name]) => { const dot = element('label', { className: 'dot', title: name }, element('input', { type: 'radio', name: id, value, ariaLabel: name })); dot.dataset.color = value; return dot; }));
// The palette behind the last dot: grays, then twelve hues from light to deep, and Chrome's own picker for any other.
const { COLORS, colorOf } = globalThis.SubtitleOverlay;
const HUES = [['red', 0], ['orange', 24], ['amber', 40], ['yellow', 53], ['lime', 80], ['green', 130], ['teal', 165], ['cyan', 188], ['blue', 212], ['indigo', 238], ['purple', 275], ['pink', 325]];
const hex = (h, s, l) => '#' + [0, 8, 4].map(n => { const k = (n + h / 30) % 12, a = s * Math.min(l, 1 - l); return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0'); }).join('');
const SWATCHES = [...HUES.map((_, i) => { const l = 1 - i * .07; return [hex(0, 0, l), i ? `Gray, ${Math.round(l * 100)}% light` : 'White']; }),
  ...[['Palest', .9], ['Pale', .82], ['Light', .73], ['Bright', .63], ['Strong', .52], ['Deep', .4]].flatMap(([shade, l]) => HUES.map(([name, h]) => [hex(h, .95, l), `${shade} ${name}`]))];
// A preset's own color is kept by its name, so its dot shows it.
const named = value => Object.keys(COLORS).find(name => COLORS[name] === value) || value;
const lineColors = {};   // a color still being tried in Chrome's picker, before it is saved
const chosenColor = id => lineColors[id] || (isColor(preferences[id]) ? preferences[id] : 'white');
const describe = value => COLOR_NAMES[value]?.toLowerCase() || SWATCHES.find(([color]) => color === value)?.[1].toLowerCase() || value;
function renderColor(id) {
  const value = chosenColor(id), color = colorOf(value), more = $(id + 'More');
  for (const input of $(id).querySelectorAll('input')) input.checked = input.value === value;
  more.dataset.on = String(!COLOR_NAMES[value]); more.style.setProperty('--dot', COLOR_NAMES[value] ? '' : color);
  const swatches = [...$(id + 'Palette').querySelectorAll('.swatches button')], at = swatches.find(s => s.value === color);
  for (const swatch of swatches) swatch.setAttribute('aria-pressed', String(swatch === at));
  if (!swatches.includes(document.activeElement)) for (const swatch of swatches) swatch.tabIndex = swatch === (at || swatches[0]) ? 0 : -1;
  if (document.activeElement !== $(id + 'Any')) $(id + 'Any').value = color;
}
// Every background is dark or none: a dark color is said to be hard to read, not refused.
const hardToRead = value => { const [r, g, b] = [1, 3, 5].map(i => (parseInt(colorOf(value).slice(i, i + 2), 16) / 255) ** 2.2); return .2126 * r + .7152 * g + .0722 * b < .13; };
const inColor = value => `in ${describe(value)}.${hardToRead(value) ? ' It may be hard to read on a dark picture.' : ''}`;
const openPalette = id => { for (const other of ['translationColor', 'originalColor']) { $(other + 'Palette').hidden = other !== id; $(other + 'More').setAttribute('aria-expanded', String(other === id)); } };
const saveColor = (id, value) => run(async () => {
  try { preferences = await call({ type: 'saveSettings', settings: { [id]: named(value) } }); } finally { delete lineColors[id]; renderSubtitles(); }
  return LOOKS[id](preferences[id]);
}, { out: $('subtitlesResult') });
for (const id of ['translationColor', 'originalColor']) {
  const palette = $(id + 'Palette'), grid = palette.querySelector('.swatches'), any = $(id + 'Any');
  grid.append(...SWATCHES.map(([color, name]) => { const swatch = element('button', { type: 'button', value: color, title: name, ariaLabel: name }); swatch.style.setProperty('--dot', color); return swatch; }));
  $(id + 'More').onclick = () => openPalette(palette.hidden ? id : null);
  grid.onclick = e => { const swatch = e.target.closest('button'); if (swatch) void saveColor(id, swatch.value); };
  // One stop for Tab; the arrow keys walk the palette, Enter or Space picks.
  grid.onkeydown = e => {
    const all = [...grid.children], at = all.indexOf(e.target), next = all[at + ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -HUES.length, ArrowDown: HUES.length }[e.key] || NaN)];
    if (next) { e.preventDefault(); e.target.tabIndex = -1; next.tabIndex = 0; next.focus(); }
  };
  palette.onkeydown = e => { if (e.key === 'Escape') { e.stopPropagation(); openPalette(null); $(id + 'More').focus(); } };
  // The preview follows while a color is tried; the picker's last one is saved.
  any.oninput = () => { lineColors[id] = named(any.value); renderColor(id); renderPreview(); };
  any.onchange = () => saveColor(id, any.value);
}
const LISTS = { background: BACKING_NAMES, fontFamily: FONT_NAMES, fontWeight: WEIGHT_NAMES, textEdge: EDGE_NAMES };
for (const [id, names] of Object.entries(LISTS)) $(id).replaceChildren(...Object.entries(names).map(([value, name]) => choice(name + (value === DEFAULTS[id] ? ' (default)' : ''), value)));
const LOOKS = { translationColor: v => `Translations ${inColor(v)}`, originalColor: v => `The original ${inColor(v)}`,
  background: v => v === 'none' ? 'No background behind the lines.' : `${BACKING_NAMES[v]} background behind the lines.`,
  fontFamily: v => `Font: ${FONT_NAMES[v]}.`, fontWeight: v => `Weight: ${WEIGHT_NAMES[v]}.`, textEdge: v => `Text edge: ${EDGE_NAMES[v].toLowerCase()}.`,
  blurTranslation: v => v ? 'The translation is blurred until you point at the subtitles.' : 'The translation is always shown.' };
for (const id of Object.keys(LOOKS)) $(id).onchange = () => run(async () => {
  const value = id === 'blurTranslation' ? $(id).checked : LISTS[id] ? $(id).value : $(id).querySelector(':checked').value;
  preferences = await call({ type: 'saveSettings', settings: { [id]: value } }); renderSubtitles(); if (id.endsWith('Color')) renderColor(id); return LOOKS[id](preferences[id]);
}, { out: $('subtitlesResult') });
// Size, position, font, colors and background back to how they came, with a way back until something else is changed.
const LOOK_KEYS = ['fontSize', 'subtitleOffset', 'translationColor', 'originalColor', ...Object.keys(LISTS)];
const lookOf = from => Object.fromEntries(LOOK_KEYS.map(key => [key, from[key] ?? DEFAULTS[key]])), sameLook = (a, b) => LOOK_KEYS.every(key => a[key] === b[key]);
let lookBefore = null;
function renderReset() {
  const plain = sameLook(lookOf(preferences), lookOf(DEFAULTS)); if (!plain) lookBefore = null;
  $('resetLook').hidden = plain && !lookBefore; $('resetLook').textContent = lookBefore ? 'Undo' : 'Reset look';
}
$('resetLook').onclick = () => run(async () => {
  const undo = lookBefore, before = lookOf(preferences);
  preferences = await call({ type: 'saveSettings', settings: undo || lookOf(DEFAULTS) }); lookBefore = undo ? null : before;
  renderSubtitles(); for (const id of ['translationColor', 'originalColor']) renderColor(id);
  return undo ? 'Your look is back.' : 'Size, position, font, colors and background are back to the defaults.';
}, { button: $('resetLook'), out: $('subtitlesResult') });
bindRange('fontSize', next => { preferences = next; renderReset(); }, e => say(e.message, 'error', $('subtitlesResult')));
bindRange('subtitleOffset', next => { preferences = next; renderReset(); }, e => say(e.message, 'error', $('subtitlesResult')));
for (const name of ['fontSize', 'subtitleOffset']) for (const id of [name, name + 'Down', name + 'Up']) $(id).addEventListener(id === name ? 'input' : 'click', () => { say('', '', $('subtitlesResult')); renderPreview(name === 'subtitleOffset' ? Number($(name).value) : undefined); });
// The preview is the overlay itself (overlay.js), drawn on a small picture: the same size rule (pixels
// on a picture 720 pixels high), fonts, fitting and separators as on the video. The picture contains
// the overlay (CSS contain), so the overlay's fixed position is relative to it.
let preview;
// position: the slider's while it moves; otherwise the saved one, which a drag sets finer than the slider's steps.
function renderPreview(position = preferences.subtitleOffset || 0) {
  const size = Number($('fontSize').value) || preferences.fontSize, screen = $('preview');
  if (!screen.clientHeight) return;
  const language = globalThis.SubtitleLanguages.get(preferences.target), show = preferences.display || 'both';
  const english = 'Where are you going tonight?';
  // Dragging the preview's lines moves the subtitles on every video, as dragging them on a video does.
  preview ||= globalThis.SubtitleOverlay.createOverlay({ onMove: subtitleOffset => run(async () => {
    preferences = await call({ type: 'saveSettings', settings: { subtitleOffset } }); renderSubtitles(); return '';
  }, { out: $('subtitlesResult') }) });
  preview.position = position;
  preview.draw({ parent: screen, rect: { left: 0, top: 0, width: screen.clientWidth, height: screen.clientHeight, right: screen.clientWidth, bottom: screen.clientHeight },
    size, lang: preferences.target || '', lift: 0, veil: !!preferences.blurTranslation,
    colors: { translation: chosenColor('translationColor'), original: chosenColor('originalColor'), background: preferences.background }, type: { font: preferences.fontFamily, weight: preferences.fontWeight, edge: preferences.textEdge },
    translated: show === 'original' ? '' : language?.sample || english, original: show === 'translation' ? '' : english });
  // The slider ends where the lines reach the top of the picture, which is lower for larger ones.
  const top = String(Math.min(.85, Math.ceil(preview.top * 20) / 20)), slider = $('subtitleOffset');
  if (slider.max !== top) { slider.max = top; showRange('subtitleOffset', position); }
}
new ResizeObserver(() => renderPreview()).observe($('preview'));
function renderSubtitles() {
  renderSites();
  if (document.activeElement !== $('target') && !$('target').dataset.pending) $('target').value = preferences.target;
  if (document.activeElement !== $('display')) $('display').value = preferences.display || 'both';
  for (const id of ['translationColor', 'originalColor']) if (!$(id).contains(document.activeElement)) renderColor(id);
  for (const id of Object.keys(LISTS)) if (document.activeElement !== $(id)) $(id).value = preferences[id] || DEFAULTS[id];
  $('blurTranslation').checked = !!preferences.blurTranslation;
  // Nothing to hide or color when only the original is shown.
  $('blurRow').hidden = $('translationColor').closest('.item').hidden = preferences.display === 'original';
  $('originalColor').closest('.item').hidden = preferences.display === 'translation';
  for (const id of ['translationColor', 'originalColor']) if ($(id).closest('.item').hidden && !$(id + 'Palette').hidden) openPalette(null);
  if (document.activeElement !== $('concurrency')) $('concurrency').value = String(preferences.concurrency || 4);
  $('displayHint').textContent = DISPLAY[preferences.display || 'both'][0];
  renderReset();
  showRange('fontSize', preferences.fontSize); showRange('subtitleOffset', preferences.subtitleOffset || 0);
  renderPreview();
  for (const key of ['exportTimestamps', 'exportTranslation']) $(key).checked = !!preferences[key];
}
for (const key of ['exportTimestamps', 'exportTranslation']) $(key).onchange = () => run(async () => {
  preferences = await call({ type: 'saveSettings', settings: { [key]: $(key).checked } });
  return `${key === 'exportTimestamps' ? 'Times' : 'The translation'}: ${preferences[key] ? 'included' : 'left out'} in text downloads.`;
}, { out: $('exportResult') });

// Saved translations: in this browser, or in a folder the viewer chose.
let folderHandle = null, folderConnected = false;
async function refreshFolder() {
  folderHandle = await cacheFolder();
  folderConnected = !!folderHandle && await folderHandle.queryPermission({ mode: 'readwrite' }).catch(() => 'denied') === 'granted';
  const name = folderHandle?.name ? `Folder “${folderHandle.name}”` : 'A folder';
  $('cacheFolderStatus').textContent = !folderHandle ? 'This browser, up to 100,000 lines' : folderConnected ? name : `${name} (disconnected: reconnect to use it)`;
  // Disconnected: Reconnect is the one step; the other choices come back once it is connected.
  $('reconnectFolder').hidden = !folderHandle || folderConnected;
  $('browserStorage').hidden = !folderHandle || !folderConnected;
  $('chooseFolder').hidden = !!folderHandle && !folderConnected;
  $('chooseFolder').textContent = folderHandle ? 'Change…' : 'Choose folder…';
}
$('chooseFolder').onclick = () => run(async () => {
  if (typeof showDirectoryPicker !== 'function') throw new Error('This Chrome cannot choose a folder. Update Chrome, or keep saving in this browser.');
  const had = !!folderHandle;
  let handle;
  try { handle = await showDirectoryPicker({ id: 'subtitle-database', mode: 'readwrite' }); }
  catch (error) { if (error.name === 'AbortError') return ''; throw error; }
  await setCacheFolder(handle); await call({ type: 'cacheFolderChanged' }); await refreshCache();
  return had ? 'New folder connected. Translations saved earlier stay in the old folder.' : 'Folder connected. Translations are saved there from now on.';
}, { button: $('chooseFolder'), out: $('databaseResult'), busy: 'Choosing a folder…' });
$('reconnectFolder').onclick = () => run(async () => {
  if (!folderHandle || await folderHandle.requestPermission({ mode: 'readwrite' }) !== 'granted') throw new Error('Choose Allow in Chrome’s prompt to reconnect the folder.');
  await call({ type: 'cacheFolderChanged' }); await refreshCache(); return 'Folder reconnected.';
}, { button: $('reconnectFolder'), out: $('databaseResult'), busy: 'Reconnecting…' });
$('browserStorage').onclick = () => run(async () => {
  await setCacheFolder(null); await call({ type: 'cacheFolderChanged' }); await refreshCache();
  return 'Saving in this browser now. The files in your folder are kept.';
}, { button: $('browserStorage'), out: $('databaseResult'), busy: 'Switching…' });
const megabytes = bytes => bytes >= 2 ** 30 ? `${(bytes / 2 ** 30).toLocaleString(undefined, { maximumFractionDigits: 1 })} GB` : bytes < 104858 ? 'under 0.1 MB' : `${(bytes / 1048576).toLocaleString(undefined, { maximumFractionDigits: 1 })} MB`;
async function refreshCache() {
  try {
    await refreshFolder();
    const stats = await call({ type: 'cacheStats' });
    $('cacheBytes').textContent = stats.count ? `${stats.videos ? `${stats.videos.toLocaleString()} ${stats.videos === 1 ? 'video' : 'videos'} · ` : ''}${stats.count.toLocaleString()} lines · ${megabytes(stats.bytes)}` : 'None yet';
    $('clear').disabled = !stats.count && !folderHandle;
  } catch { $('cacheBytes').textContent = 'Could not be read'; }
}
// The question says exactly what goes: from where, and that a paid translator charges again.
$('clear').onclick = () => {
  const where = folderHandle && folderConnected ? `from this browser and from ${folderHandle.name ? `the folder “${folderHandle.name}”` : 'your folder'}` : 'from this browser';
  $('clearText').textContent = `Deletes every saved translation ${where}. Original subtitles, sign-ins and keys stay. Videos are translated again when you watch them, and a paid translator charges for that again.`;
  $('clearDialog').showModal();
};
$('cancelClear').onclick = () => $('clearDialog').close();
$('confirmClear').onclick = () => { $('clearDialog').close(); void run(async () => { await call({ type: 'clearCache' }); await refreshCache(); return 'Saved translations cleared.'; }, { out: $('databaseResult'), busy: 'Clearing…' }).then(() => { if ($('clear').disabled) $('chooseFolder').focus(); }); };

// Welcome, on the first install (settings.html#welcome): shown that once, gone when the page is reloaded or opened again.
// The most watched first; the rest in the order sites.js lists them.
const FIRST = ['YouTube', 'Netflix'], sites = [...FIRST.filter(n => globalThis.SubtitleSites.names.includes(n)), ...globalThis.SubtitleSites.names.filter(n => !FIRST.includes(n))];
// The welcome names the sites on from the start (Bilibili is turned on under Sites).
const onAtFirst = name => !globalThis.SubtitleSites.services.some(s => s.name === name && DEFAULTS.offSites.includes(s.id));
$('siteList').textContent = new Intl.ListFormat('en', { type: 'disjunction' }).format(sites.filter(onAtFirst));
// Sites (owner, 2026-12-16): each service with a switch; one turned off is left alone (Bilibili until turned on).
const LANGUAGE_NAMES = { en: 'English', zh: 'Chinese' };
const services = sites.map(name => globalThis.SubtitleSites.services.find(s => s.name === name && !s.development)).filter(Boolean);
for (const s of services) {
  const row = document.createElement('div'); row.className = 'site';
  // Most sites have English subtitles: only another language is marked, as a tag beside the name.
  row.innerHTML = `<input id="site-${s.id}" type="checkbox"><label for="site-${s.id}"><img src="logos/${s.id}.png" alt="" width="22" height="22"><span></span></label>`;
  row.querySelector('label span').textContent = s.name;
  if ((s.source || 'en') !== 'en') row.querySelector('label').append(element('span', { className: 'tag', title: `${LANGUAGE_NAMES[s.source]} subtitles` }, LANGUAGE_NAMES[s.source]));
  row.querySelector('input').onchange = e => run(async () => {
    const off = new Set(preferences.offSites || []); if (e.target.checked) off.delete(s.id); else off.add(s.id);
    preferences = await call({ type: 'saveSettings', settings: { offSites: [...off] } }); renderSites();
    return e.target.checked ? `On for ${s.name}.` : `Off for ${s.name}: its videos are left alone.`;
  }, { out: $('sitesResult') });
  $('sites').append(row);
}
function renderSites() {
  const off = preferences.offSites || [];
  for (const s of services) $(`site-${s.id}`).checked = !off.includes(s.id);
}

// The list of sections marks the one being read.
const links = [...document.querySelectorAll('nav a')], headings = links.map(a => $(a.hash.slice(1)));
let asked = -1, askedAt = 0;   // the one clicked, until the page scrolls again: two short ones can share its end
function markSection() {
  const end = innerHeight + scrollY >= document.documentElement.scrollHeight - 2, at = asked >= 0 ? asked : end && scrollY > 0 ? headings.length - 1 : Math.max(0, headings.findLastIndex(h => h.getBoundingClientRect().top < innerHeight / 3));
  links.forEach((a, i) => { if (i === at) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current'); });
  // The narrow page's strip scrolls sideways: the current one is kept in view.
  links[at].parentNode.scrollLeft = links[at].offsetLeft - links[0].offsetLeft;
}
links.forEach((a, i) => a.addEventListener('click', () => { asked = i; askedAt = Date.now(); markSection(); }));
addEventListener('scroll', () => { if (Date.now() - askedAt > 400) asked = -1; markSection(); }, { passive: true }); markSection();

// The model chart, redrawn when its width or the model in use changes.
function renderChart() {
  const provider = preferences.provider;
  renderBenchmark($('benchmark'), RESULTS, { using: { provider, model: provider === 'google' ? '' : profiles[provider]?.model || PROVIDERS[provider]?.model }, onPick: (id, model) => { show(id); if (kindOf(id) === 'api' && model) { $('modelChoice').value = model; showModel(); if (configured()) say(`${$('connect').textContent} to use ${modelInfo(id, model)?.[1] || model}.`); } document.querySelector(`[data-provider="${id}"]`)?.scrollIntoView({ block: 'center' }); } });
}
new ResizeObserver(renderChart).observe($('kinds').closest('section'));

// Keep the page in step with the popup and with sign-in finishing in another tab.
setInterval(async () => {
  if (document.hidden || !document.body.dataset.ready) return;
  // A read that a change on this page overtook would put back the value from before it.
  try { const before = settingsWrites(), latest = await call({ type: 'settings' }); if (before >= 0 && before === settingsWrites()) { preferences = latest; renderSubtitles(); render(); } } catch {}
  if (opened === 'chatgpt' || accountState.login || loginAction || preferences.provider === 'chatgpt') void refreshAccount();
}, 2000);
setInterval(async () => { if (!document.hidden) { await refreshSpending(); render(); } }, 10000);
setInterval(() => { if (!document.hidden) void refreshCache(); }, 15000);
async function load() {
  [preferences, profiles] = await Promise.all([call({ type: 'settings' }), call({ type: 'profiles' }), refreshSpending()]);
  renderSubtitles(); void refreshCache();
  const requested = location.hash.slice(1);
  $('firstRun').hidden = requested !== 'welcome';
  if (requested === 'welcome') { history.replaceState(null, '', location.pathname); scrollTo(0, 0); }
  document.body.dataset.ready = 'true'; $('pageError').hidden = true; render();
  // Sent here from the popup to set up a translator that is not ready yet.
  const invite = id => { if (PROVIDERS[id] && !ready(id)) say(`Set up ${PROVIDERS[id].short} here, then it translates your videos.`); };
  if (kindOf(requested) === 'api') { show(requested); invite(requested); }
  // ChatGPT's state can take seconds to come: the page is shown meanwhile.
  if (preferences.provider === 'chatgpt') await refreshAccount(); else void refreshAccount();
  // Open what was asked for; without a request, the translator in use when it needs the viewer.
  if (!opened) show(PROVIDERS[requested] ? requested : attention(preferences.provider) ? preferences.provider : null);
  if (kindOf(requested) !== 'api' && opened === requested) invite(requested);
  if (requested === 'database') $('databaseHeading').scrollIntoView({ block: 'start' });
}
// Until the settings have been read nothing is shown: defaults must not pass for what the viewer chose.
for (;;) {
  try { await load(); break; }
  catch (e) { if (document.body.dataset.ready) throw e; $('pageError').textContent = `The settings could not be read (${e.message}). Trying again…`; $('pageError').hidden = false; await new Promise(r => setTimeout(r, 2000)); }
}
