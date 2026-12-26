// The two subtitle lines over the picture. Knows nothing about players, tracks or translation:
// it is told where the picture is and what to show.
(function (scope) {
  const ID = 'smart-subtitles';
  // The size setting is in pixels on a picture 720 pixels high (a 1280 × 720 player); the lines
  // grow and shrink with the picture, as the players' own captions do.
  const REFERENCE_HEIGHT = 720;
  // Each line may take up to three rows at the chosen size (owner, 2026-12-13: "只有3行都放不下的时候，
  // 才会缩小"; replaces shrinking to keep the original on one row and two rows at most). A line too long
  // for three rows makes both smaller, down to this share; below that it takes more rows instead of
  // becoming unreadable. Both lines shrink together.
  const MAX_ROWS = 3, MIN_FIT = 0.7;
  // How far a click may move and still be a click (it goes to the player) rather than a drag.
  const DRAG_THRESHOLD = 4;
  // The viewer's colors (Settings → Subtitles), by name; an unknown name is white.
  // A line's color by name, or any other as #rrggbb.
  const colorOf = value => (Object.hasOwn(COLORS, value ?? '') ? COLORS[value] : /^#[0-9a-f]{6}$/.test(value) ? value : COLORS.white);
  const COLORS = { white: '#ffffff', yellow: '#ffe14d', cyan: '#7fe3ff', green: '#9df08a', gray: '#c9ced6' };
  // How dark the backing behind each line is; 'none' leaves the text on the picture with its shadow.
  const BACKINGS = { dark: [.62, .56], light: [.32, .28], none: [0, 0] };
  // Fonts per script: each language's own glyph forms (Japanese kanji are not drawn as Chinese).
  // Yu Gothic before its UI version, whose kana are squeezed.
  const FONTS = {
    base: '"Segoe UI Variable Text","Segoe UI",system-ui,-apple-system,sans-serif',
    ja: '"Hiragino Sans","Hiragino Kaku Gothic ProN","Yu Gothic","Yu Gothic UI","Meiryo","Noto Sans CJK JP"',
    ko: '"Apple SD Gothic Neo","Malgun Gothic","Noto Sans CJK KR"',
    'zh-TW': '"PingFang TC","Microsoft JhengHei UI","Microsoft JhengHei","Noto Sans CJK TC"',
    yue: '"PingFang HK","Microsoft JhengHei UI","Microsoft JhengHei","Noto Sans CJK HK"',
    zh: '"PingFang SC","Microsoft YaHei UI","Microsoft YaHei","Noto Sans CJK SC"',
  };
  // Serif: the same scripts in their book faces. Only fonts that systems bring: nothing is downloaded.
  const SERIF = {
    base: 'Georgia,"Noto Serif","Times New Roman",serif',
    ja: '"Hiragino Mincho ProN","Yu Mincho","Noto Serif CJK JP","Noto Serif JP"',
    ko: '"Noto Serif CJK KR","Noto Serif KR",AppleMyungjo,Batang',
    'zh-TW': '"Songti TC","Noto Serif CJK TC","Noto Serif TC",PMingLiU',
    yue: '"Songti TC","Noto Serif CJK HK","Noto Serif HK",PMingLiU',
    zh: '"Songti SC","Source Han Serif SC","Noto Serif CJK SC","Noto Serif SC",SimSun',
  };
  const FACES = { standard: FONTS, wide: { ...FONTS, base: 'Verdana,"DejaVu Sans",Geneva,sans-serif' }, serif: SERIF };
  const WEIGHTS = { regular: 400, semibold: 600, bold: 700 };
  // Languages without an entry (Latin, Cyrillic, Arabic…) use the base fonts, as the English line does.
  const fontFor = (lang, face = FONTS) => { const own = face[lang] || face[lang?.split('-')[0]]; return own && own !== face.base ? `${own},${face.base}` : face.base; };
  // What a line shows, as parts on one row (owner, 2026-12-12: one row where possible). A cue's
  // own line breaks are joined with a space; a speaker's dash ("- Where?\n- Home.") or a second cue
  // on screen starts a new part, drawn after a thin separator instead of the dash.
  // A speaker's dash: one or two hyphens or en dashes before a word (not "-10 degrees"), or an em
  // dash followed by a space ("—and then" goes on a sentence; it is not a new speaker).
  // ">>" (broadcast captions, as on Peacock) marks a new speaker too; it is never shown.
  const DASH = /^(?:>>\s*|[-‐–]{1,2}\s*(?=[^\s\d.,])|—\s+)/, CHEVRONS = /^>>\s*/;
  // Chinese and Japanese text runs on without spaces: a line break between two such characters joins
  // without one (Korean keeps its spaces).
  const CJK = /[　-ヿ㐀-鿿豈-﫿＀-￯]/;
  const join = (a, b) => (CJK.test(a.at(-1)) && CJK.test(b[0]) ? a + b : `${a} ${b}`);
  const speakers = cue => cue.split('\n').map(part => part.replace(/\s+/g, ' ').trim()).filter(Boolean)
    .reduce((out, part) => (DASH.test(part) || !out.length ? out.push(part) : (out[out.length - 1] = join(out[out.length - 1], part)), out), []);
  // Cues on screen together come separated by a blank line (content.js lines()).
  const rows = text => {
    const parts = String(text || '').split(/\n\s*\n/).flatMap(speakers);
    return (parts.length > 1 ? parts.map(part => part.replace(DASH, '')) : parts.map(part => part.replace(CHEVRONS, ''))).map(part => part.trim()).filter(Boolean);
  };
  // Writes the parts with a thin bar between them; only when they changed.
  function show(line, parts) {
    const key = parts.join('\n');
    if (line.shown === key) return false;
    line.shown = key;
    // The bar is glued to the part before it (word joiner) and a row may break only after it, so it
    // never starts a row. Its margins are the spacing (no spaces: CJK punctuation has its own).
    line.replaceChildren(...parts.flatMap((part, i) => {
      if (!i) return [document.createTextNode(part)];
      const bar = document.createElement('span'); bar.className = 'sep'; bar.setAttribute('aria-hidden', 'true'); bar.textContent = '|';
      return [document.createTextNode('\u2060'), bar, document.createTextNode('\u200b' + part)];
    }));
    return true;
  }

  // Rows a line takes now (its height over its line height).
  const rowsOf = line => { const css = getComputedStyle(line); return Math.round((line.getBoundingClientRect().height - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom)) / parseFloat(css.lineHeight)); };

  // onMove(fraction): the viewer dragged the lines; the position is a fraction of the picture
  // height, so it follows resizing and full screen.
  function createOverlay({ onMove = () => {} } = {}) {
    // Previous extension contexts (each reload or update of the extension) may have left overlays.
    for (const old of document.querySelectorAll('#' + ID)) old.remove();
    const host = document.createElement('div'); host.id = ID;
    // Set inline as well as in :host, so no rule of the page can make the overlay take clicks.
    host.style.setProperty('pointer-events', 'none', 'important');
    const shadow = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    // Each line sits on its own soft backing (blurred where the viewer allows transparency); both
    // lines have the same size and weight, the original slightly lighter. Padding and corners are
    // in em, so they scale with the size. The lines never take clicks: a click on them reaches the
    // player (pause, full screen), and a drag is recognised from the page's own pointer events.
    style.textContent = `:host{all:initial;position:fixed;z-index:2147483646;pointer-events:none;display:none}*{box-sizing:border-box}
.wrap{position:absolute;inset:0;display:flex;align-items:center;justify-content:flex-end;flex-direction:column;text-align:center;-webkit-font-smoothing:antialiased;pointer-events:none;transition:padding-bottom .18s ease-out}
.wrap.dragging{transition:none}
@media (prefers-reduced-motion:reduce){.wrap{transition:none}}
.line{display:block;text-align:center;max-width:calc(100% - 16px);width:max-content;flex-shrink:0;white-space:normal;text-wrap:balance;overflow-wrap:break-word;hyphens:manual;unicode-bidi:plaintext;line-height:1.22;border-radius:.22em;padding:.1em .5em .14em;color:var(--translated-color,#fff);font-size:var(--subtitle-size,26px);font-weight:var(--weight,600);font-variant-numeric:lining-nums;letter-spacing:.005em;background:rgba(10,12,16,var(--backing,.62));box-shadow:0 .08em .5em rgba(0,0,0,.22),inset 0 0 0 1px rgba(255,255,255,.06);text-shadow:0 0 .07em rgba(0,0,0,.9),0 .035em .1em rgba(0,0,0,.7);forced-color-adjust:none;user-select:none}
@media (prefers-reduced-transparency:no-preference){.line{background:rgba(10,12,16,var(--backing-soft,.56));-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px)}}
.bare .line{box-shadow:none;-webkit-backdrop-filter:none;backdrop-filter:none;text-shadow:0 0 .07em #000,0 0 .1em #000,0 .035em .14em rgba(0,0,0,.9)}
/* Dense characters stand a little apart. */
.line:lang(zh),.line:lang(ja),.line:lang(yue){letter-spacing:.02em}
/* An outline: drawn under the letters, so they keep their own shape and weight. */
.edged .line{-webkit-text-stroke:var(--edge) #000;paint-order:stroke fill;stroke-linejoin:round;text-shadow:0 .04em .12em rgba(0,0,0,.6)}
/* Blurred until the pointer is over the subtitles (Settings → Subtitles → Translation). */
.veiled .line:not(.original){filter:blur(.3em);transition:filter .12s}
.veiled.reveal .line:not(.original),.veiled.shown .line:not(.original),.veiled.dragging .line:not(.original){filter:none}
@media (prefers-reduced-motion:reduce){.veiled .line{transition:none}}
.original{color:var(--original-color,rgba(255,255,255,.94));margin-top:calc(var(--subtitle-size,26px)*.3)}
.line:empty{display:none}
.sep{margin:0 .38em;font-weight:300;opacity:.55}
.dragging .line{box-shadow:0 .08em .5em rgba(0,0,0,.22),inset 0 0 0 1px rgba(255,255,255,.06),0 0 0 2px rgba(143,156,240,.85)}
.badge{max-width:88%;margin-bottom:.6em;padding:.35em .7em;border-radius:.4em;color:#fff;background:rgba(16,24,32,.82);font:500 var(--badge-size,13px)/1.35 system-ui,-apple-system,"Segoe UI",sans-serif;text-align:center;forced-color-adjust:none}.badge:empty{display:none}`;
    const wrap = document.createElement('div'); wrap.className = 'wrap';
    const badge = document.createElement('div'); badge.className = 'badge'; badge.setAttribute('role', 'status');
    // dir=auto with unicode-bidi:plaintext lays out right-to-left translations (Arabic, Hebrew, Persian) correctly.
    const translatedLine = document.createElement('div'); translatedLine.className = 'line'; translatedLine.dir = 'auto';
    const originalLine = document.createElement('div'); originalLine.className = 'line original'; originalLine.dir = 'ltr'; originalLine.lang = 'en';
    wrap.append(badge, translatedLine, originalLine); shadow.append(style, wrap);
    const clamp = value => Math.max(0, Math.min(0.85, Number(value) || 0));
    let drag = null, position = 0, last = null, suppressClick = 0;

    // Dragging the lines up or down. The page's pointer events are watched (capture phase) instead
    // of the lines taking them, so everything else under the lines keeps working.
    const onLine = e => host.style.display !== 'none' && [translatedLine, originalLine].some(line => {
      const r = line.getBoundingClientRect(); return r.width && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    });
    // Anywhere over the block of lines, the gap between them included, with a little margin.
    // Where the pointer was last (a still pointer must reveal or hide as lines come and go under it).
    let pointer = null;
    const overLines = e => {
      if (!e || host.style.display === 'none') return false;
      const boxes = [translatedLine, originalLine].map(line => line.getBoundingClientRect()).filter(r => r.width);
      if (!boxes.length) return false;
      const m = 8, left = Math.min(...boxes.map(r => r.left)) - m, right = Math.max(...boxes.map(r => r.right)) + m;
      const top = Math.min(...boxes.map(r => r.top)) - m, bottom = Math.max(...boxes.map(r => r.bottom)) + m;
      return e.clientX >= left && e.clientX <= right && e.clientY >= top && e.clientY <= bottom;
    };
    const listeners = {
      pointerdown: e => { if (e.button === 0 && e.isPrimary && last && onLine(e)) drag = { y: e.clientY, from: Math.min(position, reach), at: Math.min(position, reach), moving: false, id: e.pointerId }; },
      pointermove: e => {
        // A blurred translation shows while the pointer is over the lines.
        if (e.pointerType === 'mouse') { pointer = { clientX: e.clientX, clientY: e.clientY }; if (wrap.classList.contains('veiled')) wrap.classList.toggle('reveal', overLines(e)); }
        if (!drag || e.pointerId !== drag.id) return;
        if (!drag.moving && Math.abs(e.clientY - drag.y) < DRAG_THRESHOLD) return;
        drag.moving = true; wrap.classList.add('dragging');
        e.preventDefault(); e.stopPropagation();
        drag.at = clamp(drag.from + (drag.y - e.clientY) / Math.max(1, last?.rect.height || 1)); if (last) draw(last);
      },
      pointerout: e => { if (!e.relatedTarget && e.pointerType === 'mouse') { pointer = null; wrap.classList.remove('reveal'); } },
      pointerup: e => end(e), pointercancel: e => end(e),
      // The click that ends a drag is not a click on the player.
      click: e => { if (Date.now() < suppressClick) { e.preventDefault(); e.stopImmediatePropagation(); } },
    };
    function end(e) {
      if (!drag || e.pointerId !== drag.id) return;
      const moved = drag.moving; // Dropped at the top: the top without the player's controls too, which lifted the lines meanwhile.
      position = !moved ? position : drag.at < reach ? drag.at : clamp(reach + (last?.lift || 0) / Math.max(1, last?.rect.height || 1)); drag = null; wrap.classList.remove('dragging');
      // A touch screen has no pointer to hover with: a tap on the lines shows or hides a blurred translation,
      // and that tap does not reach the player.
      if (!moved && e.type === 'pointerup' && e.pointerType !== 'mouse' && wrap.classList.contains('veiled')) {
        wrap.classList.toggle('shown'); e.stopPropagation(); suppressClick = Date.now() + 400; return;
      }
      if (!moved) return;
      e.stopPropagation(); suppressClick = Date.now() + 400;
      if (last) draw(last);
      onMove(position);
    }
    for (const [type, listener] of Object.entries(listeners)) window.addEventListener(type, listener, true);

    // Each line at the chosen size; a line that needs more than MAX_ROWS rows makes both smaller (not
    // below MIN_FIT). Both lines always change by the same factor, so the pair stays in
    // proportion. Measured only when the text, size or width changes.
    let fitted = '', block = 0, reach = Infinity;   // the lines' height; the highest position at which they still fit
    function fit(size, width, room) {
      const key = JSON.stringify([translatedLine.shown, originalLine.shown, Math.round(size * 2) / 2, Math.round(width), Math.round(room)]);
      if (fitted === key) return;
      fitted = key;
      const lines = [translatedLine, originalLine].filter(line => line.textContent);
      for (const line of [translatedLine, originalLine]) line.style.width = '';
      const set = px => { host.style.setProperty('--subtitle-size', `${Math.max(12, px)}px`); };
      // The block's height from the top of the first line to the bottom of the last.
      const tall = () => { const boxes = lines.map(line => line.getBoundingClientRect()); return Math.max(...boxes.map(r => r.bottom)) - Math.min(...boxes.map(r => r.top)); };
      const fits = () => lines.every(line => rowsOf(line) <= MAX_ROWS) && tall() <= room;
      // The largest size from low to high at which test() holds, or null.
      const largest = (low, high, test) => {
        set(low); if (!test()) return null;
        while (high - low > 0.5) { const mid = (low + high) / 2; set(mid); if (test()) low = mid; else high = mid; }
        return low;
      };
      set(size);
      // Not laid out (hidden player): measure again on the next draw.
      if (lines.some(line => !Number.isFinite(rowsOf(line)))) { fitted = ''; return; }
      if (!fits()) {
        const smaller = largest(size * MIN_FIT, size, fits);
        set(smaller ?? size * MIN_FIT);
        // Even more rows at the smallest share must stay inside the picture: smaller still, then (not below 12 px).
        if (smaller === null && tall() > room) set(largest(12, size * MIN_FIT, () => tall() <= room) ?? 12);
      }
      hug(lines);
      block = lines.length ? tall() : 0;
    }
    // A wrapped block keeps the full width it wrapped at; narrow each backing to its widest row,
    // so it hugs the text as a one-row line does.
    function hug(lines) {
      for (const line of lines) {
        if (line.getClientRects()[0]?.height <= parseFloat(getComputedStyle(line).lineHeight) * 1.5 + 1) continue;
        const range = document.createRange(); range.selectNodeContents(line);
        // One rectangle per text piece, not per row: group them by row and take each row's extent.
        const rowsSeen = new Map();
        for (const r of range.getClientRects()) {
          if (!r.width) continue;
          const key = Math.round(r.top + r.height / 2), row = [...rowsSeen.keys()].find(k => Math.abs(k - key) < r.height / 2);
          const span = rowsSeen.get(row ?? key) || [Infinity, -Infinity];
          rowsSeen.set(row ?? key, [Math.min(span[0], r.left), Math.max(span[1], r.right)]);
        }
        const widest = Math.max(0, ...[...rowsSeen.values()].map(([l, r]) => r - l));
        const css = getComputedStyle(line), before = rowsOf(line);
        if (!widest) continue;
        line.style.width = `${Math.ceil(widest + parseFloat(css.paddingLeft) + parseFloat(css.paddingRight)) + 1}px`;
        // Balanced wrapping may lay the text out again at the new width: never more rows.
        if (rowsOf(line) > before) line.style.width = '';
      }
    }
    // The font, its weight and the letters' edge, as chosen (Settings → Subtitles); another font needs measuring again.
    let typed = '';
    function type({ font, weight, edge } = {}) {
      const key = [font, weight, edge, translatedLine.lang, originalLine.lang].join('|'); if (typed === key) return;
      typed = key; fitted = '';
      const face = Object.hasOwn(FACES, font ?? '') ? FACES[font] : FONTS;
      for (const line of [translatedLine, originalLine]) line.style.fontFamily = fontFor(line.lang, face);
      host.style.setProperty('--weight', String(WEIGHTS[weight] || 600));
      wrap.classList.toggle('edged', edge === 'outline' || edge === 'thick'); host.style.setProperty('--edge', edge === 'thick' ? '.2em' : '.11em');
    }
    // view: { parent, rect (the picture), size (setting), type ({ font, weight, edge }), translated, original, lang (of the
    //   translation), source (the original's language, 'en' when left out), notice, lift (px the player's controls cover at the bottom) }
    function draw(view) {
      last = view;
      const { parent, rect } = view, scale = rect.height / REFERENCE_HEIGHT;
      const size = Math.max(12, (Number(view.size) || 40) * scale);
      const colors = view.colors || {}, backing = BACKINGS[colors.background] || BACKINGS.dark;
      host.style.setProperty('--translated-color', colorOf(colors.translation));
      host.style.setProperty('--original-color', colors.original && colors.original !== 'white' ? colorOf(colors.original) : 'rgba(255,255,255,.94)');
      host.style.setProperty('--backing', String(backing[0])); host.style.setProperty('--backing-soft', String(backing[1]));
      wrap.classList.toggle('bare', !backing[0]);
      if (!view.veil) wrap.classList.remove('veiled', 'reveal', 'shown'); else wrap.classList.add('veiled');
      if (parent && parent instanceof HTMLVideoElement === false && host.parentNode !== parent) parent.append(host);
      host.style.setProperty('--badge-size', `${Math.max(12, size * 0.45)}px`);
      const base = Math.max(16, rect.height * 0.07) + (view.lift || 0);
      Object.assign(host.style, { display: 'block', left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px' });
      if (translatedLine.lang !== (view.lang || '')) { translatedLine.lang = view.lang || ''; }
      if (originalLine.lang !== (view.source || 'en')) { originalLine.lang = view.source || 'en'; }
      type(view.type);
      show(translatedLine, rows(view.translated)); show(originalLine, rows(view.original));
      // The room at their usual place, less a margin at the top and the notice above them: moving the lines up
      // never makes them smaller, they stop where their first line reaches the top.
      const room = rect.height - base - Math.max(8, rect.height * 0.03) - (view.notice ? size * 1.6 : 0);
      fit(size, rect.width, room);
      reach = Math.max(0, (room - block) / Math.max(1, rect.height));
      wrap.style.paddingBottom = `${base + Math.min(drag?.moving ? drag.at : position, reach) * rect.height}px`;
      if (wrap.classList.contains('veiled') && pointer) wrap.classList.toggle('reveal', overLines(pointer));
      if (badge.textContent !== (view.notice || '')) badge.textContent = view.notice || '';
    }
    return {
      draw,
      hide() { host.style.display = 'none'; },
      // A blurred translation shown or blurred again by a key (H); false when nothing is blurred.
      toggleShown() { if (!wrap.classList.contains('veiled')) return null; return wrap.classList.toggle('shown'); },
      remove() { host.remove(); for (const [type, listener] of Object.entries(listeners)) window.removeEventListener(type, listener, true); },
      // The stored position; ignored while the viewer is dragging.
      set position(value) { if (!drag?.moving) position = clamp(value); },
      // The highest position at which the lines drawn last still fit.
      get top() { return reach; },
      // Read-only facts for inspection from the page; never read back by the extension.
      // Written only when changed: every attribute write is a mutation the player's observers see.
      describe(facts) { for (const [key, value] of Object.entries(facts)) { const text = value == null ? '' : String(value); if (host.dataset[key] !== text) host.dataset[key] = text; } }
    };
  }
  scope.SubtitleOverlay = { createOverlay, REFERENCE_HEIGHT, rows, COLORS, colorOf, BACKINGS };
})(globalThis);
