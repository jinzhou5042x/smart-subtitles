// What the popup and the settings page share: messages to the background, the language list and
// the sliders (subtitle size, playback speed).
import './languages.js';
export const $ = id => document.getElementById(id);
// Settings writes from this page: one started or finished since a read began makes that read stale
// (it may hold the value from before the viewer's change), so the read must not be shown.
let writes = 0, writing = 0;
export const settingsWrites = () => writing ? -1 : writes;
export async function call(message, fallback = 'Request failed') {
  const saving = message?.type === 'saveSettings';
  if (saving) { writes++; writing++; }
  let r;
  try { r = await chrome.runtime.sendMessage(message); } finally { if (saving) { writes++; writing--; } }
  if (!r?.ok) throw Object.assign(new Error(r?.error || fallback), { code: r?.code });
  return r.data;
}
export function fillLanguages(select) { for (const language of globalThis.SubtitleLanguages.list) select.append(new Option(language.name, language.code)); }
// How each slider writes its value beside it.
const FORMATS = { fontSize: String, originalFontSize: String, playbackRate: value => `${Number(value).toFixed(2)}×` };
// The slider for the setting `name` (#name, with its value in #nameValue), and its − and + buttons
// (#nameDown, #nameUp) when it has them, one step each. It saves while it moves, so the video
// shows the change at once.
// Sliders with a change not yet saved: a reply to an earlier save must not move them back
// (two quick clicks on − would otherwise count once on a slow computer).
const editing = new Set();
export function bindRange(name, onSaved, onError) {
  const input = $(name), down = $(name + 'Down'), up = $(name + 'Up');
  let timer = null;
  const save = () => {
    timer = null; const sent = Number(input.value);
    return call({ type: 'saveSettings', settings: { [name]: sent } }).then(value => {
      if (!timer && Number(input.value) === sent) editing.delete(name);
      onSaved(value);
    }, e => { editing.delete(name); onError(e); });
  };
  input.oninput = () => { showValue(name); editing.add(name); clearTimeout(timer); timer = setTimeout(save, 120); };
  input.onchange = () => { clearTimeout(timer); void save(); };
  // A click is one finished step: saved at once. Only dragging waits for the slider to rest.
  const step = move => { move(); showValue(name); editing.add(name); clearTimeout(timer); void save(); };
  if (down) down.onclick = () => step(() => input.stepDown());
  if (up) up.onclick = () => step(() => input.stepUp());
}
// The value beside the slider; a button at the end of the range is disabled.
function showValue(name) {
  const input = $(name), down = $(name + 'Down'), up = $(name + 'Up');
  $(name + 'Value').value = FORMATS[name](input.value);
  if (down) down.disabled = Number(input.value) <= Number(input.min);
  if (up) up.disabled = Number(input.value) >= Number(input.max);
}
// Translation and original size: one slider while linked, a second one for the original when not.
export function showSizes(preferences) {
  const linked = preferences.linkSizes !== false, label = $('fontSizeLabel'), link = $('linkSizes');
  $('originalSizeRow').hidden = linked;
  label.textContent = linked ? label.dataset.linked : label.dataset.separate;
  link.setAttribute('aria-pressed', String(linked));
  link.title = linked ? 'Translation and original share this size. Click to size them separately.' : 'Click to give both lines the same size';
  showRange('fontSize', preferences.fontSize); showRange('originalFontSize', preferences.originalFontSize ?? preferences.fontSize);
}
// The row answers at once; a failed save puts it back.
export function bindSizeLink(onSaved, onError) {
  $('linkSizes').onclick = () => {
    const linked = $('linkSizes').getAttribute('aria-pressed') === 'true', shown = { linkSizes: !linked, fontSize: $('fontSize').value, originalFontSize: linked ? $('fontSize').value : $('originalFontSize').value };
    showSizes(shown);
    return call({ type: 'saveSettings', settings: { linkSizes: !linked } })
      .then(value => { onSaved(value); showSizes(value); }, error => { showSizes({ ...shown, linkSizes: linked }); onError(error); });
  };
}
// The saved value, unless the viewer is moving the slider.
export function showRange(name, value) {
  if (document.activeElement !== $(name) && !editing.has(name)) { $(name).value = value; showValue(name); }
}
