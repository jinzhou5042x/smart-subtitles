// YouTube's own captions, not a scraping service or a second player client.
// Measured 2026-10-27: watch uses ?v= identity, video.html5-main-video has no TextTracks,
// initial player data declares English ASR at /api/timedtext, and its bare signed URL can
// return an empty body while native captions work. Capture the player's actual response too;
// never generate tokens, switch accounts, or change the player's requests. If necessary,
// briefly load its caption module and restore the viewer's caption preference afterwards.
(function (scope) {
  const stamp = seconds => {
    const ms = Math.max(0, Math.round(seconds * 1000)), pad = (n, width = 2) => String(n).padStart(width, '0');
    return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(ms % 1000, 3)}`;
  };
  const escape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  // Automatic captions break lines anywhere ("…marking the / biggest US bank collapse in nearly 2 /
  // years."). A translator given fragments moves words between lines or merges them, so the words are
  // joined into sentences, each shown from its first word until the next sentence, or at most
  // LAST_WORD s after its last word starts: the words carry only their start, and YouTube keeps a
  // caption up until the next speech, so a line taken to its caption's end stayed through a whole
  // silence (measured 2026-12-13: 219 of 220 lines ran into the next). A new speaker (>>), a long
  // silence or a very long sentence also ends one.
  const SENTENCE_END = /[.?!…]["'”’)\]]*$/, ABBREVIATION = /^(?:mr|mrs|ms|dr|st|jr|sr|vs|etc|e\.g|i\.e)\.$|^(?:[a-z]\.){2,}$/i;
  const MAX_WORDS = 32, SILENCE = 2.5, LAST_WORD = 1;
  function wordsOf(cue) {
    const words = (cue.words || []).filter(w => Number.isFinite(w.t));
    // One time for the whole line (manual-style or XML captions): spread its words over the line.
    if (new Set(words.map(w => w.t)).size > 1) return words.map(w => ({ ...w, t: Math.min(Math.max(w.t, cue.start), cue.end), end: cue.end }));
    const tokens = cue.text.split(/\s+/).filter(Boolean), total = tokens.reduce((n, w) => n + w.length + 1, 0);
    let done = 0;
    return tokens.map(text => { const t = cue.start + (cue.end - cue.start) * done / total; done += text.length + 1; return { t, text, end: cue.end }; });
  }
  function sentences(cues) {
    const groups = []; let group = [];
    const flush = () => { if (group.length) groups.push(group); group = []; };
    for (const word of cues.flatMap(wordsOf)) {
      const last = group.at(-1);
      if (last && (word.text.startsWith('>>') || word.t - last.t > SILENCE)) flush();
      group.push(word);
      if (SENTENCE_END.test(word.text) && !ABBREVIATION.test(word.text)) flush();
      else if (group.length >= MAX_WORDS) {
        // Too long to read at once: cut after its last comma, or here.
        const comma = group.findLastIndex((w, i) => i >= 8 && /[,;:]$/.test(w.text));
        const rest = comma >= 0 ? group.splice(comma + 1) : [];
        flush(); group = rest;
      }
    }
    flush();
    return groups.map((words, i) => {
      const start = words[0].t, last = words.at(-1), next = groups[i + 1]?.[0].t ?? Infinity;
      const end = Math.min(next, Math.max(last.t + 0.3, Math.min(last.end, last.t + LAST_WORD)));
      return { start, end: Math.max(end, Math.min(next, start + 0.3)), text: words.map(w => w.text).join(' ') };
    }).filter(cue => cue.end > cue.start);
  }
  function parseCaptions(text, automatic = false, parseXml = value => new DOMParser().parseFromString(value, 'application/xml')) {
    if (!text.trim() || text.length > 5_000_000) throw new Error('Empty or oversized captions');
    let cues = [];
    if (/^\s*\{/.test(text)) {
      const data = JSON.parse(text);
      if (!Array.isArray(data.events) || data.events.length > 50000) throw new Error('Invalid JSON3 captions');
      for (const event of data.events) {
        if (!Array.isArray(event.segs)) continue;
        const value = event.segs.map(seg => typeof seg.utf8 === 'string' ? seg.utf8 : '').join('');
        if (!value.trim()) continue;
        const start = Number(event.tStartMs) / 1000, end = start + Number(event.dDurationMs) / 1000;
        // Automatic captions time every word (tOffsetMs); kept to cut sentences at the right moment.
        const words = event.segs.flatMap(seg => typeof seg.utf8 === 'string' ? seg.utf8.split(/\s+/).filter(Boolean).map(text => ({ t: start + (Number(seg.tOffsetMs) || 0) / 1000, text })) : []);
        const previous = cues.at(-1);
        if (event.aAppend && previous && previous.window === event.wWinId && start <= previous.end && end - previous.start <= 12) {
          previous.text += value; previous.end = Math.max(previous.end, end); previous.words.push(...words);
        } else cues.push({ start, end, text: value, window: event.wWinId, words });
      }
    } else if (/^\s*</.test(text)) {
      const xml = parseXml(text);
      if (!xml || xml.querySelector('parsererror')) throw new Error('Invalid caption XML');
      const legacy = xml.documentElement.localName === 'transcript';
      if (!legacy && xml.documentElement.localName !== 'timedtext') throw new Error('Not YouTube captions');
      const content = node => node.nodeType === 3 ? node.nodeValue : node.localName === 'br' ? '\n' : [...node.childNodes].map(content).join('');
      cues = [...xml.getElementsByTagName(legacy ? 'text' : 'p')].map(node => {
        const scale = legacy ? 1 : 1000, start = Number(node.getAttribute(legacy ? 'start' : 't')) / scale;
        return { start, end: start + Number(node.getAttribute(legacy ? 'dur' : 'd')) / scale, text: content(node) };
      });
    } else if (/^\s*WEBVTT/.test(text)) return text;
    else throw new Error('Unsupported captions');
    cues = cues.filter(cue => Number.isFinite(cue.start) && Number.isFinite(cue.end) && cue.start >= 0 && cue.end > cue.start && cue.end - cue.start <= 120 && cue.text.trim()).sort((a, b) => a.start - b.start);
    const result = [];
    for (const cue of cues) {
      cue.text = cue.text.replace(/\r/g, '').trim();
      const previous = result.at(-1);
      if (automatic && previous && cue.start < previous.end) {
        if (cue.text === previous.text) { previous.end = Math.max(previous.end, cue.end); continue; }
        previous.end = Math.min(previous.end, cue.start);
      }
      result.push(cue);
    }
    const usable = automatic ? sentences(result.filter(cue => cue.end > cue.start)) : result.filter(cue => cue.end > cue.start);
    if (!usable.length || usable.length > 20000) throw new Error('No usable captions');
    return 'WEBVTT\n\n' + usable.map(cue => `${stamp(cue.start)} --> ${stamp(cue.end)}\n${escape(cue.text.replace(/\n\s*\n/g, '\n'))}`).join('\n\n') + '\n';
  }
  scope.SubtitleYoutubeCaptions = { parse: parseCaptions };
  if (typeof location === 'undefined' || !scope.SubtitleSites || scope.SubtitleSites.identify(location.href) !== 'youtube') return;
  let current = { page: '' }, api;
  const blocked = new Set();
  // The player only gets the token that makes YouTube return captions (pot) a few seconds after
  // the page loads; a load started earlier comes back empty. Try again, a bounded number of times.
  const NATIVE_RETRY_MS = [3000, 6000, 12000], NATIVE_ATTEMPTS = NATIVE_RETRY_MS.length + 1;
  // As a page loads, the CC button can read on for a moment before the viewer's preference applies.
  // Read it only once it has held still, so restoring it afterwards puts back what the viewer chose.
  const CC_SETTLED_MS = 1500;
  // Shorts share one player and its CC state from video to video, so an "off" there is the viewer's off
  // at once (owner, 2026-12-13: "不需要等待稳定"; this wait was 1.5 of the ~2 s after a swipe).
  // A button reading "on" may still be the page settling, so that case keeps the wait.
  const ccSettledAt = s => (s.ccSince ?? 0) + (s.nativeCC === false && location.pathname.startsWith('/shorts/') ? 0 : CC_SETTLED_MS);
  // Choosing a track makes YouTube remember captions as on (and their language) for later videos;
  // unloading them does not undo that. Put the viewer's saved choice back exactly as it was.
  const PREFERENCE_KEYS = ['yt-player-caption-persistence', 'yt-player-caption-sticky-language'];
  function savePreferences() {
    try { const storage = scope.localStorage; return storage ? PREFERENCE_KEYS.map(key => [key, storage.getItem(key)]) : []; } catch { return []; }
  }
  function restorePreferences(saved) {
    for (const [key, value] of saved) {
      try { if (value === null) scope.localStorage.removeItem(key); else scope.localStorage.setItem(key, value); } catch { /* storage may be unavailable */ }
    }
  }
  // The player's CC button; on Shorts it sits beside the player (ytm-closed-captioning-button), not in it.
  const ccSelector = '.ytp-subtitles-button, ytm-closed-captioning-button button';
  function ccState(player) {
    const button = player?.querySelector?.('.ytp-subtitles-button') ||
      player?.closest?.('#short-video-container, ytd-reel-video-renderer')?.querySelector?.('ytm-closed-captioning-button button');
    const cc = button?.getAttribute?.('aria-pressed');
    return cc === 'true' ? true : cc === 'false' ? false : null;
  }
  function state() {
    const page = api.here();
    if (current.page !== page) {
      // A wait for the last video (its CC settling, a 3 s retry) must not hold back this one's checks
      // (found 2026-12-13: a swipe then stayed "Loading YouTube captions…" until the old timer fired).
      clearTimeout(wakeTimer); wakeTimer = 0;
      current.bootstrap?.finish(); current = { page, started: Date.now(), received: false, duration: 0, metadata: '', observed: new Set(), reason: '', bytes: 0, nativeAttempts: 0, nativeAfter: 0, nativeStopped: false }; blocked.clear(); }
    return current;
  }
  function captionURL(value, page = api.here()) {
    try {
      const url = new URL(value, location.href);
      return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
        (url.hostname === 'youtube.com' || url.hostname.endsWith('.youtube.com')) && url.pathname === '/api/timedtext' &&
        url.searchParams.get('v') === page && /^en(?:[-_]|$)/i.test(url.searchParams.get('lang') || '') &&
        !url.searchParams.has('tlang') && !url.searchParams.has('start') && !url.searchParams.has('end') ? url : null;
    } catch { return null; }
  }
  function status(value, detail) {
    const s = state(); s.status = value; s.detail = detail;
    emitStatus(s);
  }
  // Whether the player can still be asked to load English captions for this video.
  // Not while capture is off (a site turned off, another copy of the extension showing subtitles): no attempt is made then.
  const nativePending = s => api?.active?.() !== false && !s.received && !s.live && !!s.english && !s.nativeStopped && s.nativeCC !== null && s.nativeApi === true &&
    (!!s.bootstrap || s.nativeAttempts < NATIVE_ATTEMPTS);
  function emitStatus(s) {
    if (s.status) api.status(s.status, { ...s.detail, nativeCC: s.nativeCC ?? null, selectedLanguage: s.language || '',
      nativeLoad: { attempted: s.nativeAttempts > 0, attempts: s.nativeAttempts, originalCC: s.bootstrapCC ?? null, active: !!s.bootstrap, last: s.nativeLast || '',
        // Before the first look at this video's player, or while Shorts' CC button is not drawn yet, the empty first file is not a failure yet.
        // At most 30 s of "Loading" per video (the attempts and their waits can add up to ~53 s): then the Retry
        // state, while any attempts left go on.
        pending: s.status === 'unavailable' && Date.now() - (s.started ?? 0) < 30000 && (nativePending(s) || (!s.received && !s.live && !!s.english && !s.nativeStopped &&
          (s.nativeApi === undefined || (s.nativeCC === null && s.nativeApi !== false && buttonAwaited(s))))) } });
  }
  // Live 2026-12-13: right after a swipe Shorts' CC button can be missing for a moment; without it the player is not
  // asked, and the next 2 s scan came ~1 s later. On a fresh /shorts load it took ~4.9 s ("Could not read" showed
  // after 3 s). Look again every 100 ms for the first 8 s of a Short, 3 s elsewhere (an embed may have no CC button).
  const buttonAwaited = s => Date.now() - (s.started ?? 0) < (location.pathname.startsWith('/shorts/') ? 8000 : 3000);
  function metadata(data, page, context) {
    api = context;
    if (page !== api.here()) return true;
    const response = data?.playerResponse || data?.response?.playerResponse || data;
    if (response?.videoDetails?.videoId !== page) return true;
    const s = state();
    if (response.videoDetails.isLive === true || response.microformat?.playerMicroformatRenderer?.liveBroadcastDetails?.isLiveNow === true) {
      s.live = true; status('live'); return true;
    }
    s.live = false;
    const tracks = response.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    const signature = JSON.stringify([response.videoDetails.lengthSeconds, tracks]);
    if (s.metadata === signature) return true;
    s.metadata = signature; s.duration = Number(response.videoDetails.lengthSeconds) || 0;
    const english = tracks.filter(track => /^en(?:[-_]|$)/i.test(track.languageCode || '') && captionURL(track.baseUrl, page))
      .sort((a, b) => Number(a.kind === 'asr') - Number(b.kind === 'asr'));
    s.english = null;
    if (!english.length) { if (!s.received) status('noEnglish'); return true; }
    s.english = english[0];
    if (!s.received) status('waiting');
    // One preferred English track. Native requests may additionally provide a valid ASR track.
    void api.fetchSubtitle(english[0].baseUrl, page, english[0].languageCode, true, true);
    return true;
  }
  function loadNative(player, s) {
    if (!api.active?.() || s.bootstrap || s.nativeStopped || s.nativeAttempts >= NATIVE_ATTEMPTS || Date.now() < s.nativeAfter ||
      Date.now() < ccSettledAt(s) ||
      s.received || s.live || !s.english || !s.reason ||
      typeof player?.setOption !== 'function' || typeof player?.getOption !== 'function' ||
      typeof player?.unloadModule !== 'function' || s.nativeCC === null ||
      player.classList?.contains('ad-showing') || player.classList?.contains('ad-interrupting')) return;
    // Right after a swipe the shared Shorts player can still be on the previous video: asked then, it spends an
    // attempt on the old video's track (8 s with no request, then a 3/6/12 s wait). Within the first seconds of
    // the video (buttonAwaited) look again in 100 ms instead.
    let shown; try { shown = player.getVideoData?.()?.video_id; } catch {}
    if (shown && shown !== s.page && buttonAwaited(s)) { s.nativeLast = 'player on another video'; s.nativeAfter = Date.now() + 100; wake(s); return; }
    const wasOn = s.nativeCC, page = s.page;
    if (!s.nativeAttempts) s.bootstrapCC = wasOn;
    // Whatever happens, the next attempt waits; the last one leaves the video alone.
    s.nativeAfter = Date.now() + (NATIVE_RETRY_MS[s.nativeAttempts++] ?? Infinity);
    let original, list;
    const undoRead = () => { if (!wasOn) { try { player.unloadModule('captions'); } catch {} } };
    // Without includeAsr the list leaves out automatic captions, the only English on most videos.
    try { original = player.getOption('captions', 'track'); list = player.getOption('captions', 'tracklist', { includeAsr: true }); }
    catch { s.nativeLast = 'unreadable'; undoRead(); return; }
    // An empty list in the first seconds is the player not ready yet, not a failed attempt.
    if (Array.isArray(list) && !list.length && buttonAwaited(s)) { s.nativeAttempts--; s.nativeAfter = Date.now() + 250; s.nativeLast = 'no tracks yet'; undoRead(); wake(s); return; }
    const english = Array.isArray(list) ? list.find(t => t.languageCode === s.english.languageCode && (t.kind === 'asr') === (s.english.kind === 'asr'))
      || list.find(t => /^en(?:[-_]|$)/i.test(t.languageCode || '')) : null;
    if (!english || (wasOn && !original?.languageCode)) {
      s.nativeLast = !english ? `no English in ${Array.isArray(list) ? list.length : 'no'} tracks` : 'no track while on'; undoRead(); return;
    }
    const sameTrack = original?.languageCode === english.languageCode && original?.kind === english.kind;
    let done = false, timedOut = false, timer, settleTimer, style;
    const preferences = savePreferences();
    const finish = (restore = true) => {
      if (done) return; done = true; clearTimeout(timer); clearTimeout(settleTimer);
      scope.removeEventListener?.('click', intent, true); scope.removeEventListener?.('keydown', intent, true);
      style?.remove(); player.removeAttribute?.('data-smart-subtitles-caption-loading');
      s.bootstrap = null;
      // Why this attempt ended, for diagnosis (live 2026-12-13: a Shorts swipe stayed "Loading" for seconds).
      s.nativeLast = !restore ? 'viewer' : api.here() !== page ? 'page changed' : s.received ? 'loaded' : timedOut ? 'no request' : 'empty';
      // The viewer chose captions themselves: never toggle them again for this video.
      if (!restore) s.nativeStopped = true;
      // Wait from the end of this attempt, not its start.
      if (s.nativeAttempts < NATIVE_ATTEMPTS) s.nativeAfter = Date.now() + NATIVE_RETRY_MS[s.nativeAttempts - 1];
      if (restore && api.here() === page) wake(s);
      // Even after navigating away, later videos follow the viewer's own caption choice.
      if (restore) restorePreferences(preferences);
      if (!restore || api.here() !== page) {
        // Shorts and the watch page keep one player across videos: a swipe while we had CC on (live 2026-12-13,
        // within ~1.5 s of the captions arriving) left CC on for the next video. Put back the viewer's off.
        if (restore && !wasOn) { try { player.unloadModule('captions'); } catch { /* A replaced player must not interrupt navigation. */ } }
        emitStatus(s); return;
      }
      try {
        if (wasOn && !sameTrack) player.setOption('captions', 'track', original);
        else if (!wasOn) player.unloadModule('captions');
      } catch { /* A replaced player must not interrupt navigation. */ }
      restorePreferences(preferences); // Putting back the original track saves it again.
      s.nativeCC = ccState(player);
      emitStatus(s);
    };
    const intent = event => {
      if (!event.isTrusted) return;
      const typing = event.target?.closest?.('input,textarea,[contenteditable=true]');
      if ((event.type === 'keydown' && !typing && !event.ctrlKey && !event.altKey && !event.metaKey && event.code === 'KeyC') ||
        (event.type === 'click' && event.target?.closest?.(ccSelector + ', .ytp-menuitem'))) finish(false);
    };
    // The native response handler may finish asynchronously after our network hook.
    // Restore after it settles, rather than having it re-enable CC after restoration.
    s.bootstrap = { finish, finishSoon() { settleTimer ||= setTimeout(() => finish(), 1500); } };
    scope.addEventListener?.('click', intent, true); scope.addEventListener?.('keydown', intent, true);
    // Avoid briefly showing a second subtitle overlay while the native module loads.
    style = document.createElement?.('style');
    if (style) {
      style.textContent = '[data-smart-subtitles-caption-loading] .ytp-caption-window-container{visibility:hidden!important}';
      player.setAttribute?.('data-smart-subtitles-caption-loading', ''); player.appendChild?.(style);
    }
    timer = setTimeout(() => { timedOut = true; finish(); }, 8000);
    try {
      if (wasOn && sameTrack) player.setOption('captions', 'reload', true);
      else player.setOption('captions', 'track', english);
    } catch { finish(); }
  }
  // Load the captions the moment the player may be asked (CC button settled, retry wait over),
  // not at the next 2 s scan: on Shorts each swipe is a new video, and those waits added up to seconds.
  let wakeTimer = 0;
  function wake(s) {
    if (!wakeTimer && !s.bootstrap && s.reason && !s.received && !s.live && s.english && s.nativeCC === null && buttonAwaited(s)) {
      wakeTimer = setTimeout(() => { wakeTimer = 0; if (api) scan(api); }, 100); wakeTimer?.unref?.(); return;
    }
    if (wakeTimer || s.bootstrap || !s.reason || !nativePending(s)) return;
    const wait = Math.max(s.nativeAfter, ccSettledAt(s)) - Date.now();
    if (wait <= 0 || wait > 15000) return;
    wakeTimer = setTimeout(() => { wakeTimer = 0; if (api) scan(api); }, wait + 20);
    wakeTimer?.unref?.();
  }
  function scan(context) {
    api = context;
    if (!api.here()) return;
    state();
    try {
      const player = (location.pathname.startsWith('/shorts/') && document.querySelector('#shorts-player.html5-video-player, ytd-reel-video-renderer[is-active] .html5-video-player')) || document.querySelector('#movie_player') || document.querySelector('.html5-video-player');
      const before = state(), nativeCC = ccState(player);
      if (before.ccSince === undefined || nativeCC !== before.nativeCC) before.ccSince = Date.now();
      before.nativeCC = nativeCC;
      before.nativeApi = ['setOption', 'getOption', 'unloadModule'].every(name => typeof player?.[name] === 'function');
      try {
        // Keep dormant caption-module access in the controlled bootstrap so passive
        // scans cannot accidentally load it while CC is off.
        const language = before.nativeCC === true ? player?.getOption?.('captions', 'track')?.languageCode : '';
        before.language = typeof language === 'string' && /^[a-z]{2,3}(?:[-_][a-z0-9]{2,8})*$/i.test(language) ? language.slice(0, 32) : '';
      } catch { /* The captions module may not be available yet. */ }
      let response; try { response = player?.getPlayerResponse?.(); } catch { /* mid-swipe: the next scan reads it */ }
      if (response) metadata(response, api.here(), api);
      else if (scope.ytInitialPlayerResponse) metadata(scope.ytInitialPlayerResponse, api.here(), api);
      const s = state();
      // A native response can predate our hooks (cached captions, an extension reload,
      // or YouTube retaining its own fetch reference). Replay only exact URLs already
      // requested by this player, including its issued request parameters unchanged.
      if (!s.received && !s.live) {
        const entries = scope.performance?.getEntriesByType?.('resource') || [];
        for (const entry of entries.slice(-256).reverse()) {
          const url = captionURL(entry.name);
          if (!url || s.observed.has(url.href) || blocked.has(url.href) || s.observed.size >= 4) continue;
          s.observed.add(url.href);
          void api.fetchSubtitle(url.href, s.page, url.searchParams.get('lang'), true, true);
        }
      }
      loadNative(player, s);
      wake(s);
      // The content world can start after metadata/failures arrive, or reset during
      // SPA navigation. Replay state as well as counters, even for unchanged metadata.
      emitStatus(s);
    } catch { /* Startup or a replaced player must not interrupt playback. */ }
  }
  const adapter = {
    metadata, scan,
    allowFetch: value => !!captionURL(value) && !blocked.has(value),
    stop() { current.bootstrap?.finish(); },
    retry() {
      current.bootstrap?.finish(); blocked.clear(); current.metadata = ''; current.observed?.clear();
      Object.assign(current, { nativeAttempts: 0, nativeAfter: 0, nativeStopped: false });
    },
    normalize(url, text, page) {
      const parsed = captionURL(url, page); if (!parsed || page !== api.here()) return null;
      const s = state(); if (s.live) return null;
      try {
        const automatic = parsed.searchParams.get('kind') === 'asr';
        const normalized = parseCaptions(text, automatic);
        s.received = true; s.reason = ''; blocked.delete(url); status('ready');
        s.bootstrap?.finishSoon();
        return { text: normalized, language: parsed.searchParams.get('lang'), duration: s.duration, declared: true, automatic,
          name: automatic ? 'English automatic captions' : 'English captions' };
      } catch {
        blocked.add(url);
        if (!s.received) {
          s.reason = text.trim() ? 'invalid_caption_format' : 'empty_response'; s.bytes = text.length;
          status('unavailable', { reason: s.reason, bytes: s.bytes, observedRequests: s.observed.size });
          s.bootstrap?.finishSoon();
          if (!s.bootstrap) setTimeout(() => { if (api && api.here() === page) scan(api); }, 0)?.unref?.();
        }
        return null;
      }
    },
  };
  (scope.SubtitleCaptureAdapters ||= {}).youtube = adapter;
})(globalThis);
