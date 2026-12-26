// Translate the track in batches, from where the viewer is: the line on screen and on to the end,
// then what comes before it (a paid translator: the last 3 minutes). A seek moves the start with the viewer. A paid translator has up to
// `concurrency` batches out at once (Settings, default 4); Chrome's own translator one.
(function (scope) {
  // Pauses before trying a failed batch again, for failures the software can recover from (a
  // dropped connection, a timeout, a server error). After the last one it waits for Retry, so a
  // failing paid translator is never called without end.
  const RETRY_PAUSES = [3000, 15000, 60000];
  // A reply in the wrong shape (lines missing, extra or out of order) is answered at once with a
  // batch half the size, down to one line, which cannot come back in the wrong shape. Each
  // success doubles it again, up to 12 lines.
  const BATCH = 12, QUIET = ['cancelled', 'settings_changed'];
  // A rate limit or an overload is waited out (the provider's Retry-After, else 5 s) with fewer
  // requests at once (half, back up by one per success); not a failure until it lasts for 8 in a
  // row. A single line the model keeps answering in the wrong shape is left in English (twice),
  // so one line never stops the episode.
  const RATE_WAIT = 5000, RATE_TRIES = 8, LINE_TRIES = 2, SKIPS_IN_ROW = 3;
  // Context for each request: the 8 lines before (with their translations) and the 4 after. Paid
  // translators also stay at most 10 minutes ahead of the viewer, so an episode left after a few
  // minutes is not translated to the end; meanwhile they fill in the 3 minutes before the viewer.
  // Behind the viewer only the last 3 minutes are filled in (owner, 2026-12-12): a part jumped over is
  // not paid for; it is translated if the viewer goes back to it.
  const BEFORE = 8, AFTER = 4, AHEAD = 600, BACK = 180, FIRST = 4, CONCURRENCY = 4;
  // How soon the next line must come to count as waited on (seconds).
  const SOON = 5;
  // The next lines to translate: from the line on screen at `at` (title seconds; a line counts for
  // `linger` s after it ends, as the overlay keeps it up) on, else from the first untranslated line
  // before it. `until`: a first line starting later waits (a paid translator's limit); the batch
  // itself is never cut short by it. A batch is a run of consecutive untranslated lines (no
  // translated line inside, so its context is the real neighbours): at most `limit` (at least one),
  // starting within 30 seconds of the first. Each line shows exactly its own translation.
  // `lines`: what is translated or being translated (any object with has(id)).
  // `back`: how far before the viewer the gaps are filled in (a paid translator: BACK).
  function nextWindow(cues, lines, limit = BATCH, at = 0, until = Infinity, linger = 0, back = Infinity) {
    let here = cues.findIndex(c => c.start > at);
    if (here < 0) here = cues.length;
    if (here > 0 && cues[here - 1].end + linger > at) here--;
    const open = i => !lines.has(cues[i].id);
    let first = -1;
    for (let i = here; i < cues.length; i++) if (open(i)) { first = i; break; }
    let end = cues.length;
    if (first < 0 || cues[first].start > until) {
      first = -1; end = here;
      for (let i = 0; i < here; i++) if (open(i) && cues[i].end >= at - back) { first = i; break; }
    }
    if (first < 0) return [];
    const out = [], start = cues[first].start;
    for (let i = first; i < end && out.length < Math.max(1, limit) && open(i) && cues[i].start < start + 30; i++) out.push(cues[i]);
    return out;
  }
  class TranslationSession {
    constructor({ send, now = Date.now, id = () => crypto.randomUUID(), builtin } = {}) {
      Object.assign(this, { send, now, id });
      this.builtin = builtin || (scope.SubtitleBuiltin ? new scope.SubtitleBuiltin.BuiltinTranslator() : null);
      this.cues = []; this.lines = new Map(); this.epoch = id(); this.selection = { provider: 'builtin', target: 'zh-CN', concurrency: CONCURRENCY }; this.clear();
    }
    clear() { this.quick = new Map(); this.ahead = false; this.opening = false; this.cap = Infinity; this.throttled = 0; this.skipsInRow = 0; this.skipped = new Set(); this.badLines = new Map(); this.limit = BATCH; this.lines.clear(); this.reserved = new Set(); this.controllers = new Set(); this.running = 0; this.sourceHash = ''; this.cacheInfo = null; this.lastFailure = null; this.restoring = false; this.episode = null; this.spent = null; this.busy = false; this.complete = false; this.retryAt = 0; this.forgetFailure(); }
    // Working: a request out, or the saved track being restored (content.js sets busy for that).
    get busy() { return this.running > 0 || this.held; }
    set busy(value) { this.held = !!value; }
    // What a failure left behind: gone after a success, or when the viewer asks to retry.
    forgetFailure() { this.error = ''; this.errorCode = ''; this.needsUser = false; this.awaiting = ''; this.interrupted = ''; this.attempts = 0; this.failedAt = 0; }
    configure(settings) {
      const changed = settings.provider !== this.selection.provider || settings.target !== this.selection.target;
      if (changed || !settings.enabled) this.reset();
      this.selection = { provider: settings.provider, target: settings.target, concurrency: Math.max(1, Math.min(8, Math.round(Number(settings.concurrency) || CONCURRENCY))) };
    }
    // The background is told only when a request is out (a message wakes its service worker).
    cancel() {
      const old = this.epoch, busy = this.busy; this.epoch = this.id(); this.busy = false; this.running = 0; this.reserved = new Set();
      for (const controller of this.controllers || []) controller.abort(); this.controllers = new Set();
      if (busy) Promise.resolve(this.send({ type: 'cancel', epoch: old })).catch(() => {});
    }
    // The browser's translator (and a language pack it is downloading) outlives a reset: it closes
    // itself when the language changes.
    reset() { this.cancel(); this.clear(); }
    // A line without text cannot be translated, and the background refuses a batch holding one.
    // source: the subtitles' language ('en', or 'zh' on Bilibili), sent with each request.
    use(cues, source = 'en') { this.reset(); this.source = source; this.cues = cues.filter(cue => cue.text?.trim()); }
    retry() { this.forgetFailure(); this.retryAt = 0; }
    get translated() { return this.lines.size; }
    apply(segments) { for (const segment of segments || []) for (const id of segment.sourceIds) this.lines.set(id, segment); this.settle(); }
    // Complete: every line translated or left in English (skipped).
    settle() { this.complete = this.cues.every(c => this.lines.has(c.id) || this.skipped.has(c.id)); }
    // at: the viewer's place now (NaN: not known yet); position: where the paid limit counts from
    // (the page passes the viewer's place); linger: how long a line stays on screen after it ends. Sends as
    // many batches as there are free slots; resolves when those are done.
    async run({ session, title, position = 0, at = position, linger = 0 }) {
      if (!this.cues.length || this.complete || this.held || this.error || this.now() < this.retryAt) return;
      const paid = this.selection.provider !== 'builtin', slots = paid ? Math.min(this.selection.concurrency || CONCURRENCY, this.cap) : 1;
      // A paid translator waits until it knows where the viewer is, so it does not pay for the
      // wrong part (a pre-roll ad before a resumed episode); Chrome's starts at the beginning.
      // While it waits (an ad before the title) it sends the title's first few lines once: a new
      // episode starts there, so its first line is ready; a resumed one wastes one short batch.
      if (!Number.isFinite(at)) {
        if (!paid) at = 0;
        else {
          if (this.opening || this.lines.size || this.running) return;
          this.opening = true;
          const window = nextWindow(this.cues, { has: id => this.lines.has(id) || this.skipped.has(id) }, FIRST, 0, AHEAD);
          if (window.length) await this.#send(window, { session, title }, true);
          return;
        }
      }
      if (!Number.isFinite(position)) position = at;
      const until = paid ? Math.max(position, at) + AHEAD : Infinity;
      const taken = { has: id => this.lines.has(id) || this.reserved.has(id) || this.skipped.has(id) }, launched = [];
      // After a seek every slot may be out for the old place: the line on screen then goes at once,
      // as one request more (not while a rate limit holds the requests down).
      let extra = paid && this.cap >= (this.selection.concurrency || CONCURRENCY) ? 1 : 0;
      while (!this.error && this.now() >= this.retryAt) {
        if (this.running >= slots && !extra) break;
        let window = nextWindow(this.cues, taken, this.limit, at, until, linger, paid ? BACK : Infinity);
        // The batch starts with the line on screen, or the next one within a few seconds (just opened, or after a
        // seek, maybe in a pause between lines): the viewer is waiting for it, so a short batch answers sooner;
        // the batches after it are full. (Live 2026-12-13: Netflix resumed in a gap, and its first batch went full.)
        const waited = paid && window[0] && window[0].start <= at + SOON && window[0].end + linger > at;
        // Only the line on screen itself may go beyond the requests at once (a translator that is behind
        // must not send more requests than the setting allows).
        const onScreen = waited && window[0].start <= at + 1;
        if (waited) window = window.slice(0, FIRST);
        if (!window.length) break;
        // One more at most in all: seeks in a row do not pile up requests.
        if (this.running >= slots) { if (!onScreen || this.running > slots) break; extra = 0; }
        launched.push(this.#send(window, { session, title }, waited));
      }
      // Ahead: nothing to send and nothing out, while lines are left (past the paid limit).
      this.ahead = !this.running && !launched.length && this.cues.some(c => !this.lines.has(c.id) && !this.skipped.has(c.id));
      await Promise.all(launched);
    }
    // waited: the viewer is waiting on these lines (just opened, a swipe, a seek).
    async #send(window, { session, title }, waited = false) {
      const first = this.cues.indexOf(window[0]), last = this.cues.indexOf(window.at(-1));
      const context = [...this.cues.slice(Math.max(0, first - BEFORE), first), ...this.cues.slice(last + 1, last + 1 + AFTER)].map(c => ({ ...c, ...(this.lines.has(c.id) ? { translation: this.lines.get(c.id).text } : {}) }));
      const epoch = this.epoch, selection = { provider: this.selection.provider, target: this.selection.target }, stale = () => epoch !== this.epoch;
      const request = { session, title, epoch, cues: window, context, ...(this.sourceHash ? { sourceHash: this.sourceHash } : {}), ...(this.source && this.source !== 'en' ? { source: this.source } : {}) };
      const controller = new AbortController(), started = this.now();
      this.controller = controller; this.controllers.add(controller); this.running++; this.episode = { status: 'running' };
      for (const cue of window) this.reserved.add(cue.id);
      // A paid translator takes seconds: until it answers, the lines waited on show Chrome's own translation
      // when Chrome already has the language (never saved, never counted as translated).
      if (waited && selection.provider !== 'builtin' && this.builtin?.quick) void this.builtin.quick(window, selection.target, controller.signal,
        segment => { if (!stale() && !this.lines.has(segment.sourceIds[0])) this.quick.set(segment.sourceIds[0], segment); }, this.source);
      // Bounded to this active request, never a permanent background keep-alive.
      const heartbeat = setInterval(() => { this.send({ type: 'ping' }).catch(() => {}); }, 10000);
      try {
        const result = await this.send({ type: 'translateWindow', request, ...selection });
        if (stale()) return;
        this.apply(result.segments);
        if (selection.provider === 'builtin' && result.missing?.length) {
          const segments = await this.builtin.translate(result.missing, selection.target, controller.signal, this.source);
          if (stale()) return;
          await this.send({ type: 'saveBuiltin', request: { ...request, cues: result.missing }, segments, ...selection });
          if (stale()) return; this.apply(segments);
        }
        // A success clears only a failure from before this batch went out (one of the batches out
        // with it may have failed since).
        if (!this.failedAt || this.failedAt < started) this.forgetFailure();
        this.limit = Math.min(BATCH, this.limit * 2); this.cap = this.cap + 1; this.throttled = 0; this.skipsInRow = 0;
        this.episode = { status: this.complete ? 'done' : 'ready', cached: result.cached, usage: result.usage };
        // What this video's translations cost so far with an API translator (background.js recordSpend).
        if (result.spent) this.spent = result.spent;
      } catch (e) {
        if (stale() || controller.signal.aborted) return;
        // Cancelled by a reset or a newer request, or the settings changed meanwhile: not a failure.
        if (QUIET.includes(e.code)) { this.retryAt = this.now() + 1000; return; }
        this.errorCode = e.code || ''; this.failedAt = this.now();
        if (e.diagnostic) this.lastFailure = { ...e.diagnostic, at: new Date(this.now()).toISOString(), attempt: this.attempts + 1 };
        this.awaiting = e.awaiting || ''; this.episode = { status: 'error' };
        // A rate limit or an overload: wait as asked, with fewer requests at once.
        if (e.code === 'rate_limited' && ++this.throttled <= RATE_TRIES) {
          this.cap = Math.max(1, Math.floor(Math.min(this.cap, this.running) / 2));
          this.interrupted = 'The translator is busy; going on in a moment…';
          this.retryAt = Math.max(this.retryAt, this.now() + (e.diagnostic?.retryAfter * 1000 || RATE_WAIT)); return;
        }
        // One line alone in the wrong shape twice: it stays in English, the rest goes on.
        // Only while the translator works otherwise: 3 lines in a row without a success between
        // them is a broken translator, which goes the bounded way below.
        if (e.code === 'subtitle_response_invalid' && window.length === 1 && this.skipsInRow < SKIPS_IN_ROW) {
          const id = window[0].id, tries = (this.badLines.get(id) || 0) + 1; this.badLines.set(id, tries);
          if (tries >= LINE_TRIES) { this.skipped.add(id); this.skipsInRow++; this.settle(); }
          this.retryAt = Math.max(this.retryAt, this.now() + 250); return;
        }
        // Wrong shape: a smaller batch (the same lines unless the viewer moved), without waiting or counting a failure.
        if (e.code === 'subtitle_response_invalid' && window.length > 1 && this.limit > 1) {
          this.limit = Math.max(1, Math.min(this.limit, window.length) >> 1); this.interrupted = 'Retrying translation in smaller parts…'; this.retryAt = this.now() + 250; return;
        }
        // Chrome's translator silent for 30 s on the same line twice, each time on a new translator: that line
        // stays in English and the rest goes on (a line that hangs it was otherwise retried every minute for good).
        if (e.code === 'builtin_timeout' && e.cueId && this.skipsInRow < SKIPS_IN_ROW) {
          const tries = (this.badLines.get(e.cueId) || 0) + 1; this.badLines.set(e.cueId, tries);
          if (tries >= LINE_TRIES) { this.skipped.add(e.cueId); this.skipsInRow++; this.settle(); this.interrupted = ''; this.retryAt = this.now() + 250; return; }
        }
        // Several batches out fail together (the connection dropped): counted once.
        // (Counted always when none is counted yet: after a rate limit or a smaller batch, `interrupted` is set
        // with no attempt, and RETRY_PAUSES[-1] made the wait NaN, which stopped translation for good.)
        if (!this.attempts || !this.interrupted || this.now() >= this.retryAt) this.attempts++;
        // What only the viewer can fix (a key, a sign-in, a quota, a language pack) waits for them.
        // Chrome's own translator costs nothing and runs on this computer: it is tried again every minute for as
        // long as it fails (a paid translator stops after the bounded retries).
        const free = selection.provider === 'builtin';
        if (!e.needsUser && (free || this.attempts <= RETRY_PAUSES.length)) { this.interrupted = e.message; this.retryAt = Math.max(this.retryAt, this.now() + RETRY_PAUSES[Math.min(this.attempts, RETRY_PAUSES.length) - 1]); }
        else { this.interrupted = ''; this.error = e.message; this.needsUser = !!e.needsUser; }
      } finally {
        clearInterval(heartbeat);
        if (!stale()) { this.running--; this.controllers.delete(controller); for (const cue of window) this.reserved.delete(cue.id); }
      }
    }
  }
  scope.SubtitleSession = { TranslationSession, nextWindow, QUIET };
})(globalThis);
