import { $, call as request, fillLanguages, bindRange, showRange, onChoose, choice } from './ui.js';
import { PROVIDERS, KINDS, billing, money, aboutMoney } from './translators.js';
import { playerMessage, playerState, siteOff } from './popup-player.js';
import { bilingualText } from './subtitle-export.js';
const call = message => request(message, 'Extension unavailable');
const player = message => playerMessage(chrome.tabs, message, undefined, chrome.scripting);
const openSettings = provider => chrome.tabs.create({ url: chrome.runtime.getURL('settings.html') + (provider ? '#' + provider : '') });
const count = n => Number(n || 0).toLocaleString();
fillLanguages($('target'));
for (const { name } of Object.values(KINDS)) $('provider').append(Object.assign(document.createElement('optgroup'), { label: name }));
// The keys list opens below the fold of a full popup: bring it into view.
$('keys').addEventListener('toggle', () => { if ($('keys').open) $('keys').scrollIntoView({ block: 'nearest' }); });
for (const [id, p] of Object.entries(PROVIDERS)) $('provider').children[Object.keys(KINDS).indexOf(p.kind)].append(new Option(p.short, id));
let current, providerReady = true, ready = {}, exporting = false, clearing = false, info = null, wanted = '';   // wanted: a translator chosen here that is not set up yet
chrome.storage?.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.profiles || changes.apiKeys || changes.chatgptMetadata) void checkProviders();
  if (!current || !changes.preferences?.newValue) return;
  const next = changes.preferences.newValue;
  const { offSites, ...changed } = next;   // the sites come from the background, with those added since
  Object.assign(current, changed); providerReady = ready[current.provider] !== false; show();
});

// The answer to a change, in one line under the card: it stays until the next change (or for a few
// seconds when it only confirms), and a new action replaces it at once.
let toastTimer;
function toast(text, tone = '', ms = tone === 'error' ? 8000 : 4000) {
  $('toast').textContent = text; $('toast').dataset.tone = tone;
  clearTimeout(toastTimer); if (text) toastTimer = setTimeout(() => { $('toast').textContent = ''; }, ms);
}

// The card: one status, its detail, a progress bar while translating, and the one action that helps.
// The status is announced to a screen reader only when it changes; the detail is read on demand.
function draw(state) {
  $('card').dataset.tone = state.tone || 'waiting';
  if ($('status').textContent !== state.status) $('status').textContent = state.status;
  if ($('detail').textContent !== (state.detail || '')) $('detail').textContent = state.detail || '';
  const progress = state.total && !state.complete && !state.ahead && state.tone === 'working' ? state.translated / state.total : null;
  $('track').hidden = progress === null;
  if (progress !== null) { $('fill').style.width = `${Math.round(progress * 100)}%`; $('track').setAttribute('aria-valuemax', state.total); $('track').setAttribute('aria-valuenow', state.translated); }
  const signIn = current?.provider === 'chatgpt' && (state.signIn || !providerReady);
  const label = state.label || { retry: 'Retry', database: 'Open folder settings', settings: signIn ? 'Open settings to sign in' : 'Open settings', turnOn: 'Turn on', turnOnSite: 'Turn on for this site' }[state.action];
  $('action').hidden = !label; if (label && !$('action').disabled) $('action').textContent = label;
  $('action').dataset.action = state.action || ''; $('action').dataset.site = state.site || ''; $('action').dataset.provider = state.provider || '';
  $('usage').hidden = state.action !== 'usage';
}
// A translator that cannot work yet comes first: nothing translates without it. Setting it up is
// a step to take, not an error.
function setupState() {
  const p = PROVIDERS[current.provider];
  if (current.provider === 'chatgpt') return { tone: 'waiting', status: 'Sign in to ChatGPT again', detail: 'Sign-in ends when Chrome closes.', action: 'settings', signIn: true };
  if (current.provider === 'custom') return { tone: 'waiting', status: 'Set up your server', detail: 'Add its address and model in Settings.', action: 'settings' };
  return { tone: 'waiting', status: `Add your ${p.short} key`, detail: 'The saved key could not be read. Enter it again in Settings.', action: 'settings' };
}
// One chosen with the keyboard that is not set up: offered, not opened, so the arrow keys can go on past it.
const wantedState = () => ({ tone: 'waiting', status: `${PROVIDERS[wanted].short} is not set up yet`, detail: `${PROVIDERS[current.provider].short} keeps translating until it is.`, action: 'settings', provider: wanted, label: `Set up ${PROVIDERS[wanted].short}` });
// Which translators can be used now, for the list: one that is not set up says so.
async function checkProviders() {
  const ids = Object.keys(PROVIDERS);
  const answers = await Promise.all(ids.map(provider => call({ type: 'providerReady', provider }).catch(() => true)));
  ready = Object.fromEntries(ids.map((id, i) => [id, answers[i]]));
  for (const option of $('provider').querySelectorAll('option')) option.replaceChildren(...choice(PROVIDERS[option.value].short + (ready[option.value] ? '' : ' (not set up)'), option.value).childNodes);
  if (wanted && ready[wanted]) wanted = '';
  if (current) providerReady = ready[current.provider] !== false;
}
async function refresh() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    info = await player({ type: 'diagnostics' });
    // Each button says why it cannot be used, if it cannot.
    // On a site turned off in Settings → Sites the subtitles are read for the download only.
    const found = info?.total || (current.enabled && siteOff(tab, current.offSites)) ? '' : 'Available once this video’s subtitles are found.';
    const reasons = {
      export: found,
      retranslate: found || (!current.enabled ? 'Turn subtitles on first.' : current.display === 'original' ? 'Nothing is translated while Settings → Subtitles → Show is the original only.' : ''),
    };
    $('export').disabled = exporting || !!reasons.export;
    $('retranslate').disabled = clearing || !!reasons.retranslate;
    for (const id of ['export', 'retranslate']) {
      const why = $(id).disabled ? reasons[id] : '';
      $(`${id}Why`).textContent = why; $(id).title = $(id).getAttribute('aria-label') + (why ? ` · ${why}` : '');
    }
    void showSpend(info?.spent || 0);
    // Only while nothing else needs the viewer: subtitles off, or the translator in use in trouble, come first.
    if (wanted && current.enabled && providerReady && !siteOff(tab, current.offSites) && current.display !== 'original' && info?.tone !== 'error') return draw(wantedState());
    if (current.enabled && !siteOff(tab, current.offSites) && !providerReady && !info?.complete && current.display !== 'original') return draw(setupState());
    draw(playerState(tab, info, current.enabled, current.offSites));
  } catch { $('export').disabled = true; $('retranslate').disabled = true; draw(playerState(null, null, true)); }
}
// What the API translator in use cost: this video so far, else this month (an estimate; Settings has more).
async function showSpend(video) {
  const p = PROVIDERS[current.provider];
  let month = 0, monthName = '';
  try { const s = await call({ type: 'spending' }); month = s.byProvider[current.provider]?.usd || 0; monthName = new Date(`${s.month}-15`).toLocaleString('en', { month: 'long' }); } catch {}
  const shown = p.kind === 'api' && (video > 0 || month > 0);
  $('spend').hidden = !shown; if (!shown) return;
  $('spend').textContent = video > 0 ? `${aboutMoney(video)} this video` : `${aboutMoney(month)} in ${monthName}`;
  $('spend').title = `About what ${p.short} charged${video > 0 ? `: this video ${money(video)}` : ''}${month > 0 ? `${video > 0 ? ',' : ':'} ${monthName} ${money(month)}` : ''}. An estimate from the tokens each reply reported; your ${p.company || p.short} bill is exact.`;
}
async function save(changes, done) {
  try { current = await call({ type: 'saveSettings', settings: changes }); toast(done ? done(current) : '', 'success'); }
  catch (e) { toast(e.message, 'error'); }
  providerReady = ready[current.provider] !== false;
  show(); await refresh();
}
function show() {
  $('enabled').checked = current.enabled; if (!$('target').dataset.pending) $('target').value = current.target;
  if (!$('provider').dataset.pending) $('provider').value = wanted || current.provider;
  showRange('fontSize', current.fontSize); showRange('playbackRate', current.playbackRate);
  $('pauseAfterLine').checked = current.pauseAfterLine; $('repeatLine').value = String(current.repeatLine);
  showExport();
}
function showExport() {
  const label = current.exportTranslation ? 'Download original and translation (.txt)' : 'Download original subtitles (.txt)';
  $('export').setAttribute('aria-label', label);
}
// Translating again deletes this video's saved translations, which a paid translator charges for
// again: asked in the card, with what it costs, before anything is deleted.
function askRetranslate(open) {
  $('confirm').hidden = !open; $('retranslate').setAttribute('aria-expanded', String(open));
  if (!open) return;
  const cost = billing(current.provider);
  $('confirmText').textContent = `Delete this video’s ${count(info?.translated)} saved translated lines and translate it again from where you are?${cost ? ` ${cost}` : ''}`;
  $('confirmYes').focus();
}
try {
  current = await call({ type: 'settings' }); show();
  $('enabled').onchange = () => save({ enabled: $('enabled').checked });
  onChoose($('target'), () => save({ target: $('target').value }, () => `Translating into ${$('target').selectedOptions[0].text.split(' — ')[0]}.`));
  onChoose($('provider'), async byKey => {
    const provider = $('provider').value; wanted = '';
    if (provider === current.provider) { await refresh(); return; }
    try {
      // A translator that is not set up yet opens its setup (the popup closes); the choice stays as
      // it was until it is ready.
      if (await call({ type: 'providerReady', provider })) await save({ provider }, () => `Now translating with ${PROVIDERS[provider].short}.`);
      else if (byKey) { wanted = provider; await refresh(); }
      else { $('provider').value = current.provider; await openSettings(provider); }
    } catch (error) { $('provider').value = current.provider; toast(error.message, 'error'); }
  });
  $('pauseAfterLine').onchange = () => save({ pauseAfterLine: $('pauseAfterLine').checked }, s => s.pauseAfterLine ? 'The video pauses after each line. Space or Enter plays the next one.' : 'The video plays on after each line.');
  $('repeatLine').onchange = () => save({ repeatLine: Number($('repeatLine').value) }, s => ({ 0: 'Each line plays again until you press D (next line) or A (previous line).', 1: 'Each line plays once.' })[s.repeatLine] || `Each line plays ${s.repeatLine} times.`);
  for (const name of ['fontSize', 'playbackRate']) {
    bindRange(name, next => { current = next; }, e => toast(e.message, 'error'));
    // Moving a slider answers on the video itself; an earlier answer here no longer applies.
    for (const id of [name, name + 'Down', name + 'Up']) $(id).addEventListener(id === name ? 'input' : 'click', () => toast(''));
  }
  $('action').onclick = async () => {
    const action = $('action').dataset.action;
    if (action === 'database') { await openSettings('database'); return; }
    if (action === 'settings') { await openSettings($('action').dataset.provider || current.provider); return; }
    if (action === 'turnOn') { const site = $('action').dataset.site; await save({ enabled: true, ...(site ? { offSites: (current.offSites || []).filter(id => id !== site) } : {}) }); return; }
    if (action === 'turnOnSite') { const site = $('action').dataset.site; await save({ offSites: (current.offSites || []).filter(id => id !== site) }, () => 'On for this site. Reload the video if subtitles do not start.'); return; }
    $('action').disabled = true; $('action').textContent = 'Retrying…';
    const started = Date.now();
    try { await player({ type: 'retry' }); toast('Trying again.'); }
    catch (error) { toast(error.message, 'error'); }
    finally {
      // Busy long enough to be seen, then the card shows what happened.
      await new Promise(r => setTimeout(r, Math.max(0, 1000 - (Date.now() - started))));
      $('action').disabled = false; await refresh();
    }
  };
  $('settings').onclick = () => openSettings('');
  $('export').onclick = async () => {
    exporting = true; $('export').disabled = true; toast('Preparing the file…');
    try {
      const data = await player({ type: 'exportSubtitles' });
      if (!data || data.connectionIssue) throw new Error('Reload the video page, then try again.');
      if (data.error) throw new Error(data.error);
      const result = bilingualText(data, { includeTimestamps: current.exportTimestamps, includeTranslation: current.exportTranslation });
      // UTF-8 BOM keeps non-Latin translations readable in Windows text editors.
      const url = URL.createObjectURL(new Blob(['﻿', result.text], { type: 'text/plain;charset=utf-8' }));
      const link = Object.assign(document.createElement('a'), { href: url, download: result.filename });
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      // Short enough for the toast's two rows.
      toast(result.includeTranslation
        ? `Downloading ${count(result.total)} lines (${count(result.translated)} translated). Options: Settings → Text download.`
        : `Downloading ${count(result.total)} original lines. Options: Settings → Text download.`, 'success', 7000);
    } catch (error) { toast(error.message, 'error'); }
    finally { exporting = false; await refresh(); }
  };
  $('retranslate').onclick = () => askRetranslate($('confirm').hidden);
  $('confirmNo').onclick = () => { askRetranslate(false); $('retranslate').focus(); };
  $('confirmYes').onclick = async () => {
    askRetranslate(false);
    clearing = true; $('retranslate').disabled = true; toast('Deleting this video’s translations…');
    try {
      const result = await player({ type: 'clearVideo' });
      if (!result || result.connectionIssue) throw new Error('Reload the video page, then try again.');
      if (!result.ok) throw new Error(result.error);
      toast(result.cleared ? `Deleted ${count(result.cleared)} translated lines. Translating again from where you are.` : 'Nothing was saved for this video. Translating from where you are.', 'success');
    } catch (error) { toast(error.message, 'error'); }
    finally { clearing = false; await refresh(); }
  };
  $('copy').onclick = async () => {
    // Off a video page the report still has the version and the settings in use.
    const snapshot = await player({ type: 'snapshot' }).catch(() => null);
    const report = snapshot && !snapshot.connectionIssue ? snapshot : { version: chrome.runtime.getManifest().version, at: new Date().toISOString(), page: 'not a supported video page',
      settings: { enabled: current.enabled, target: current.target, provider: current.provider, display: current.display, playbackRate: current.playbackRate } };
    try { await navigator.clipboard.writeText(JSON.stringify(report, null, 2)); toast(snapshot ? 'Diagnostics copied. Paste them into your issue report.' : 'Copied the version and settings. For a video’s problem, copy from its tab.', 'success'); }
    catch { toast('Could not copy. Try again.', 'error'); }
  };
  // The issue form opens with the version and what to include.
  $('report').href += '?' + new URLSearchParams({ body: `Version: ${chrome.runtime.getManifest().version}\nSite:\n\nWhat happened:\n\nWhat you expected:\n\nDiagnostics (Copy diagnostics in the popup; they contain no subtitles, keys or addresses):\n` });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('confirm').hidden) { e.preventDefault(); askRetranslate(false); $('retranslate').focus(); } });
  // Everything listens now: until here the page takes no input (inert), so a quick choice is never lost.
  document.body.inert = false;
  await checkProviders();
  await refresh(); setInterval(refresh, 1000);
  // Which translators are ready changes rarely; checked again now and then, not on every refresh.
  setInterval(checkProviders, 10000);
} catch (e) { document.body.inert = false; draw({ tone: 'error', status: e.message }); }
