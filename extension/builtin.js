// The Translator API is a document API, so it runs beside the player, never in a worker.
// A real button supplies user activation if Chrome needs to download a language pack.
(function (scope) {
  const targetCode = code => ({ 'zh-CN': 'zh', 'zh-TW': 'zh-Hant' }[code] || code);
  class BuiltinTranslator {
    constructor() { this.target = ''; this.instance = null; this.button = null; this.pending = null; this.generation = 0; }
    async translate(cues, target, signal) {
      if (typeof scope.Translator === 'undefined') throw Object.assign(new Error('Chrome’s translator is not available here. Update Chrome on a computer, or choose another translator in Settings.'), { needsUser: true });
      if (this.target !== target) { this.close(); this.target = target; }
      const generation = this.generation;
      const check = () => { signal?.throwIfAborted(); if (generation !== this.generation) throw new DOMException('Translation changed', 'AbortError'); };
      const options = { sourceLanguage: 'en', targetLanguage: targetCode(target) };
      if (!this.instance) {
        const availability = await scope.Translator.availability(options);
        check();
        if (availability === 'unavailable') throw Object.assign(new Error('Chrome cannot translate into this language. Choose another translator in Settings.'), { needsUser: true });
        if (this.pending || (availability !== 'available' && !navigator.userActivation?.isActive)) {
          this.offer(options);
          throw Object.assign(new Error('Click the green button on the video: Chrome downloads this language once.'), { needsUser: true, awaiting: 'download' });
        }
        const instance = await scope.Translator.create({ ...options, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120000)]) : AbortSignal.timeout(120000) });
        try { check(); } catch (e) { instance.destroy(); throw e; }
        this.instance = instance;
      }
      const segments = [];
      for (const cue of cues) {
        check();
        const text = await this.instance.translate(cue.text.replace(/\s*\n\s*/g, ' '), { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000) });
        check();
        if (!text?.trim()) throw new Error('Browser returned an empty translation. Retry or choose another translator.');
        segments.push({ sourceIds: [cue.id], text, start: cue.start, end: cue.end });
      }
      return segments;
    }
    offer(options) {
      if (this.button || this.pending) return;
      const host = document.createElement('div'); host.style.cssText = 'position:fixed;z-index:2147483647;transform:translate(-50%,-100%);';
      const shadow = host.attachShadow({ mode: 'closed' }), button = document.createElement('button');
      // Say what the click does: Chrome needs a click of the viewer's to download a language.
      const language = scope.SubtitleLanguages?.match?.(this.target)?.name || 'your language';
      const ready = `Start ${language} subtitles`;
      button.textContent = ready; button.title = 'Chrome downloads this language once (it needs a click from you), then subtitles start.';
      button.style.cssText = 'font:600 15px system-ui;padding:12px 20px;border:0;border-radius:8px;background:#0b7a4a;color:white;cursor:pointer;box-shadow:0 2px 12px #0008'; shadow.append(button);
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
        this.pending = scope.Translator.create({ ...options, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(300000)]), monitor: m => m.addEventListener('downloadprogress', e => { button.textContent = `Preparing translation… ${Math.round(e.loaded * 100)}%`; }) });
        this.pending.then(instance => {
          if (generation !== this.generation) { instance.destroy(); return; }
          this.instance?.destroy(); this.instance = instance; host.remove(); this.button = null; this.unplace?.();
          scope.dispatchEvent(new Event('smart-subtitles-builtin-ready'));
        }, error => { if (generation === this.generation) { button.textContent = `Try again: ${ready}`; button.title = `The download did not finish (${error?.message || 'unknown error'}). Check the connection and free disk space, then click again.`; button.disabled = false; } }).finally(() => { if (generation === this.generation) { this.pending = null; this.download = null; } });
      };
    }
    close() { this.generation++; this.download?.abort(); this.download = null; this.pending = null; this.instance?.destroy(); this.instance = null; this.button?.remove(); this.button = null; this.unplace?.(); }
  }
  scope.SubtitleBuiltin = { BuiltinTranslator };
})(globalThis);
