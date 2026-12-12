// The two subtitle lines over the picture. Knows nothing about players, tracks or translation:
// it is told where the picture is and what to show.
(function (scope) {
  const ID = 'smart-subtitles';
  // The size setting is in pixels on a picture 720 pixels high (a 1280 × 720 player); the lines
  // grow and shrink with the picture, as the players' own captions do.
  const REFERENCE_HEIGHT = 720;
  // A line too long for two rows at its size is made smaller, down to this share of it; below
  // that it takes a third row instead of becoming unreadable. Both lines shrink together.
  const MIN_FIT = 0.7;
  // How much smaller both lines may get so the original fits on one row (owner, 2026-12-12).
  const ONE_ROW = 0.85;
  // How far a click may move and still be a click (it goes to the player) rather than a drag.
  const DRAG_THRESHOLD = 4;
  // Fonts per script: each language's own glyph forms (Japanese kanji are not drawn as Chinese).
  const FONTS = {
    base: '"Segoe UI Variable Text","Segoe UI",system-ui,-apple-system,sans-serif',
    ja: '"Hiragino Sans","Hiragino Kaku Gothic ProN","Yu Gothic UI","Yu Gothic","Meiryo","Noto Sans CJK JP"',
    ko: '"Apple SD Gothic Neo","Malgun Gothic","Noto Sans CJK KR"',
    'zh-TW': '"PingFang TC","Microsoft JhengHei UI","Microsoft JhengHei","Noto Sans CJK TC"',
    yue: '"PingFang HK","Microsoft JhengHei UI","Microsoft JhengHei","Noto Sans CJK HK"',
    zh: '"PingFang SC","Microsoft YaHei UI","Microsoft YaHei","Noto Sans CJK SC"',
  };
  // Languages without an entry (Latin, Cyrillic, Arabic…) use the base fonts, as the English line does.
  const fontFor = lang => { const own = FONTS[lang] || FONTS[lang?.split('-')[0]]; return own && own !== FONTS.base ? `${own},${FONTS.base}` : FONTS.base; };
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
.line{display:block;text-align:center;max-width:calc(100% - 16px);width:max-content;flex-shrink:0;white-space:normal;text-wrap:balance;overflow-wrap:break-word;hyphens:manual;unicode-bidi:plaintext;line-height:1.22;border-radius:.22em;padding:.1em .5em .14em;color:#fff;font-size:var(--subtitle-size,26px);font-weight:600;letter-spacing:.005em;background:rgba(10,12,16,.62);box-shadow:0 .08em .5em rgba(0,0,0,.22),inset 0 0 0 1px rgba(255,255,255,.06);text-shadow:0 0 2px rgba(0,0,0,.9),0 1px 3px rgba(0,0,0,.7);forced-color-adjust:none;user-select:none}
@media (prefers-reduced-transparency:no-preference){.line{background:rgba(10,12,16,.56);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px)}}
.original{color:rgba(255,255,255,.94);margin-top:calc(var(--subtitle-size,26px)*.3)}
.line:empty{display:none}
.sep{margin:0 .38em;font-weight:300;opacity:.55}
.dragging .line{box-shadow:0 .08em .5em rgba(0,0,0,.22),inset 0 0 0 1px rgba(255,255,255,.06),0 0 0 2px rgba(47,194,125,.75)}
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
    const listeners = {
      pointerdown: e => { if (e.button === 0 && e.isPrimary && last && onLine(e)) drag = { y: e.clientY, from: position, at: position, moving: false, id: e.pointerId }; },
      pointermove: e => {
        if (!drag || e.pointerId !== drag.id) return;
        if (!drag.moving && Math.abs(e.clientY - drag.y) < DRAG_THRESHOLD) return;
        drag.moving = true; wrap.classList.add('dragging');
        e.preventDefault(); e.stopPropagation();
        drag.at = clamp(drag.from + (drag.y - e.clientY) / Math.max(1, last?.rect.height || 1)); if (last) draw(last);
      },
      pointerup: e => end(e), pointercancel: e => end(e),
      // The click that ends a drag is not a click on the player.
      click: e => { if (Date.now() < suppressClick) { e.preventDefault(); e.stopImmediatePropagation(); } },
    };
    function end(e) {
      if (!drag || e.pointerId !== drag.id) return;
      const moved = drag.moving; position = moved ? drag.at : position; drag = null; wrap.classList.remove('dragging');
      if (!moved) return;
      e.stopPropagation(); suppressClick = Date.now() + 400;
      if (last) draw(last);
      onMove(position);
    }
    for (const [type, listener] of Object.entries(listeners)) window.addEventListener(type, listener, true);

    // Each line at the chosen size. The original goes on one row where a slightly smaller size
    // (not below ONE_ROW) allows it; a line that needs more than two rows makes both smaller (not
    // below MIN_FIT). Both lines always change by the same factor, so the pair stays in
    // proportion. Measured only when the text, size or width changes.
    let fitted = '';
    function fit(size, width) {
      const key = JSON.stringify([translatedLine.shown, originalLine.shown, Math.round(size * 2) / 2, Math.round(width)]);
      if (fitted === key) return;
      fitted = key;
      const lines = [translatedLine, originalLine].filter(line => line.textContent);
      for (const line of [translatedLine, originalLine]) line.style.width = '';
      const set = px => { host.style.setProperty('--subtitle-size', `${Math.max(12, px)}px`); };
      const fits = () => lines.every(line => rowsOf(line) <= 2);
      const oneRow = () => !originalLine.textContent || rowsOf(originalLine) <= 1;
      // The largest size from low to high at which test() holds, or null.
      const largest = (low, high, test) => {
        set(low); if (!test()) return null;
        while (high - low > 0.5) { const mid = (low + high) / 2; set(mid); if (test()) low = mid; else high = mid; }
        return low;
      };
      set(size);
      // Not laid out (hidden player): measure again on the next draw.
      if (lines.some(line => !Number.isFinite(rowsOf(line)))) { fitted = ''; return; }
      if (!oneRow()) { const one = largest(size * ONE_ROW, size, () => oneRow() && fits()); if (one !== null) { set(one); hug(lines); return; } set(size); }
      if (!fits()) { const smaller = largest(size * MIN_FIT, size, fits); set(smaller ?? size * MIN_FIT); }
      hug(lines);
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
    // view: { parent, rect (the picture), size (setting), translated, original, lang (of the
    //   translation), notice, lift (px the player's controls cover at the bottom) }
    function draw(view) {
      last = view;
      const { parent, rect } = view, scale = rect.height / REFERENCE_HEIGHT;
      const size = Math.max(12, (Number(view.size) || 40) * scale);
      if (parent && parent instanceof HTMLVideoElement === false && host.parentNode !== parent) parent.append(host);
      host.style.setProperty('--badge-size', `${Math.max(12, size * 0.45)}px`);
      wrap.style.paddingBottom = `${Math.max(16, rect.height * 0.07) + (view.lift || 0) + (drag?.moving ? drag.at : position) * rect.height}px`;
      Object.assign(host.style, { display: 'block', left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px' });
      if (translatedLine.lang !== (view.lang || '')) { translatedLine.lang = view.lang || ''; translatedLine.style.fontFamily = fontFor(view.lang); fitted = ''; }
      originalLine.style.fontFamily = fontFor('en');
      show(translatedLine, rows(view.translated)); show(originalLine, rows(view.original));
      fit(size, rect.width);
      if (badge.textContent !== (view.notice || '')) badge.textContent = view.notice || '';
    }
    return {
      draw,
      hide() { host.style.display = 'none'; },
      remove() { host.remove(); for (const [type, listener] of Object.entries(listeners)) window.removeEventListener(type, listener, true); },
      // The stored position; ignored while the viewer is dragging.
      set position(value) { if (!drag?.moving) position = clamp(value); },
      // Read-only facts for inspection from the page; never read back by the extension.
      // Written only when changed: every attribute write is a mutation the player's observers see.
      describe(facts) { for (const [key, value] of Object.entries(facts)) { const text = value == null ? '' : String(value); if (host.dataset[key] !== text) host.dataset[key] = text; } }
    };
  }
  scope.SubtitleOverlay = { createOverlay, REFERENCE_HEIGHT, rows };
})(globalThis);
