// The page script: connects the layers and holds no logic of its own that a layer could hold.
//   site.js + players/*   where the title is and what time it is       (SubtitleSite)
//   tracks.js             which subtitle track is the title's          (SubtitleTracks)
//   session.js            the translation of that track                (SubtitleSession)
//   overlay.js            the two lines over the picture               (SubtitleOverlay)
// Subtitle files arrive from capture.js, which runs in the page's own JavaScript world.
(() => {
  if (!globalThis.SubtitleSites.identify(location.href)) return;
  if (globalThis.__smartSubtitles) return;
  const C = globalThis.SubtitleCore, T = globalThis.SubtitleTracks, site = globalThis.SubtitleSite, version = chrome.runtime.getManifest().version;
  const send = async message => { const r = await chrome.runtime.sendMessage(message); if (!r?.ok) throw Object.assign(new Error(r?.error || 'Connection lost; reload the page'), { needsUser: r?.needsUser, code: r?.code, diagnostic: r?.diagnostic }); return r.data; };
  const session = new globalThis.SubtitleSession.TranslationSession({ send });
  const overlay = globalThis.SubtitleOverlay.createOverlay({ onMove: subtitleOffset => { settings = { ...settings, subtitleOffset }; send({ type: 'savePosition', subtitleOffset }).catch(() => {}); } });
  const here = () => globalThis.SubtitleSites.pageKey(location.href);
  const parseXml = text => new DOMParser().parseFromString(text, 'application/xml');
  // To capture.js in the page's world: stop, resume, replay (what it captured), resource-result.
  const toCapture = (type, data = {}) => window.postMessage({ type: `smart-subtitles-${type}`, ...data }, location.origin);
  let settings, video, page = site.episodeKey(), lastScan = 0;
  let tracks = [], selected = null, imported = null, source = 'Waiting for the episode subtitles';
  // contentStarted: when the title itself (not an ad) first played on this page. Players load the
  // title's subtitles only then, so waiting is counted from it, never during pre-roll ads.
  let capture = {}, captureError = '', contentStarted = 0;
  const titleSeconds = track => site.titleSeconds(video, track);

  // What the popup shows: one status in the viewer's words, one line of detail, and the one action
  // that can help: 'retry', 'settings' (a key, a sign-in, a model), 'usage' (the ChatGPT plan's
  // limit) or none. Counts of captured files stay in the diagnostics (snapshot).
  function progressInfo() {
    const seconds = contentStarted ? Math.floor((Date.now() - contentStarted) / 1000) : 0, waiting = seconds >= 20;
    const cues = session.cues, lines = `${session.translated.toLocaleString('en-US')} of ${cues.length.toLocaleString('en-US')} lines`;
    if (session.complete) return { status: 'Subtitles ready', detail: session.cacheInfo?.storage === 'folder' ? 'Saved in your folder' : 'Saved in this browser' };
    if (session.restoring) return { status: 'Loading saved subtitles…', detail: '' };
    if (capture.state === 'live') return { status: 'Live captions are not supported', detail: 'Open a recorded video with English captions.' };
    if (session.awaiting) return { status: 'Click Start subtitles on the video', detail: 'Chrome downloads its translation for this language once.' };
    if (session.error) return { status: 'Translation paused', detail: session.error, action: session.errorCode === 'subtitle_database' ? 'database' : /usage limit/i.test(session.error) ? 'usage' : session.needsUser ? 'settings' : 'retry' };
    if (!video) return { status: `Play a video on ${site.name}`, detail: '' };
    if (selected) {
      if (session.interrupted) return { status: session.errorCode === 'subtitle_response_invalid' ? 'Retrying translation…' : 'Reconnecting…', detail: `${session.interrupted.replace(/[.…]?$/, m => m || '.')} Trying again in ${Math.max(1, Math.ceil((session.retryAt - Date.now()) / 1000))} s.` };
      if (session.ahead) return { status: 'Translated ahead of you', detail: `${lines}. The rest follows as you watch.` };
      return { status: 'Translating subtitles…', detail: `${lines} translated` };
    }
    // Pre-roll ads: the title's subtitles are only requested once it starts.
    if (site.adBreak()) return { status: 'Waiting for the ads to finish', detail: 'Subtitles start with the episode.' };
    if (capture.state === 'noEnglish') return { status: 'No English captions available', detail: 'Choose a video with English captions or English automatic captions.' };
    // The player is still being asked for its captions; it may not have YouTube's token yet.
    if (capture.state === 'unavailable' && capture.nativeLoad?.pending) return { status: 'Loading YouTube captions…', detail: 'Captions are read from the player; this can take a few seconds.' };
    if (capture.state === 'unavailable') return { status: 'Could not read YouTube captions', detail: capture.captionResponse?.reason === 'empty_response' ? 'YouTube returned an empty subtitle file. Retry to check the player’s loaded captions.' : 'The subtitle response could not be parsed. Retry or copy diagnostics.', action: 'retry' };
    if (!contentStarted && !tracks.length && !capture.pending) return { status: 'Waiting for the episode to start', detail: '' };
    if (tracks.length) {
      const judged = T.assess(tracks, titleSeconds);
      if (!judged.some(a => a.seconds)) return waiting ? { status: 'No English subtitles yet', detail: 'Retry, or reload the video.', action: 'retry' } : { status: 'Looking for English subtitles…', detail: '' };
      if (!judged.some(a => a.track.detected !== 'other')) return { status: 'No English subtitles found', detail: 'This video has subtitles only in other languages.', action: 'retry' };
      return { status: 'The subtitles do not match this video', detail: 'Retry. If that does not help, reload the video.', action: 'retry' };
    }
    if (captureError) return { status: 'Could not read the subtitles', detail: captureError, action: 'retry' };
    if (waiting) return { status: 'No subtitles found yet', detail: site.id === 'youtube' ? 'Retry to check the player’s loaded captions, or reload the video.' : 'Turn on English captions in the player once, then Retry.', action: 'retry' };
    return { status: 'Looking for English subtitles…', detail: '' };
  }

  // The same reason on the picture, for ten seconds each time it changes: the viewer is watching
  // the film, not the popup. Only what stops the subtitles (a state with an action).
  let noticed = { status: '', until: 0 };
  function problemNotice(info) {
    if (!info.action || session.complete) { noticed = { status: '', until: 0 }; return ''; }
    if (info.status !== noticed.status) noticed = { status: info.status, until: Date.now() + 10000 };
    return Date.now() < noticed.until ? `${info.status} · click the Smart Subtitles icon in the toolbar` : '';
  }

  // ---- Which track ----
  function adopt(track, label) {
    if (selected?.fingerprint === track.fingerprint) return;
    selected = track; source = label; session.use(track.cues);
    line = { cue: null, plays: 1, done: true }; lastTime = NaN; pausedAt = 0; repauses = 0;
  }
  function acquire() {
    if (imported) { adopt(imported, 'Imported episode subtitles'); return; }
    if (selected && !selected.automatic) return;
    const best = T.choose(tracks, titleSeconds);
    if (best && (!selected || !best.automatic)) { adopt(best, 'Episode subtitle file'); return; }
    if (selected) return;
    // Read only. Never change the player's track.mode, caption settings or playback. A text track
    // already judged with the same number of cues is not read again.
    for (const textTrack of Array.from(video.textTracks || [])) {
      if (!['subtitles', 'captions'].includes(textTrack.kind) || !textTrack.cues?.length || judged.get(textTrack) === textTrack.cues.length) continue;
      judged.set(textTrack, textTrack.cues.length);
      const track = T.fromTextTrack(textTrack);
      if (T.choose([track], titleSeconds)) { adopt(track, 'Episode subtitle track'); return; }
    }
  }
  function newPage() {
    toCapture('stop'); toCapture('resume');
    capture = {}; captureError = ''; contentStarted = 0; watched = 0; judged = new WeakMap(); noticed = { status: '', until: 0 }; probe = globalThis.SubtitleProbe.createProbe();
    tracks = []; selected = null; imported = null; source = 'Waiting for the episode subtitles'; session.use([]);
    video = undefined; lastScan = 0; clockOffset = null; drawn = ''; overlay.hide();
    line = { cue: null, plays: 1, done: true }; lastTime = NaN; pausedAt = 0; repauses = 0;
  }
  const samePage = () => { if (page !== site.episodeKey()) { page = site.episodeKey(); newPage(); } };

  let restoringEpoch = '', clearing = false, judged = new WeakMap();
  async function restoreSavedTrack() {
    const epoch = session.epoch; restoringEpoch = epoch;
    session.busy = true; session.restoring = true;
    try {
      const result = await send({ type: 'restoreTrack', provider: settings.provider, target: settings.target,
        request: { session: location.origin + page, epoch, title: document.title, cues: session.cues } });
      if (epoch !== session.epoch) return;
      session.sourceHash = result.sourceHash; session.cacheInfo = result.info; session.apply(result.segments);
      session.episode = { status: session.complete ? 'done' : 'ready', cached: session.complete };
    } catch (error) {
      if (epoch !== session.epoch) return;
      restoringEpoch = '';
      // Cancelled or settings changed: tried again on the next tick. Only the database's own
      // problems ask the viewer to fix it there; anything else is shown as it is.
      if (globalThis.SubtitleSession.QUIET.includes(error.code)) return;
      session.error = error.message; session.errorCode = error.code || ''; session.needsUser = !!error.needsUser;
    } finally { if (epoch === session.epoch) { session.busy = false; session.restoring = false; } }
  }

  // ---- Drawing ----
  // While the video is held after a line (Pause after each line), that line stays on screen even
  // when the pause landed just past its end: a player stops a frame or two after it is asked to
  // (measured on Netflix 2026-12-06: 0.14 s late, past a line's end).
  const held = time => video?.paused && pausedAt && line.done && line.cue && session.lines.has(line.cue.id) && time >= line.cue.start && time - line.cue.end < 1.5 ? line.cue : null;
  const visible = time => {
    const on = C.onScreen(session.cues, time, { linger: site.captionLinger }).filter(c => session.lines.has(c.id)), cue = held(time);
    return cue && !on.includes(cue) ? [...on, cue].sort((a, b) => a.start - b.start) : on;
  };
  // The player's clock is read every 150 ms (`tick`); drawn only then, a subtitle appeared up to
  // 150 ms after its time. Between two readings the title's time moves with the element's own, so
  // every frame checks with the last known offset whether another subtitle is due, and draws it
  // at once. It reads nothing from the player's page and never runs while the clock is unknown.
  // watched: the furthest title time seen, for how far ahead a paid translator may go.
  let clockOffset = null, drawn = '', watched = 0, probe = globalThis.SubtitleProbe.createProbe();
  function frame() {
    if (!chrome.runtime?.id) return;
    requestAnimationFrame(frame);
    samePage();
    if (clockOffset === null || !video || video.seeking || !settings?.enabled) return;
    watched = Math.max(watched, video.currentTime - clockOffset);
    followLine(video.currentTime - clockOffset);
    if (visible(video.currentTime - clockOffset).map(c => c.id).join() !== drawn) render();
    // With the player's own captions on: when they change, for the diagnostics (probe.js).
    probe.sample(video.currentTime - clockOffset, session.cues);
  }
  // The player's own captions are hidden while ours are on for this title, only by a style rule:
  // its caption setting, track and requests stay exactly as the viewer left them, so reading the
  // subtitles is unaffected and turning ours off shows theirs again.
  // 'unknown': a rule left by an instance from before an extension reload is removed at once.
  let nativeHidden = 'unknown';
  function hideNativeCaptions() {
    const selector = settings?.enabled && selected && site.nativeCaptions || '';
    if (selector === nativeHidden) return;
    nativeHidden = selector;
    let style = document.getElementById('smart-subtitles-native-captions');
    if (!selector) { style?.remove(); return; }
    if (!style) { style = document.createElement('style'); style.id = 'smart-subtitles-native-captions'; (document.head || document.documentElement).append(style); }
    style.textContent = `${selector}{visibility:hidden!important}`;
  }
  function render() {
    hideNativeCaptions();
    const info = progressInfo(), cues = session.cues;
    overlay.describe({ version, site: site.id, source, cues: cues.length, translated: session.lines.size, status: info.status, detail: info.detail, error: session.error, captured: tracks.length, captureError,
      complete: session.complete, timeOrigin: selected?.timeOrigin || 0, files: JSON.stringify(tracks.map(t => ({ name: t.name, language: t.language, count: t.cues.length, end: t.cues.at(-1)?.end, declared: t.declared }))) });
    if (!settings?.enabled || !video || site.adBreak()) { clockOffset = null; overlay.hide(); return; }
    const videoStyle = getComputedStyle(video), bounds = video.getBoundingClientRect();
    const picture = videoStyle.objectPosition === '50% 50%' ? C.pictureRect(bounds, video.videoWidth, video.videoHeight, videoStyle.objectFit) : bounds;
    // A player may make the element larger than what it shows and crop it: only the part on screen counts.
    const clip = site.pictureClip(video)?.getBoundingClientRect(), rect = clip ? C.cropRect(picture, clip) : picture;
    const time = site.subtitleTime(video, selected?.timeOrigin || 0), known = Number.isFinite(time);
    overlay.describe({ clockPolicy: site.clockPolicy, mediaTime: video.currentTime, subtitleTime: known ? time : '', clockOffset: known ? video.currentTime - time : '' });
    const active = known ? visible(time) : [];
    // For `frame`: the same clock between two readings of it, and what is drawn now.
    clockOffset = known ? video.currentTime - time : null; drawn = active.map(c => c.id).join();
    if (known) followLine(time);
    overlay.position = settings.subtitleOffset;
    const size = value => Math.max(18, Math.min(100, Number(value) || 60));
    overlay.draw({ parent: site.overlayParent(), rect, fontSize: size(settings.fontSize), originalSize: size(settings.originalFontSize ?? settings.fontSize),
      translated: [...new Set(active.map(c => session.lines.get(c.id).text))].join(' '), original: active.map(c => c.text).join(' '),
      notice: Date.now() < flash.until ? flash.text : cues.length && site.awaitingClock(video) ? 'Move your pointer over the video or pause once to sync subtitles' : problemNotice(info) });
  }
  // ---- Playback speed ----
  // The viewer's speed from the popup or keys, on the title only: an ad plays at normal speed. It is set
  // again when the player puts it back to normal (a new element, the end of an ad). A speed chosen
  // in the player's own controls stands until the viewer moves ours.
  let speed = { video: null, set: 1, wanted: 1 };
  function applySpeed() {
    if (!video) return;
    const wanted = site.adBreak() ? 1 : Math.max(0.5, Math.min(2, Number(settings.playbackRate) || 1));
    const set = speed.video === video ? speed.set : 1, theirs = video.playbackRate !== set && video.playbackRate !== 1;
    if (wanted !== speed.wanted || (!theirs && video.playbackRate !== wanted)) { video.playbackRate = wanted; speed = { video, set: wanted, wanted }; }
    else speed = { video, set, wanted };
  }
  // Keep quick presses in order and start from the player's actual speed, including a speed
  // chosen in its own controls. Zero resets even when the saved preference is already 1×.
  let speedChange = Promise.resolve();
  function changeSpeed(step) {
    const player = video;
    speedChange = speedChange.then(async () => {
      if (video !== player || !settings.enabled || site.adBreak()) return;
      const playbackRate = step === 0 ? 1 : Math.max(0.5, Math.min(2, Math.round(video.playbackRate * 20 + step) / 20));
      settings = await send({ type: 'setPlaybackRate', playbackRate });
      if (video !== player || site.adBreak()) return;
      video.playbackRate = settings.playbackRate;
      speed = { video, set: settings.playbackRate, wanted: settings.playbackRate };
      say(`Speed: ${settings.playbackRate.toFixed(2)}×`);
    }).catch(error => say(error.message));
  }
  // ---- Shadowing: one subtitle line at a time ----
  // `line` is the line being played: when it ends it plays again until it has played
  // `repeatLine` times (0: until the viewer moves on), then the video pauses if `pauseAfterLine`.
  // It stops a little before the line's end, so the line is still on screen while the viewer
  // repeats it. A, S and D on the video go to the previous line, this one again, the next one.
  // Only the title's own lines with a known clock: never during an ad or while the clock is unknown.
  // A player may start the video again right after our pause (its own state still says playing):
  // within a second of it and without the viewer touching anything, it is paused again, at most
  // three times. `shadowStats` is for the diagnostics.
  let line = { cue: null, plays: 1, done: true }, lastTime = NaN, pausedAt = 0, repauses = 0, lastInput = 0;
  const shadowStats = { ends: 0, pauses: 0, resumedByPlayer: 0, repeats: 0 };
  const STOP_EARLY = 0.1;
  const pauseLine = () => { site.pause(video); pausedAt = Date.now(); repauses = 0; shadowStats.pauses++; };
  const lineAt = time => session.cues.findLast(c => c.start <= time + 0.02);
  function followLine(time) {
    const last = lastTime; lastTime = time;
    if (!video || video.paused || video.seeking || site.adBreak()) return;
    // A seek through the player (Netflix, Peacock) lands a while later: until then the old position
    // plays on and must not count as reaching other lines. Anywhere else (it landed, or the viewer
    // went elsewhere) counts at once.
    if (landing) { if (Date.now() < landing.until && Math.abs(time - landing.at) > 0.5 && time - landing.from > -0.25 && time - landing.from < 1.5) return; landing = null; }
    if (line.done && pausedAt && lastInput < pausedAt && Date.now() - pausedAt < 1000 && repauses < 3 && settings.pauseAfterLine) {
      repauses++; shadowStats.resumedByPlayer++; site.pause(video); return;
    }
    const { cue } = line, stop = cue && Math.max(cue.start, cue.end - STOP_EARLY);
    // Back to this line's beginning in the player's own controls: it counts again.
    if (cue && line.done && time >= cue.start - 0.05 && time < stop - 0.3) line = { cue, plays: 1, done: false };
    // Reached by playing, not by a seek that lands past it.
    if (cue && !line.done && last < stop && time >= stop && time - last < 1.5) {
      const times = Number(settings.repeatLine) || 0; shadowStats.ends++;
      if (times === 0 || line.plays < times) { shadowStats.repeats++; playLine(cue, line.plays + 1); return; }
      line.done = true;
      if (settings.pauseAfterLine) pauseLine();
      return;
    }
    const next = lineAt(time);
    if (next && next !== cue) { line = { cue: next, plays: 1, done: time >= next.end - STOP_EARLY }; pausedAt = 0; }
  }
  let landing = null;
  function playLine(cue, plays = 1) {
    landing = { at: cue.start, from: lastTime, until: Date.now() + 4000 }; site.seek(video, cue.start, cue.start + clockOffset);
    line = { cue, plays, done: false }; pausedAt = 0;
    if (video.paused) site.play(video)?.catch(() => {});
  }
  // Keys on the video: A previous line, S this line again, D next line, P pause after each line on
  // or off. With the pause on, one line at a time: Space or Enter after a line plays the next one
  // (otherwise the player's own Space), Backspace the previous one.
  const KEYS = { KeyA: -1, KeyS: 0, KeyD: 1 }, LINE_KEYS = { Space: 1, Enter: 1, NumpadEnter: 1, Backspace: -1 };
  let flash = { text: '', until: 0 };
  const say = text => { flash = { text, until: Date.now() + 2000 }; render(); };
  function onKey(e) {
    if (e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.composedPath()[0];
    if (target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName)) return;
    if (!settings?.enabled || !video || site.adBreak()) return;
    // Match characters so + also works with Shift and on the numeric keypad. Other shifted
    // keys keep their usual meaning. Speed does not need subtitles or a calibrated clock.
    const speedStep = ({ '-': -1, '=': 1, '+': 1, '0': 0 })[e.key];
    if (speedStep !== undefined && (!e.shiftKey || e.key === '+')) {
      e.preventDefault(); e.stopImmediatePropagation();
      changeSpeed(speedStep); return;
    }
    if (e.shiftKey) return;
    if (e.code === 'KeyP') {
      e.preventDefault(); e.stopImmediatePropagation();
      const on = !settings.pauseAfterLine;
      send({ type: 'setPauseAfterLine', on }).then(next => { settings = next; say(`Pause after each line: ${on ? 'on' : 'off'}`); }, error => say(error.message));
      return;
    }
    if (clockOffset === null || !session.cues.length) return;
    const time = video.currentTime - clockOffset, cues = session.cues;
    // The line the viewer is on: the one just played (paused after it, or in the gap after it),
    // otherwise the last one that has started.
    const here = line.cue && time >= line.cue.start - 0.05 && time <= line.cue.end + 0.5 ? line.cue : lineAt(time);
    const afterLine = video.paused && line.done && here === line.cue;
    const step = Object.hasOwn(KEYS, e.code) ? KEYS[e.code]
      : settings.pauseAfterLine && Object.hasOwn(LINE_KEYS, e.code) && (LINE_KEYS[e.code] < 0 || afterLine) ? LINE_KEYS[e.code] : undefined;
    if (step === undefined) return;
    const cue = !here ? (step === 1 ? cues[0] : null)
      : step === 0 ? here
      : step < 0 ? cues.findLast(c => c.start < here.start - 0.05) || here
      : cues.find(c => c.start > here.start + 0.05);
    if (!cue) return;
    e.preventDefault(); e.stopImmediatePropagation();
    playLine(cue);
  }
  let loadingSettings = false, nextSettingsAttempt = 0;
  async function loadSettings() {
    if (loadingSettings || Date.now() < nextSettingsAttempt) return;
    loadingSettings = true;
    try {
      settings = await send({ type: 'settings' }); session.configure(settings); session.error = ''; tick();
      toCapture('active', { enabled: settings.enabled });
      toCapture('replay');
    } catch (e) { session.error = e.message; nextSettingsAttempt = Date.now() + 2000; }
    finally { loadingSettings = false; }
  }
  function tick() {
    // The extension was reloaded or updated: this script can no longer reach it and a new one
    // takes over. Leave nothing behind that would draw stale lines beside the new overlay.
    if (!chrome.runtime?.id) { clearInterval(timer); overlay.remove(); document.getElementById('smart-subtitles-native-captions')?.remove(); return; }
    if (!settings) { void loadSettings(); return; }
    samePage();
    if (Date.now() - lastScan > 750) {
      lastScan = Date.now();
      samePage();
      const nextVideo = site.contentVideo();
      // Player elements disappear briefly during startup and ad transitions.
      // Keep this title's captures and downloads; only a route change resets them.
      if (!video && nextVideo) toCapture('resume');
      video = nextVideo; if (video && settings.enabled) acquire();
      if (video && !contentStarted && !site.adBreak() && !video.paused && video.currentTime > 0.5) contentStarted = Date.now();
    }
    applySpeed(); render();
    // Translation does not follow playback, so it goes on during ads.
    if (settings.enabled && video && selected && !session.error && !clearing) {
      if (restoringEpoch !== session.epoch) void restoreSavedTrack();
      else if (!session.restoring) void session.run({ session: location.origin + page, title: document.title, position: watched });
    }
  }

  // ---- What the page and its clock currently are, for a report. No subtitle text, no addresses. ----
  function snapshot() {
    const time = video ? site.subtitleTime(video, selected?.timeOrigin || 0) : NaN;
    return { version, at: new Date().toISOString(), site: site.id, watchPage: site.isWatchPage(), settings: settings && { enabled: settings.enabled, target: settings.target, provider: settings.provider, playbackRate: settings.playbackRate, pauseAfterLine: settings.pauseAfterLine, repeatLine: settings.repeatLine },
      video: video ? { id: video.id, currentTime: video.currentTime, duration: video.duration, paused: video.paused, playbackRate: video.playbackRate, seeking: video.seeking, readyState: video.readyState, width: Math.round(video.getBoundingClientRect().width) } : null,
      ad: site.adBreak(), line: { ...shadowStats, current: line.cue && { start: line.cue.start, end: line.cue.end, plays: line.plays, done: line.done } }, clock: { policy: site.clockPolicy, subtitleTime: Number.isFinite(time) ? time : null, awaitingViewer: video ? site.awaitingClock(video) : false, ...(video ? site.clockState(video) : {}) },
      tracks: T.describe(tracks, titleSeconds, selected), source,
      translation: { lines: session.cues.length, held: session.lines.size, complete: session.complete, working: session.busy, service: session.episode?.status || null, error: session.error, interrupted: session.interrupted, attempts: session.attempts, awaiting: session.awaiting, needsUser: session.needsUser, lastFailure: session.lastFailure },
      capture: { ...capture, error: captureError }, cache: session.cacheInfo, popup: progressInfo(),
      // The player's own captions against the file's times, in seconds; empty unless they are turned on.
      playerCaptions: probe.summary() };
  }

  chrome.runtime.onMessage.addListener((m, sender, respond) => {
    if (m.type === 'settingsChanged') {
      settings = m.settings; session.configure(settings);
      toCapture('active', { enabled: settings.enabled });
      // Another language or translator has its own record; a finished setup can try again.
      if (m.resetTranslations) session.reset();
      applySpeed(); render(); respond({ ok: true });
    } else if (m.type === 'diagnostics') {
      const info = progressInfo();
      // tone: done, working, error or waiting; the popup draws the progress from these fields.
      const tone = session.complete ? 'done' : session.awaiting ? 'waiting' : session.error ? 'error' : session.busy || session.interrupted || selected ? 'working' : info.action ? 'error' : 'waiting';
      respond({ version, video: !!video, source, total: session.cues.length, translated: session.translated, complete: session.complete, provider: settings?.provider, busy: session.busy, ...info, tone,
        cached: !!session.episode?.cached, usage: session.episode?.usage || null, error: session.error, captureError,
        files: tracks.map(t => ({ name: t.name, language: t.language, cues: t.cues.length })) });
    } else if (m.type === 'exportSubtitles') {
      if (sender.id !== chrome.runtime.id || sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL('popup.html')) return;
      samePage();
      respond({ title: document.title, target: settings?.target || '', cues: session.cues.map(cue => ({
        start: cue.start, end: cue.end, text: cue.text, translation: session.lines.get(cue.id)?.text || '',
      })) });
    } else if (m.type === 'clearVideo') {
      if (sender.id !== chrome.runtime.id || sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL('popup.html')) return;
      samePage();
      if (!session.cues.length || clearing) { respond({ ok: false, error: clearing ? 'Already clearing.' : 'No subtitles on this video yet.' }); return; }
      // Stop the queue first so no batch in flight is saved after the clear; then start from the first line.
      clearing = true; const cues = session.cues; session.reset();
      send({ type: 'clearVideo', provider: settings.provider, target: settings.target, request: { session: location.origin + page, epoch: session.epoch, title: document.title, cues } })
        .then(result => respond({ ok: true, cleared: result.cleared }), error => respond({ ok: false, error: error.message }))
        .finally(() => { clearing = false; restoringEpoch = ''; render(); });
      return true;
    } else if (m.type === 'snapshot') respond(snapshot());
    else if (m.type === 'retry') { session.retry(); captureError = ''; toCapture('replay', { retry: true }); respond({ ok: true }); }
    else if (m.type === 'importSubtitles') {
      try { imported = T.parse(m.text, { name: 'imported', declared: true }, parseXml); adopt(imported, 'Imported episode subtitles'); respond({ ok: true, count: imported.cues.length }); }
      catch (e) { respond({ ok: false, error: e.message }); }
    }
  });
  window.addEventListener('message', e => {
    if (e.source !== window || e.origin !== location.origin) return;
    const data = e.data;
    if (data?.type === 'smart-subtitles-resource-request' && data.page === here() && typeof data.id === 'string' && data.id.length < 80 && globalThis.SubtitleSites.subtitleResource(data.url, location.href)) {
      const { id, page: requestedPage, url } = data;
      const reply = result => { if (requestedPage === here()) toCapture('resource-result', { id, page: requestedPage, ...result }); };
      send({ type: 'subtitleResource', url }).then(reply, () => reply({ error: `Could not read the ${site.name} subtitle file` }));
      return;
    }
    if (data?.page !== here()) return;
    // Reset before accepting any event for a new route. Otherwise the first progress
    // event can clear a caption-state event delivered just before it.
    samePage();
    if (data.type === 'smart-subtitles-track-state') {
      if (['waiting', 'ready', 'noEnglish', 'unavailable', 'live'].includes(data.state)) capture.state = data.state;
      if (data.state === 'unavailable') capture.captionResponse = {
        reason: ['empty_response', 'invalid_caption_format'].includes(data.detail?.reason) ? data.detail.reason : 'unknown',
        bytes: Math.max(0, Math.min(5_000_000, Number(data.detail?.bytes) || 0)),
        observedRequests: Math.max(0, Math.min(4, Number(data.detail?.observedRequests) || 0)),
      };
      capture.nativeCC = typeof data.detail?.nativeCC === 'boolean' ? data.detail.nativeCC : null;
      capture.nativeLoad = { attempted: data.detail?.nativeLoad?.attempted === true,
        originalCC: typeof data.detail?.nativeLoad?.originalCC === 'boolean' ? data.detail.nativeLoad.originalCC : null,
        active: data.detail?.nativeLoad?.active === true, pending: data.detail?.nativeLoad?.pending === true,
        attempts: Math.max(0, Math.min(9, Number(data.detail?.nativeLoad?.attempts) || 0)) };
      capture.selectedLanguage = typeof data.detail?.selectedLanguage === 'string' && /^[a-z]{2,3}(?:[-_][a-z0-9]{2,8})*$/i.test(data.detail.selectedLanguage) ? data.detail.selectedLanguage.slice(0, 32) : '';
    } else if (data.type === 'smart-subtitles-progress') {
      samePage();
      for (const key of ['metadata', 'manifests', 'found', 'pending', 'received']) capture[key] = Math.max(0, Math.min(40000, Number(data[key]) || 0));
    } else if (data.type === 'smart-subtitles-capture-error') captureError = String(data.error).slice(0, 200);
    else if (data.type === 'smart-subtitles-captured' && typeof data.text === 'string' && data.text.length <= 5_000_000) {
      samePage();
      const fingerprint = C.hash(data.text); if (tracks.some(t => t.fingerprint === fingerprint)) return;
      try {
        tracks.push(T.parse(data.text, data, parseXml));
        // Keep the list short without losing what the player declared: observed files go first.
        if (tracks.length > 12) tracks.splice(Math.max(0, tracks.findIndex(t => !t.declared)), 1);
        captureError = '';
      } catch (error) { captureError = error.message; }
    }
  });
  window.addEventListener('smart-subtitles-builtin-ready', () => { session.retry(); tick(); });
  document.addEventListener('fullscreenchange', render);
  window.addEventListener('keydown', onKey, true);
  for (const type of ['keydown', 'pointerdown']) window.addEventListener(type, e => { if (e.isTrusted) lastInput = Date.now(); }, true);
  window.addEventListener('pagehide', () => session.cancel());
  void loadSettings();
  const timer = setInterval(tick, 150);
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(frame);
  // Mark ready only after initialization succeeds, so a failed attach can retry.
  globalThis.__smartSubtitles = true;
})();
