// The Translator API is a document API, so it runs beside the player, never in a worker.
// A real button supplies user activation if Chrome needs to download a language pack.
(function (scope) {
  const targetCode = code => ({ 'zh-CN': 'zh', 'zh-TW': 'zh-Hant' }[code] || code);
  // A language pair as one key: the target alone from English (what was stored before Chinese subtitles), else
  // 'zh>fr'. `this.target` and `packs` hold such keys.
  const pairOf = (target, source = 'en') => source && source !== 'en' ? `${source}>${target}` : target;
  const optionsOf = key => { const [source, target] = key.includes('>') ? key.split('>') : ['en', key]; return { sourceLanguage: source, targetLanguage: targetCode(target) }; };
  // A translator stays tied to the signal it was created with: when that signal aborts later (a time limit,
  // a cancelled request), every translation through it fails (live 2026-12-13: "TimeoutError" from the 4th
  // Short on, 10 s after creation). So the limit and the request's abort apply to creating it only.
  async function createTranslator(options, signal, ms) {
    const controller = new AbortController(), stop = () => controller.abort(signal.reason);
    const timer = setTimeout(() => controller.abort(new DOMException('Creating the translator took too long', 'TimeoutError')), ms);
    signal?.addEventListener('abort', stop, { once: true });
    try { signal?.throwIfAborted(); return await scope.Translator.create({ ...options, signal: controller.signal }); }
    finally { clearTimeout(timer); signal?.removeEventListener('abort', stop); }
  }
  class BuiltinTranslator {
    constructor() { this.target = ''; this.instance = null; this.created = 0; this.done = 0; this.button = null; this.pending = null; this.generation = 0; this.packs = new Set(); }
    async translate(cues, target, signal, source = 'en') {
      target = pairOf(target, source);
      if (typeof scope.Translator === 'undefined') throw Object.assign(new Error('Chrome’s translator is not available here. Update Chrome on a computer, or choose another translator in Settings.'), { needsUser: true });
      if (this.target !== target) { this.close(); this.target = target; }
      const generation = this.generation;
      const check = () => { signal?.throwIfAborted(); if (generation !== this.generation) throw new DOMException('Translation changed', 'AbortError'); };
      const options = optionsOf(target);
      if (!this.instance) {
        const availability = await scope.Translator.availability(options);
        check();
        if (availability === 'unavailable') throw Object.assign(new Error('Chrome cannot translate into this language. Choose another translator in Settings.'), { needsUser: true });
        if (availability === 'available') this.onDisk(target);
        if (this.pending || (availability !== 'available' && !navigator.userActivation?.isActive)) {
          this.offer(options);
          throw Object.assign(new Error('Click the blue button on the video: Chrome downloads this language once.'), { needsUser: true, awaiting: 'download' });
        }
        const instance = await createTranslator(options, signal, 120000);
        try { check(); } catch (e) { instance.destroy(); throw e; }
        this.instance = instance; this.created = Date.now(); this.done = 0;
      }
      const segments = [];
      for (const [index, cue] of cues.entries()) {
        check();
        let text;
        try { text = await this.instance.translate(cue.text.replace(/\s*\n\s*/g, ' '), { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000) }); }
        catch (error) {
          // Not our own cancel: this translator may be broken; the retry makes a new one.
          if (!signal?.aborted && generation === this.generation && this.instance) { this.instance.destroy(); this.instance = null; }
          // Chrome's message repeats its prefix ("Failed to execute 'translate' on 'Translator': …" four times, seen
          // 2026-12-15): the viewer gets one plain sentence instead.
          if (!signal?.aborted && (error?.name === 'TimeoutError' || /timed out/i.test(error?.message || ''))) throw Object.assign(new Error('Chrome’s translator did not answer for 30 s. Trying again; if it keeps happening, restart Chrome.'), { code: 'builtin_timeout', cueId: cue.id,
            // For Copy diagnostics (no subtitle text): which line, how long, whether the tab was hidden, how old the translator was.
            diagnostic: { kind: 'builtin_timeout', index, length: cue.text.length, hidden: globalThis.document?.visibilityState === 'hidden', instanceAge: Date.now() - this.created, doneOnInstance: this.done } });
          // (A DOMException's message cannot be changed: a new Error carries the plain text.)
          const plain = String(error?.message || '').replace(/^(?:Failed to execute '\w+' on '\w+': )+/, '');
          throw signal?.aborted || !error?.message || plain === error.message ? error : Object.assign(new Error(plain), { name: error.name, code: error.code });
        }
        check();
        if (!text?.trim()) throw new Error('Browser returned an empty translation. Retry or choose another translator.');
        segments.push({ sourceIds: [cue.id], text, start: cue.start, end: cue.end }); this.done++;
      }
      return segments;
    }
    // A paid translator's stand-in for the lines the viewer is waiting on (owner, 2026-12-13: "use chrome
    // translator to translate the first line"): only if Chrome already has the language (no download, no
    // button), each line handed to `each` as soon as it is done, and any failure is silent.
    async quick(cues, target, signal, each, source = 'en') {
      target = pairOf(target, source);
      try {
        // quickNote: why the last stand-in did or did not show (diagnostics; no subtitle text).
        if (typeof scope.Translator === 'undefined') { this.quickNote = 'no Translator API'; return; }
        if (this.target !== target) { this.close(); this.target = target; }
        const generation = this.generation;
        if (!this.instance) {
          if (this.quickMissing?.target === target && Date.now() - this.quickMissing.at < 60000) return;
          const options = optionsOf(target);
          this.quickCreating ||= (async () => {
            const availability = await scope.Translator.availability(options);
            if (availability !== 'available') { this.quickMissing = { target, at: Date.now() }; this.quickNote = `language ${availability}${this.packs.has(target) ? ' here, on disk: unlocked by a click' : ''}`; return null; }
            this.onDisk(target);
            return createTranslator(options, null, 10000);
          })().finally(() => { this.quickCreating = null; });
          const instance = await this.quickCreating;
          if (!instance) return;
          if (generation !== this.generation) { instance.destroy(); return; }
          if (this.instance && this.instance !== instance) instance.destroy(); else this.instance = instance;
        }
        for (const cue of cues) {
          signal?.throwIfAborted(); if (generation !== this.generation) return;
          const text = await this.instance.translate(cue.text.replace(/\s*\n\s*/g, ' '), { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000) });
          if (text?.trim() && generation === this.generation) each({ sourceIds: [cue.id], text, start: cue.start, end: cue.end, quick: true });
        }
        this.quickNote = `ok ${cues.length}`;
      } catch (error) {
        this.quickNote = `failed: ${error?.name || 'error'}`; // A stand-in only: the paid translation follows anyway.
        // Not our own cancel: this translator may be broken; the next line makes a new one.
        if (!signal?.aborted && this.instance) { this.instance.destroy(); this.instance = null; }
      }
    }
    // Chrome reports a language pack per site: one already on disk still reads "downloadable" on a site that has
    // not used it, and only a click of the viewer's there makes it usable (live 2026-12-13: en→zh "available" on
    // YouTube, Netflix, Disney+ and Peacock, "downloadable" on hulu.com and tv.apple.com). `packs`: the languages
    // Chrome has reported available on some site, so on disk (kept by the background; `onPack` adds one). Then the
    // viewer's first click or key on this site (Play, a title) unlocks it here, without a download. A language
    // never downloaded is left alone: that still takes the button.
    onDisk(target) { if (!this.packs.has(target)) { this.packs.add(target); this.onPack?.(target); } }
    async unlock(target, source = 'en') {
      target = pairOf(target, source);
      if (typeof scope.Translator === 'undefined' || !this.packs.has(target) || this.unlocking || this.unlocked === target || this.pending) return;
      if (this.instance && this.target === target) return;
      const options = optionsOf(target);
      this.unlocking = true;
      try {
        const availability = await scope.Translator.availability(options);
        // Available here already, or being downloaded, or not at all: nothing to unlock.
        if (availability !== 'downloadable') { if (availability === 'available') this.unlocked = target; return; }
        if (!navigator.userActivation?.isActive) return;
        if (this.target !== target) { this.close(); this.target = target; }
        const generation = this.generation;
        const instance = await createTranslator(options, null, 10000);
        if (generation !== this.generation || this.instance) { instance.destroy(); return; }
        this.instance = instance; this.unlocked = target; this.quickMissing = null; this.quickNote = 'unlocked by a click';
        // Chrome's own translator was waiting for its button: it goes on now.
        if (this.button) { this.button.remove(); this.button = null; this.unplace?.(); scope.dispatchEvent(new Event('quill-subtitles-builtin-ready')); }
      } catch { /* the button and the paid translator remain */ } finally { this.unlocking = false; }
    }
    offer(options) {
      if (this.button || this.pending) return;
      const host = document.createElement('div'); host.style.cssText = 'position:fixed;z-index:2147483647;transform:translate(-50%,-100%);';
      const shadow = host.attachShadow({ mode: 'closed' }), button = document.createElement('button');
      // Say what the click does: Chrome needs a click of the viewer's to download a language.
      const language = scope.SubtitleLanguages?.match?.(this.target.split('>').at(-1))?.name || 'your language';
      const ready = `Start ${language} subtitles`;
      button.textContent = ready; button.title = 'Chrome downloads this language once (it needs a click from you), then subtitles start.';
      button.style.cssText = 'font:500 15px system-ui;padding:12px 22px;border:0;border-radius:999px;background:#3446a8;color:white;cursor:pointer;box-shadow:0 2px 12px #0008'; shadow.append(button);
      // On the video, where the subtitles will be, inside what keeps them visible (full screen, a
      // player dialog): `anchor()` gives { parent, rect } (content.js). Followed four times a second.
      const place = () => {
        const { parent = document.fullscreenElement || document.body, rect } = this.anchor?.() || {};
        if (host.parentNode !== parent) parent.append(host);
        const visible = rect && rect.width > 100 && rect.height > 60;
        Object.assign(host.style, visible ? { left: `${rect.left + rect.width / 2}px`, top: `${rect.bottom - Math.max(24, rect.height * 0.12)}px` } : { left: '50%', top: 'calc(100% - 80px)' });
      };
      place(); const timer = setInterval(place, 250); this.button = host; this.unplace = () => clearInterval(timer);
      button.onclick = () => {
        button.disabled = true; button.textContent = 'Preparing translation…';
        const generation = this.generation, controller = new AbortController(); this.download = controller;
        // Call create inside the click handler: this is the browser's user-activation boundary.
        this.pending = createTranslator({ ...options, monitor: m => m.addEventListener('downloadprogress', e => { button.textContent = `Preparing translation… ${Math.round(e.loaded * 100)}%`; }) }, controller.signal, 300000);
        this.pending.then(instance => {
          if (generation !== this.generation) { instance.destroy(); return; }
          this.instance?.destroy(); this.instance = instance; host.remove(); this.button = null; this.unplace?.(); this.onDisk(this.target);
          scope.dispatchEvent(new Event('quill-subtitles-builtin-ready'));
        }, error => { if (generation === this.generation) { button.textContent = `Try again: ${ready}`; button.title = `The download did not finish (${error?.message || 'unknown error'}). Check the connection and free disk space, then click again.`; button.disabled = false; } }).finally(() => { if (generation === this.generation) { this.pending = null; this.download = null; } });
      };
    }
    close() { this.generation++; this.download?.abort(); this.download = null; this.pending = null; this.instance?.destroy(); this.instance = null; this.button?.remove(); this.button = null; this.unplace?.(); }
  }
  scope.SubtitleBuiltin = { BuiltinTranslator };
})(globalThis);
