import { $, call as request, fillLanguages, bindRange, showRange, showSizes, bindSizeLink } from './ui.js';
import { PROVIDERS, KINDS } from './translators.js';
import { playerMessage, playerState } from './popup-player.js';
import { bilingualText } from './subtitle-export.js';
const call = message => request(message, 'Extension unavailable');
const player = message => playerMessage(chrome.tabs, message, undefined, chrome.scripting);
const openSettings = provider => chrome.tabs.create({ url: chrome.runtime.getURL('settings.html') + (provider ? '#' + provider : '') });
fillLanguages($('target'));
for (const { name } of Object.values(KINDS)) $('provider').append(Object.assign(document.createElement('optgroup'), { label: name }));
for (const [id, p] of Object.entries(PROVIDERS)) $('provider').children[Object.keys(KINDS).indexOf(p.kind)].append(new Option(p.name, id));
let current, providerReady = true, exporting = false, clearing = false, confirmUntil = 0;
chrome.storage?.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !current || !changes.preferences?.newValue) return;
  current.playbackRate = changes.preferences.newValue.playbackRate;
  current.exportTimestamps = !!changes.preferences.newValue.exportTimestamps;
  current.exportTranslation = !!changes.preferences.newValue.exportTranslation;
  showExport();
  showRange('playbackRate', current.playbackRate);
});

// A change answers below the controls for a few seconds, in words.
let toastTimer;
function toast(text, tone = '', ms = 3500) { $('toast').textContent = text; $('toast').dataset.tone = tone; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').textContent = ''; }, ms); }

// The card: one status, its detail, a progress bar while translating, and the one action that helps.
function draw(state) {
  $('card').dataset.tone = state.tone || 'waiting';
  $('status').textContent = state.status;
  $('detail').textContent = state.detail || '';
  const progress = state.total && !state.complete && state.tone === 'working' ? state.translated / state.total : null;
  $('track').hidden = progress === null; if (progress !== null) $('fill').style.width = `${Math.round(progress * 100)}%`;
  const signIn = current.provider === 'chatgpt' && (state.signIn || !providerReady);
  const label = { retry: 'Retry', database: 'Open saved-subtitle settings', settings: signIn ? 'Sign in to ChatGPT' : 'Open settings' }[state.action];
  $('action').hidden = !label; if (label && !$('action').disabled) $('action').textContent = label;
  $('action').dataset.action = state.action || '';
  $('usage').hidden = state.action !== 'usage';
}
// A translator whose sign-in or key ended when Chrome closed comes first: nothing works without it.
function setupState() {
  const p = PROVIDERS[current.provider];
  return current.provider === 'chatgpt'
    ? { tone: 'error', status: 'Sign in to ChatGPT again', detail: 'Sign-in ends when Chrome closes.', action: 'settings', signIn: true }
    : { tone: 'error', status: `${p.short} key needed`, detail: 'Add it in settings.', action: 'settings' };
}
async function refresh() {
  try {
    providerReady = await call({ type: 'providerReady', provider: current.provider }).catch(() => true);
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const info = await player({ type: 'diagnostics' });
    $('export').disabled = exporting || !info?.total;
    $('retranslate').disabled = clearing || !info?.total;
    for (const id of ['export', 'retranslate']) $(id).title = $(id).disabled && !exporting && !clearing ? 'Available once this video’s subtitles are found' : $(id).getAttribute('aria-label');
    if (current.enabled && !providerReady && !info?.complete) return draw(setupState());
    draw(playerState(tab, info, current.enabled));
  } catch { $('export').disabled = true; $('retranslate').disabled = true; draw(playerState(null, null, true)); }
}
async function save(changes, done) {
  try { current = await call({ type: 'saveSettings', settings: changes }); if (done) toast(done(current), 'success'); }
  catch (e) { toast(e.message, 'error'); }
  show(); await refresh();
}
function show() {
  $('enabled').checked = current.enabled; $('target').value = current.target; $('provider').value = current.provider;
  showSizes(current); showRange('playbackRate', current.playbackRate);
  $('pauseAfterLine').checked = current.pauseAfterLine; $('repeatLine').value = String(current.repeatLine);
  $('keys').hidden = !current.pauseAfterLine && current.repeatLine === 1;
  showExport();
}
function showExport() {
  const label = current.exportTranslation ? 'Export original + translation (.txt)' : 'Export original subtitles (.txt)';
  $('export').title = label; $('export').setAttribute('aria-label', label);
}
try {
  current = await call({ type: 'settings' }); show();
  $('enabled').onchange = () => save({ enabled: $('enabled').checked }, s => s.enabled ? 'Bilingual subtitles on.' : 'Bilingual subtitles off.');
  $('target').onchange = () => save({ target: $('target').value }, () => `Subtitles now in ${$('target').selectedOptions[0].text}.`);
  $('provider').onchange = async () => {
    const provider = $('provider').value;
    try {
      // A translator that is not set up yet opens its setup; the choice stays as it was until then.
      if (await call({ type: 'providerReady', provider })) await save({ provider }, () => `Now translating with ${PROVIDERS[provider].name}.`);
      else { $('provider').value = current.provider; toast(`Finish setting up ${PROVIDERS[provider].name} in the settings tab.`); await openSettings(provider); }
    } catch (error) { $('provider').value = current.provider; toast(error.message, 'error'); }
  };
  $('pauseAfterLine').onchange = () => save({ pauseAfterLine: $('pauseAfterLine').checked }, s => s.pauseAfterLine ? 'The video pauses after each line.' : 'The video plays on after each line.');
  $('repeatLine').onchange = () => save({ repeatLine: Number($('repeatLine').value) }, s => ({ 0: 'Each line plays until you press D.', 1: 'Each line plays once.' })[s.repeatLine] || `Each line plays ${s.repeatLine} times.`);
  for (const name of ['fontSize', 'originalFontSize', 'playbackRate']) bindRange(name, next => { current = next; }, e => toast(e.message, 'error'));
  bindSizeLink(next => { current = next; toast(next.linkSizes ? 'Both lines now share one size.' : 'Translation and original now have their own sizes.', 'success'); }, e => toast(e.message, 'error'));
  $('action').onclick = async () => {
    if ($('action').dataset.action === 'database') { await openSettings('database'); return; }
    if ($('action').dataset.action === 'settings') { await openSettings(current.provider); return; }
    $('action').disabled = true; $('action').textContent = 'Retrying…';
    try { await player({ type: 'retry' }); } finally { $('action').disabled = false; await refresh(); }
  };
  $('settings').onclick = () => openSettings('');
  $('export').onclick = async () => {
    exporting = true; $('export').disabled = true; toast('Preparing TXT…');
    try {
      const data = await player({ type: 'exportSubtitles' });
      if (!data || data.connectionIssue) throw new Error('Reload the video page, then try exporting again.');
      const result = bilingualText(data, { includeTimestamps: current.exportTimestamps, includeTranslation: current.exportTranslation });
      // UTF-8 BOM keeps non-Latin translations readable in Windows text editors.
      const url = URL.createObjectURL(new Blob(['\uFEFF', result.text], { type: 'text/plain;charset=utf-8' }));
      const link = Object.assign(document.createElement('a'), { href: url, download: result.filename });
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      toast(result.includeTranslation ? `TXT download started · ${result.translated} / ${result.total} lines translated.` : `TXT download started · ${result.total} original lines.`, 'success');
    } catch (error) { toast(error.message, 'error'); }
    finally { exporting = false; await refresh(); }
  };
  // Asks once, since translating again may use paid quota; a second click within 5 s clears.
  $('retranslate').onclick = async () => {
    if (Date.now() > confirmUntil) {
      confirmUntil = Date.now() + 5000; $('retranslate').dataset.confirm = 'true';
      setTimeout(() => { if (Date.now() >= confirmUntil) delete $('retranslate').dataset.confirm; }, 5100);
      toast(`Click again to translate this video from the start.${current.provider === 'builtin' ? '' : ` Uses your ${PROVIDERS[current.provider].short} quota.`}`, '', 5000); return;
    }
    confirmUntil = 0; delete $('retranslate').dataset.confirm;
    clearing = true; $('retranslate').disabled = true; toast('Clearing this video…');
    try {
      const result = await player({ type: 'clearVideo' });
      if (!result || result.connectionIssue) throw new Error('Reload the video page, then try again.');
      if (!result.ok) throw new Error(result.error);
      toast(result.cleared ? `Cleared ${result.cleared} saved line${result.cleared > 1 ? 's' : ''}. Translating from the start.` : 'Nothing was saved for this video. Translating from the start.', 'success');
    } catch (error) { toast(error.message, 'error'); }
    finally { clearing = false; await refresh(); }
  };
  $('copy').onclick = async e => {
    e.preventDefault();
    const snapshot = await player({ type: 'snapshot' }).catch(() => null);
    if (!snapshot || snapshot.connectionIssue) { toast('Open the video first, then copy diagnostics.', 'error'); return; }
    try { await navigator.clipboard.writeText(JSON.stringify(snapshot, null, 2)); toast('Diagnostics copied. Paste them into your issue report.', 'success'); }
    catch { toast('Could not copy. Try again.', 'error'); }
  };
  await refresh(); setInterval(refresh, 1500);
} catch (e) { draw({ tone: 'error', status: e.message }); }
