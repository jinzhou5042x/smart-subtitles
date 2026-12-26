// What the popup and the settings page share: messages to the background, the language list and
// the sliders (subtitle size, playback speed), each with − and + buttons.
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
// A choice in a list: what is said beside its name (after a dash, a dot, or "(default)") is set apart from it (quill.css).
export function choice(text, value) {
  const option = new Option(text, value), [, name, joint, aside, end = ''] = /^(.+?)( — | · )(.+)$/.exec(text) || /^(.+)( \()(default|recommended|not set up)(\))$/.exec(text) || [];
  const part = (className, text) => Object.assign(document.createElement('span'), { className, textContent: text });
  if (name) option.replaceChildren(name, part('joint', joint), part('aside', aside), ...(end ? [part('joint', end)] : []));
  return option;
}
// Languages in alphabetical order, each with its own name for itself ("Spanish — español"), so a
// viewer finds theirs whichever name they look for.
const OWN_NAMES = { 'zh-CN': '简体中文', 'zh-TW': '繁體中文' };
const endonym = code => { if (OWN_NAMES[code]) return OWN_NAMES[code]; try { const own = new Intl.DisplayNames([code], { type: 'language' }).of(code); return own && own !== code ? own : ''; } catch { return ''; } };
export function fillLanguages(select) {
  const languages = [...globalThis.SubtitleLanguages.list].sort((a, b) => a.name.localeCompare(b.name, 'en'));
  for (const { code, name } of languages) { const own = endonym(code); select.append(choice(own && own.toLowerCase() !== name.toLowerCase() ? `${name} — ${own}` : name, code)); }
}
// A select's choice. On Windows a closed select changes at every arrow key, so a choice made with the keyboard
// counts once the viewer rests on it or leaves (one picked in an open list counts at once): passing over a language or a model must not save it, open a page or
// send a paid request. Until then `data-pending` says not to put the saved choice back. commit(byKey) also runs when the page closes first.
export function onChoose(select, commit) {
  const open = () => { try { return select.matches(':open'); } catch { return false; } };   // Chrome 133 and later
  let keyed = false, timer = null;
  const now = () => { if (timer === null) return; clearTimeout(timer); timer = null; delete select.dataset.pending; commit(true); };
  select.addEventListener('keydown', () => { keyed = !open(); });
  select.addEventListener('pointerdown', () => { keyed = false; });
  select.addEventListener('change', () => { clearTimeout(timer); timer = null; if (keyed) { select.dataset.pending = 'true'; timer = setTimeout(now, 900); } else { delete select.dataset.pending; commit(false); } });
  select.addEventListener('blur', now); addEventListener('pagehide', now);
}
// How each slider writes its value beside it.
const FORMATS = { fontSize: String, subtitleOffset: value => `${Math.round(value * 100)}%`, playbackRate: value => `${Number(Number(value).toFixed(2))}×` };
// The slider for the setting `name` (#name, with its value in #nameValue), and its − and + buttons
// (#nameDown, #nameUp) when it has them, one step each. It saves while it moves, so the video
// shows the change at once.
// Sliders with a change not yet saved: a reply to an earlier save must not move them back
// (two quick clicks on − would otherwise count once on a slow computer).
const editing = new Set(), dragging = new Set();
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
  input.addEventListener('pointerdown', () => dragging.add(name));
  input.addEventListener('pointerup', () => dragging.delete(name)); input.addEventListener('pointercancel', () => dragging.delete(name));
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
  // How far the track is filled, for the slider's style. The thumb's own width (16 px) is left out
  // at both ends, so the fill ends under its centre.
  const share = (Number(input.value) - Number(input.min)) / (Number(input.max) - Number(input.min)) || 0;
  input.style.setProperty('--p', `calc(${share} * (100% - 16px) + 8px)`);
  input.setAttribute('aria-valuetext', FORMATS[name](input.value));
  // A button that reaches its end is disabled: the keyboard's place goes to the slider, not to nowhere.
  if ((down === document.activeElement && Number(input.value) <= Number(input.min)) || (up === document.activeElement && Number(input.value) >= Number(input.max))) input.focus();
  if (down) down.disabled = Number(input.value) <= Number(input.min);
  if (up) up.disabled = Number(input.value) >= Number(input.max);
}
// The saved value, unless the viewer is changing it (dragging, or a save not answered yet).
export function showRange(name, value) {
  if (!editing.has(name) && !dragging.has(name)) { $(name).value = value; showValue(name); }
}
