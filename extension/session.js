// Translate the track in order, one batch at a time. Playback never changes the queue.
(function (scope) {
  // Pauses before trying a failed batch again, for failures the software can recover from (a
  // dropped connection, a timeout, a server error). After the last one it waits for Retry, so a
  // failing paid translator is never called without end.
  const RETRY_PAUSES = [3000, 15000, 60000];
  // A reply in the wrong shape (lines missing, extra or out of order) is answered at once with a
  // batch half the size, down to one sentence, which cannot come back in the wrong shape. Each
  // success doubles it again, up to 12 lines.
  const BATCH = 12;
  // The next lines to translate, in order: whole sentences only (units.js), at most `limit` lines
  // (but always one sentence) starting within 30 seconds of the first.
  function nextWindow(cues, lines, limit = BATCH) {
    const index = new Map(cues.map((c, i) => [c, i]));
    const candidates = cues.filter(c => !lines.has(c.id));
    if (!candidates.length) return [];
    const start = candidates[0].start, window = [];
    const near = candidates.filter(c => c.start < start + 30).slice(0, limit + scope.SubtitleUnits.MAX_LINES);
    for (const unit of scope.SubtitleUnits.units(near, (a, b) => index.get(b) === index.get(a) + 1)) {
      if (window.length && window.length + unit.length > limit) break;
      // A sentence that goes on past the lines considered here waits for the next batch.
      const last = unit.at(-1), after = cues[index.get(last) + 1];
      if (window.length && unit.length < scope.SubtitleUnits.MAX_LINES && after && !lines.has(after.id) && !near.includes(after) && scope.SubtitleUnits.continues(last, after)) break;
      window.push(...unit);
    }
    return window;
  }
  class TranslationSession {
    constructor({ send, now = Date.now, id = () => crypto.randomUUID(), builtin } = {}) {
      Object.assign(this, { send, now, id });
      this.builtin = builtin || (scope.SubtitleBuiltin ? new scope.SubtitleBuiltin.BuiltinTranslator() : null);
      this.cues = []; this.lines = new Map(); this.epoch = id(); this.selection = { provider: 'builtin', target: 'zh-CN' }; this.clear();
    }
    clear() { this.limit = BATCH; this.lines.clear(); this.sourceHash = ''; this.cacheInfo = null; this.lastFailure = null; this.restoring = false; this.episode = null; this.busy = false; this.complete = false; this.retryAt = 0; this.forgetFailure(); }
    // What a failure left behind: gone after a success, or when the viewer asks to retry.
    forgetFailure() { this.error = ''; this.errorCode = ''; this.needsUser = false; this.awaiting = ''; this.interrupted = ''; this.attempts = 0; }
    configure(settings) {
      const changed = settings.provider !== this.selection.provider || settings.target !== this.selection.target;
      if (changed || !settings.enabled) this.reset();
      this.selection = { provider: settings.provider, target: settings.target };
    }
    cancel() { const old = this.epoch; this.epoch = this.id(); this.busy = false; this.controller?.abort(); Promise.resolve(this.send({ type: 'cancel', epoch: old })).catch(() => {}); }
    reset() { this.cancel(); this.clear(); this.builtin?.close(); }
    use(cues) { this.reset(); this.cues = cues; }
    retry() { this.forgetFailure(); this.retryAt = 0; }
    get translated() { return this.lines.size; }
    apply(segments) { for (const segment of segments || []) for (const id of segment.sourceIds) this.lines.set(id, segment); this.complete = this.lines.size === this.cues.length; }
    async run({ session, title }) {
      if (!this.cues.length || this.busy || this.error || this.now() < this.retryAt) return;
      const window = nextWindow(this.cues, this.lines, this.limit);
      if (!window.length) { this.episode = { ...this.episode, status: 'ready' }; return; }
      const first = this.cues.indexOf(window[0]), last = this.cues.indexOf(window.at(-1));
      const context = this.cues.slice(Math.max(0, first - 12), Math.min(this.cues.length, last + 13)).filter(c => !window.includes(c)).slice(0, 24).map(c => ({ ...c, ...(this.lines.has(c.id) ? { translation: this.lines.get(c.id).text } : {}) }));
      const epoch = this.epoch, selection = { ...this.selection }, stale = () => epoch !== this.epoch;
      const request = { session, title, epoch, cues: window, context, ...(this.sourceHash ? { sourceHash: this.sourceHash } : {}) };
      const controller = new AbortController(); this.controller = controller; this.busy = true; this.episode = { status: 'running' };
      // Bounded to this active request, never a permanent background keep-alive.
      const heartbeat = setInterval(() => { this.send({ type: 'ping' }).catch(() => {}); }, 10000);
      try {
        const result = await this.send({ type: 'translateWindow', request, ...selection });
        if (stale()) return;
        this.apply(result.segments);
        if (selection.provider === 'builtin' && result.missing?.length) {
          const units = scope.SubtitleUnits.toUnits(result.missing);
          const segments = units.expand(await this.builtin.translate(units.cues, selection.target, controller.signal));
          if (stale()) return;
          await this.send({ type: 'saveBuiltin', request: { ...request, cues: result.missing }, segments, ...selection });
          if (stale()) return; this.apply(segments);
        }
        this.forgetFailure(); this.limit = Math.min(BATCH, this.limit * 2);
        this.episode = { status: this.complete ? 'done' : 'ready', cached: result.cached, usage: result.usage };
        this.retryAt = this.now() + 250;
      } catch (e) {
        if (stale() || controller.signal.aborted) return;
        this.errorCode = e.code || '';
        if (e.diagnostic) this.lastFailure = { ...e.diagnostic, at: new Date(this.now()).toISOString(), attempt: this.attempts + 1 };
        this.awaiting = e.awaiting || ''; this.episode = { status: 'error' };
        // Wrong shape: the same lines again in a smaller batch, without waiting or counting a failure.
        if (e.code === 'subtitle_response_invalid' && window.length > 1 && this.limit > 1) {
          const sentences = scope.SubtitleUnits.units(window).length;
          if (sentences > 1) { this.limit = Math.max(1, Math.min(this.limit, window.length) >> 1); this.interrupted = 'Retrying translation in smaller parts…'; this.retryAt = this.now() + 250; return; }
        }
        this.attempts++;
        // What only the viewer can fix (a key, a sign-in, a quota, a language pack) waits for them.
        if (!e.needsUser && this.attempts <= RETRY_PAUSES.length) { this.interrupted = e.message; this.retryAt = this.now() + RETRY_PAUSES[this.attempts - 1]; }
        else { this.interrupted = ''; this.error = e.message; this.needsUser = !!e.needsUser; }
      } finally { clearInterval(heartbeat); if (!stale()) this.busy = false; }
    }
  }
  scope.SubtitleSession = { TranslationSession, nextWindow };
})(globalThis);
