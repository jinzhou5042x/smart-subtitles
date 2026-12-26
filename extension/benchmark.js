// The model chart in Settings: one point per model, its translation score across and what an episode costs up,
// so the lower right is best. The numbers come from scripts/benchmark.mjs, never from a guess.
import { modelInfo, money, PROVIDERS } from './translators.js';

// The pick: the cheapest model within CLOSE points of the best score.
export const CLOSE = 3;
export function pick(models) {
  const best = Math.max(...models.map(m => m.score));
  return models.filter(m => m.score >= best - CLOSE).sort((a, b) => a.usd - b.usd || b.score - a.score)[0];
}
// OpenRouter resells models that others here have too: said, so two points never share a name.
export const nameOf = m => `${modelInfo(m.provider, m.model)?.[1] || PROVIDERS[m.provider].short}${m.provider === 'openrouter' ? ' (OpenRouter)' : ''}`;
// The finding in one sentence, from the numbers alone.
export function verdict(models) {
  const chosen = pick(models), best = models.reduce((a, b) => b.score > a.score ? b : a), times = Math.round(best.usd / chosen.usd);
  if (chosen === best) return [nameOf(chosen), 'has the best score, and nothing close to it costs less.'];
  const gap = best.score - chosen.score, near = gap < 0.5 ? `As good as ${nameOf(best)}` : `Within ${Math.ceil(gap)} ${Math.ceil(gap) === 1 ? 'point' : 'points'} of ${nameOf(best)}`;
  return [nameOf(chosen), times >= 2 ? `${near}, at 1/${times} of the cost.` : `${near}, for less.`];
}

const svg = (tag, attributes = {}, text) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attributes)) e.setAttribute(k, v); if (text !== undefined) e.textContent = text; return e; };
// box: the element to draw in; using: { provider, model } in use; onPick(provider, model): a point was chosen.
export function drawChart(box, models, { using = {}, onPick = () => {} } = {}) {
  const W = box.clientWidth, H = Math.round(Math.max(270, Math.min(340, W * 0.62))), left = 46, right = 14, top = 26, bottom = 38;
  if (!W) return;
  const scores = models.map(m => m.score), costs = models.map(m => m.usd), chosen = pick(models);
  const x0 = Math.floor((Math.min(...scores) - 1) / 5) * 5, x1 = Math.min(100, Math.ceil((Math.max(...scores) + 1) / 5) * 5);
  const y0 = Math.floor(Math.log10(Math.min(...costs) * 0.8)), y1 = Math.log10(Math.max(...costs) * 1.6);
  const x = score => left + (score - x0) / (x1 - x0) * (W - left - right), y = usd => H - bottom - (Math.log10(usd) - y0) / (y1 - y0) * (H - top - bottom);
  const root = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'group', 'aria-label': 'Translation score and cost per episode of each model' });
  root.append(svg('text', { x: 0, y: 11, class: 'axis' }, 'Cost per episode'), svg('text', { x: W - right, y: H - 4, class: 'axis', 'text-anchor': 'end' }, 'Translation score →'));
  for (let p = y0; p <= y1; p++) { const at = y(10 ** p); root.append(svg('line', { x1: left, x2: W - right, y1: at, y2: at, class: 'grid' }), svg('text', { x: left - 8, y: at + 4, class: 'tick', 'text-anchor': 'end' }, p < -2 ? `$${10 ** p}` : money(10 ** p))); }
  const step = x1 - x0 > 30 ? 10 : 5;
  for (let s = Math.ceil(x0 / step) * step; s <= x1; s += step) root.append(svg('text', { x: x(s), y: H - bottom + 17, class: 'tick', 'text-anchor': s === x1 ? 'end' : 'middle' }, s));
  box.querySelector('svg')?.remove(); box.prepend(root);
  const tip = box.querySelector('.tip'), isUsing = m => m.provider === using.provider && (m.model || '') === (using.model || '');
  const taken = models.map(m => { const own = isUsing(m) ? 12 : 8; return { l: x(m.score) - own, r: x(m.score) + own, t: y(m.usd) - own, b: y(m.usd) + own }; });
  const hits = b => b.l < left || b.r > W || b.t < 14 || b.b > H - bottom || taken.some(o => b.l < o.r && b.r > o.l && b.t < o.b && b.b > o.t);
  // The pick and the model in use are named first; a name with no free place is left to the pointer and the table.
  const order = [...models].sort((a, b) => (b === chosen) - (a === chosen) || isUsing(b) - isUsing(a) || b.score - a.score);
  for (const m of order) {
    const cx = x(m.score), cy = y(m.usd), kind = m === chosen ? 'pick' : '';
    const g = svg('g', { class: `point ${kind}`, tabindex: 0, role: 'button', 'aria-label': `${nameOf(m)}: score ${m.score.toFixed(1)}, about ${money(m.usd)} an episode${isUsing(m) ? ', in use' : ''}` });
    g.append(svg('circle', { cx, cy, r: 14, class: 'hit' }));
    if (isUsing(m)) g.append(svg('circle', { cx, cy, r: 9.5, class: 'using' }));
    g.append(svg('circle', { cx, cy, r: 5.5, class: 'dot' }));
    const label = svg('text', { class: 'name' }, nameOf(m)); g.append(label); root.append(g);
    const w = label.getComputedTextLength(), gap = isUsing(m) ? 14 : 10;
    const place = [[cx + gap, cy + 4], [cx - gap - w, cy + 4], [cx - w / 2, cy - gap - 3], [cx - w / 2, cy + gap + 11], [cx + 6, cy - gap], [cx - w - 6, cy - gap], [cx + 6, cy + gap + 9], [cx - w - 6, cy + gap + 9]]
      .map(([l, b]) => ({ l, r: l + w, t: b - 11, b: b + 3, base: b })).find(b => !hits(b));
    if (place) { label.setAttribute('x', place.l); label.setAttribute('y', place.base); taken.push(place); } else label.remove();
    const show = () => {
      tip.replaceChildren(Object.assign(document.createElement('strong'), { textContent: nameOf(m) }), `Score ${m.score.toFixed(1)} · ${money(m.usd)} an episode`); tip.hidden = false;
      const half = tip.offsetWidth / 2; tip.style.left = `${Math.max(0, Math.min(W - 2 * half, cx - half))}px`; tip.style.top = `${cy - tip.offsetHeight - 14 < 0 ? cy + 16 : cy - tip.offsetHeight - 14}px`;
    };
    const hide = () => { tip.hidden = true; };
    g.addEventListener('pointerenter', show); g.addEventListener('pointerleave', hide); g.addEventListener('focus', show); g.addEventListener('blur', hide);
    g.addEventListener('click', () => onPick(m.provider, m.model));
    g.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(m.provider, m.model); } });
  }
}
// The whole block: the finding, the chart, and every number in a table.
export function renderBenchmark(section, results, options = {}) {
  section.hidden = !results?.models?.length;
  if (section.hidden) return;
  const key = JSON.stringify([results.date, options.using, section.clientWidth]);
  if (section.dataset.key === key) return; section.dataset.key = key;
  const [name, why] = verdict(results.models), q = s => section.querySelector(s);
  q('.verdict strong').textContent = name; q('.verdict span').textContent = why;
  drawChart(q('.chart'), results.models, options);
  q('tbody').replaceChildren(...[...results.models].sort((a, b) => b.score - a.score).map(m => {
    const row = document.createElement('tr'); for (const text of [nameOf(m), m.score.toFixed(1), money(m.usd)]) row.append(Object.assign(document.createElement('td'), { textContent: text })); return row;
  }));
  q('.method').textContent = `${results.lines} subtitle lines, ${results.pair}, each model at its default thinking. Scored blind by ${results.judges.join(' and ')}. Costs are for a 45-minute episode. ${results.date}.`;
}
