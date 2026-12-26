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
  // Chrome's "Start … subtitles" button goes on the video, where the overlay goes.
  if (session.builtin) {
    // Languages Chrome has on disk (see unlock in builtin.js): a click on this site makes them usable here.
    session.builtin.onPack = target => { send({ type: 'languagePack', target }).catch(() => {}); };
    send({ type: 'languagePacks' }).then(list => { for (const code of list || []) session.builtin.packs.add(code); }, () => {});
  }
  if (session.builtin) session.builtin.anchor = () => { const v = video || site.contentVideo(); return { parent: site.overlayParent(), rect: v?.getBoundingClientRect() }; };
  const overlay = globalThis.SubtitleOverlay.createOverlay({ onMove: subtitleOffset => { settings = { ...settings, subtitleOffset }; send({ type: 'savePosition', subtitleOffset }).catch(() => {}); } });
  const here = () => globalThis.SubtitleSites.pageKey(location.href);
  const parseXml = text => new DOMParser().parseFromString(text, 'application/xml');
  // To capture.js in the page's world: stop, resume, replay (what it captured), resource-result.
  const toCapture = (type, data = {}) => window.postMessage({ type: `smart-subtitles-${type}`, ...data }, location.origin);
  let settings, video, page = site.episodeKey(), lastScan = 0, videoSeenAt = 0;
  // trackAt: when the last subtitle file arrived (a mismatch is only reported after a moment).
  let trackAt = 0;
  let tracks = [], selected = null, imported = null, source = 'Waiting for the episode subtitles';
  // contentStarted: when the title itself (not an ad) first played on this page. Players load the
  // title's subtitles only then, so waiting is counted from it, never during pre-roll ads.
  let capture = {}, captureError = '', contentStarted = 0;
  const titleSeconds = track => site.titleSeconds(video, track);
  // The subtitles' language: the chosen track's, else what the site has ('zh' on Bilibili). Subtitles already in
  // the viewer's language (Chinese subtitles, Chinese (Simplified) chosen) are shown as they are: nothing to translate.
  const NAMES = { en: 'English', zh: 'Chinese' };
  // A site turned off in Settings → Sites is left alone, as with the switch off.
  // The version of another copy of the extension that shows the subtitles here instead ('' when none: rivalCopy).
  let ceded = '';
  const forSite = s => s && { ...s, enabled: !!s.enabled && !(s.offSites || []).includes(site.id) };
  const siteOff = () => (settings?.offSites || []).includes(site.id);
  async function readForDownload() {
    toCapture('active', { enabled: true }); toCapture('replay');
    try {
      for (let waited = 0; waited < 10000 && !session.cues.length; waited += 250) {
        if (['login', 'noSubtitles'].includes(capture.state)) break;
        await new Promise(r => setTimeout(r, 250));
        samePage(); if (video || site.contentVideo()) { video ||= site.contentVideo(); acquire(); }
      }
    } finally { if (!settings.enabled) toCapture('active', { enabled: false }); }
    if (session.cues.length) return;
    throw new Error(capture.state === 'login' ? `Sign in to ${site.name} for its subtitles.` : capture.state === 'noSubtitles' ? 'This video has no subtitles to download.' : 'Could not read this video’s subtitles. Play it, then try again.');
  }
  const siteSource = () => globalThis.SubtitleSites.source(location.href);
  const sourceOf = () => selected ? (selected.detected === 'zh' ? 'zh' : 'en') : globalThis.SubtitleSites.source(location.href);
  const sourceName = () => NAMES[sourceOf()];
  const sameLanguage = () => !!settings && ({ en: ['en'], zh: ['zh-CN'] })[sourceOf()].includes(settings.target);
  const display = () => sameLanguage() ? 'original' : settings?.display || 'both';

  // What the popup shows: one status in the viewer's words, one line of detail, and the one action
  // that can help: 'retry', 'settings' (a key, a sign-in, a model), 'usage' (the ChatGPT plan's
  // limit) or none. Counts of captured files stay in the diagnostics (snapshot).
  function progressInfo() {
    if (ceded) return { status: 'Another copy of Quill Subtitles is on', detail: `Its version ${ceded} shows the subtitles here. Turn one copy off in chrome://extensions.`, final: true };
    const seconds = contentStarted ? Math.floor((Date.now() - contentStarted) / 1000) : 0, waiting = seconds >= 20;
    const cues = session.cues, count = n => n.toLocaleString(), lines = `${count(session.translated)} of ${count(cues.length)} lines`;
    if (capture.state === 'live') return { status: 'Live streams are not supported', detail: `Open a recorded video with ${sourceName()} subtitles.`, final: true };
    if (selected && sameLanguage()) return { status: 'Already in your language', detail: `${count(cues.length)} lines in ${sourceName()} · To translate them, choose another language in Settings.`, final: true };
    if (selected && display() === 'original') return { status: `Showing ${sourceName()} only`, detail: `${count(cues.length)} lines · Translation is off in Settings → Subtitles.`, final: true };
    if (session.complete) return { status: 'Subtitles ready', detail: `${count(cues.length)} lines · ${session.cacheInfo?.storage === 'folder' ? 'Saved in your folder' : 'Saved in this browser'}` };
    if (session.restoring) return { status: 'Loading saved subtitles…', detail: '' };
    if (session.awaiting) return { status: 'Click the blue button on the video', detail: 'Chrome downloads this language once; then subtitles start.' };
    if (session.error) return stopped();
    // A title's page without its video for a moment (a Shorts swipe replaces it) is still being read; a home
    // page, or a player gone for good (an error page), asks for a video.
    if (!video) return globalThis.SubtitleSites.watching(location.href) && Date.now() - videoSeenAt < 5000 ? { status: `Looking for ${sourceName()} subtitles…`, detail: '' } : { status: `Play a video on ${site.name}`, detail: '' };
    if (selected) {
      if (session.interrupted) {
        const seconds = Math.ceil((session.retryAt - Date.now()) / 1000), retryIn = seconds >= 1 ? ` Trying again in ${seconds} s.` : '';
        return session.errorCode === 'subtitle_response_invalid' && seconds < 1 ? { status: 'Translating in smaller parts…', detail: lines + ' translated' }
          : { status: 'Translation interrupted', detail: `${session.interrupted.replace(/[.…]?$/, m => m || '.')}${retryIn}` };
      }
      if (session.ahead) return { status: 'Translated ahead of you', detail: `${lines}. The rest follows as you watch.`, ahead: true };
      // A paid translator waits for the title's place (a promo or an ad plays first).
      if (!session.lines.size && !session.busy && !Number.isFinite(lastAt) && settings?.provider !== 'builtin') return { status: 'Subtitles ready', detail: 'Translation starts with the episode.' };
      return { status: 'Translating subtitles…', detail: `${lines} translated` };
    }
    // Pre-roll ads: the title's subtitles are only requested once it starts.
    if (site.adBreak()) return { status: 'Waiting for the ads to finish', detail: 'Subtitles start after the ads.' };
    if (capture.state === 'noEnglish') return { status: 'This video has no English subtitles', detail: 'Choose a video with English subtitles or English automatic captions.', final: true };
    // Bilibili (capture/bilibili.js): its subtitles are for signed-in viewers only.
    if (capture.state === 'login') return { status: `Sign in to ${site.name} for subtitles`, detail: `${site.name} shows its subtitles only to signed-in viewers. Sign in on this page, then reload the video.`, final: true };
    if (capture.state === 'noSubtitles') return { status: `This video has no ${sourceName()} subtitles`, detail: `Choose a video with ${sourceName()} subtitles (most have ${site.name}'s automatic ones).`, final: true };
    // The player is still being asked for its captions; it may not have YouTube's token yet.
    if (capture.state === 'unavailable' && capture.nativeLoad?.pending) return { status: 'Loading YouTube captions…', detail: 'This can take a few seconds.' };
    if (capture.state === 'unavailable') return { status: 'Could not read YouTube captions', detail: capture.captionResponse?.reason === 'empty_response' ? 'YouTube sent an empty subtitle file. Retry, or reload the video.' : 'YouTube’s subtitle file could not be read. Retry, or reload the video.', action: 'retry' };
    if (!contentStarted && !tracks.length && !capture.pending) return { status: 'Waiting for the video to start', detail: '' };
    if (tracks.length) {
      const judged = T.assess(tracks, titleSeconds, siteSource());
      if (!judged.some(a => a.seconds)) return waiting ? { status: `${sourceName()} subtitles not found yet`, detail: 'Retry, or reload the video.', action: 'retry' } : { status: `Looking for ${sourceName()} subtitles…`, detail: '' };
      if (!judged.some(a => a.reason !== 'another language')) return { status: `This video has no ${sourceName()} subtitles`, detail: 'Its subtitles are in other languages only.', final: true };
      if (Date.now() - trackAt < 3000) return { status: 'Preparing subtitles…', detail: '' };
      return { status: 'The subtitles do not match this video', detail: 'Retry. If that does not help, reload the video.', action: 'retry' };
    }
    if (captureError) return { status: 'Could not read the subtitles', detail: captureError, action: 'retry' };
    // Prime Video: a title already playing when this page script arrived (capture/primevideo.js).
    if (/^unknown-/.test(here())) return { status: 'Start this title again', detail: 'Close the player and press Play again to show subtitles.' };
    if (waiting) return { status: `${sourceName()} subtitles not found yet`, detail: ['youtube', 'bilibili'].includes(site.id) ? 'Retry, or reload the video.' : 'Turn on English subtitles in the player once, then Retry.', action: 'retry' };
    return { status: `Looking for ${sourceName()} subtitles…`, detail: '' };
  }
  // Translation stopped: the title names the cause, the detail what to do; the action is the one
  // that helps. Decided by error codes, never by the message's words.
  function stopped() {
    const code = session.errorCode;
    const action = code === 'subtitle_database' ? 'database' : code === 'subscription_sharing_usage_limit_exceeded' ? 'usage' : session.needsUser ? 'settings' : 'retry';
    const status = action === 'database' ? 'Subtitle folder unavailable' : action === 'usage' ? 'ChatGPT usage limit reached' : 'Translation stopped';
    const detail = session.error.replace(/[.…]?$/, m => m || '.') + (action === 'retry' ? ' Click Retry to try again.' : '');
    return { status, detail, action };
  }

  // The same reason on the picture, in full for ten seconds each time it changes (the viewer is
  // watching the film, not the popup), then, while translation stays stopped, only its title: the
  // English lines go on alone and the viewer should know why. Only states with an action.
  let noticed = { status: '', until: 0 };
  function problemNotice(info) {
    if (!info.action || session.complete) { noticed = { status: '', until: 0 }; return ''; }
    if (info.status !== noticed.status) noticed = { status: info.status, until: Date.now() + 10000 };
    if (Date.now() < noticed.until) return `${info.status} · open Quill Subtitles from Chrome’s toolbar (🧩 if it is not pinned)`;
    return session.error ? info.status : '';
  }

  // ---- Which track ----
  function adopt(track, label) {
    if (selected?.fingerprint === track.fingerprint) return;
    selected = track; source = label; session.use(track.cues, track.detected === 'zh' ? 'zh' : 'en');
    resetLine();
  }
  function acquire() {
    if (imported) { adopt(imported, 'Imported episode subtitles'); return; }
    if (selected && !selected.automatic) return;
    const best = T.choose(tracks, titleSeconds, siteSource());
    if (best && (!selected || !best.automatic)) { adopt(best, 'Episode subtitle file'); return; }
    if (selected) return;
    // Read only. Never change the player's track.mode, caption settings or playback. A text track
    // already judged with the same number of cues is not read again.
    for (const textTrack of Array.from(video.textTracks || [])) {
      if (!['subtitles', 'captions'].includes(textTrack.kind) || !textTrack.cues?.length || judged.get(textTrack) === textTrack.cues.length) continue;
      judged.set(textTrack, textTrack.cues.length);
      const track = T.fromTextTrack(textTrack);
      if (T.choose([track], titleSeconds, siteSource())) { adopt(track, 'Episode subtitle track'); return; }
    }
  }
  function newPage() {
    reportWatched(true);
    toCapture('stop'); toCapture('resume');
    capture = {}; captureError = ''; contentStarted = 0; lastAt = NaN; judged = new WeakMap(); noticed = { status: '', until: 0 }; probe = globalThis.SubtitleProbe.createProbe(); health = globalThis.SubtitleProbe.createHealth();
    tracks = []; selected = null; imported = null; source = 'Waiting for the episode subtitles'; session.use([]);
    video = undefined; lastScan = 0; clockOffset = null; drawn = ''; overlay.hide();
    resetLine();
  }
  const samePage = () => { if (page !== site.episodeKey()) { page = site.episodeKey(); newPage(); } };

  // How far the viewer got, for the cache's clean-up order (cache.js): every 30 s while playing, on
  // a pause and when leaving the video. The title's length: the track's own (stitched sites) or the element's,
  // whichever is plausible (not shorter than the subtitles, not 30 min longer: an element with ads
  // in it is longer), else the last line's end.
  // Also once on each pause: a tab closed afterwards may not get its last message out.
  let reportedAt = 0, reportedPause = false;
  function reportWatched(force = false) {
    const trackKey = session.cacheInfo?.trackKey, end = session.cues.at(-1)?.end || 0;
    const paused = !!video?.paused, due = paused ? !reportedPause : Date.now() - reportedAt >= 30000;
    if (!paused) reportedPause = false;
    if (!trackKey || !Number.isFinite(lastAt) || !(force || (video && due))) return;
    reportedAt = Date.now(); reportedPause = paused;
    const plausible = value => Number.isFinite(value) && value >= end && value <= end + 1800;
    const length = Math.min(...[selected?.duration, video?.duration].filter(plausible), Infinity);
    void send({ type: 'trackWatched', trackKey, kind: session.cacheInfo.kind, length: Number.isFinite(length) ? length : end, at: lastAt }).catch(() => {});
  }
  let restoringEpoch = '', clearing = false, judged = new WeakMap();
  async function restoreSavedTrack() {
    const epoch = session.epoch; restoringEpoch = epoch;
    session.busy = true; session.restoring = true;
    try {
      const result = await send({ type: 'restoreTrack', provider: settings.provider, target: settings.target,
        request: { session: location.origin + page, epoch, title: document.title, cues: session.cues } });
      if (epoch !== session.epoch) return;
      // Its kind is fixed here: when the page reports for the last time the address is the next one.
      session.sourceHash = result.sourceHash; session.cacheInfo = { ...result.info, kind: site.id === 'youtube' && location.pathname.startsWith('/shorts/') ? 'short' : 'video' }; session.apply(result.segments);
      session.episode = { status: session.complete ? 'done' : 'ready', cached: session.complete };
    } catch (error) {
      if (epoch !== session.epoch) return;
      restoringEpoch = '';
      // Cancelled or settings changed: tried again on the next tick. Only the database's own
      // problems ask the viewer to fix it there; anything else is shown as it is.
      if (globalThis.SubtitleSession.QUIET.includes(error.code)) return;
      session.error = error.message; session.errorCode = error.code || ''; session.needsUser = !!error.needsUser;
    } finally {
      // The first request goes as soon as the saved lines are known, not at the next tick.
      if (epoch === session.epoch) { session.busy = false; session.restoring = false; if (!session.error && restoringEpoch === epoch) setTimeout(tick, 0); }
    }
  }

  // ---- Drawing ----
  // While the video is held after a line (Pause after each line), that line stays on screen even
  // when the pause landed just past its end: a player stops a frame or two after it is asked to
  // (measured on Netflix 2026-12-06: 0.14 s late, past a line's end).
  const held = time => video?.paused && pausedAt && line.done && line.cue && time >= line.cue.start && time - line.cue.end < 1.5 ? line.cue : null;
  // Every line due now is shown, translated or not: a line whose translation has not arrived yet
  // (or will not: stopped on an error, original only) shows its English, never nothing, since the
  // player's own captions are hidden. A line stays up to HOLD s into a silence after it, so the
  // pair can be read to the end; the next line always replaces it. Held after a line: only that line.
  const HOLD = 1;
  const visible = time => { const cue = held(time); return cue ? [cue] : C.onScreen(session.cues, time, { linger: Math.max(HOLD, site.captionLinger) }); };
  // The player's clock is read every 150 ms (`tick`); drawn only then, a subtitle appeared up to
  // 150 ms after its time. Between two readings the title's time moves with the element's own, so
  // every frame checks with the last known offset whether another subtitle is due, and draws it
  // at once. It reads nothing from the player's page and never runs while the clock is unknown.
  // lastAt: the viewer's place when the clock was last known
  // (kept through ads; NaN until the title's clock is first known on this page).
  let clockOffset = null, drawn = '', lastAt = NaN, probe = globalThis.SubtitleProbe.createProbe(), health = globalThis.SubtitleProbe.createHealth();
  // Runs only while a title plays with its clock known (`framing`); tick() starts it again. A page
  // without a playing title (a home page, a paused episode) is never woken every frame.
  let framing = false;
  const framed = () => clockOffset !== null && !!video && !video.paused && !!settings?.enabled;
  function frame() {
    if (!chrome.runtime?.id || !framed()) { framing = false; return; }
    requestAnimationFrame(frame);
    samePage();
    if (ceded || clockOffset === null || !video || video.seeking || !settings?.enabled) return;
    const now = video.currentTime - clockOffset;
    if (Number.isFinite(now) && selected) lastAt = Math.max(0, now);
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
    // The rule is shared with another copy of the extension: one that stepped aside left it alone.
    if (nativeHidden === 'ceded') nativeHidden = document.getElementById('smart-subtitles-native-captions')?.textContent.replace(/\{.*$/, '') || '';
    const selector = settings?.enabled && selected && site.nativeCaptions || '';
    if (selector === nativeHidden) return;
    nativeHidden = selector;
    let style = document.getElementById('smart-subtitles-native-captions');
    if (!selector) { style?.remove(); return; }
    if (!style) { style = document.createElement('style'); style.id = 'smart-subtitles-native-captions'; (document.head || document.documentElement).append(style); }
    style.textContent = `${selector}{visibility:hidden!important}`;
  }
  // 'ok <stretches measured>' or the issues found (probe.js), for live checks.
  const healthLine = () => { const h = health.report(probe.summary()); return h.issues.join(' ') || `ok ${h.stretches}`; };
  function render() {
    if (ceded) { overlay.hide(); return; }
    hideNativeCaptions();
    const info = progressInfo(), cues = session.cues;
    overlay.describe({ version, site: site.id, source, cues: cues.length, translated: session.lines.size, quick: session.quick.size, quickNote: session.builtin?.quickNote || '', look: settings ? [settings.translationColor, settings.originalColor, settings.background, settings.blurTranslation ? 'blur' : '', settings.fontFamily !== 'standard' && settings.fontFamily, settings.fontWeight !== 'semibold' && settings.fontWeight, settings.textEdge !== 'shadow' && settings.textEdge].filter(Boolean).join(' ') : '', captions: capture?.nativeLoad ? `${capture.nativeLoad.attempts} ${capture.nativeLoad.last}`.trim() : '', failure: session.lastFailure ? JSON.stringify(session.lastFailure) : '', running: session.running, status: info.status, detail: info.detail, error: session.error, captured: tracks.length, captureError,
      complete: session.complete, health: healthLine(), timeOrigin: selected?.timeOrigin || 0, files: JSON.stringify(tracks.map(t => ({ name: t.name, language: t.language, count: t.cues.length, end: t.cues.at(-1)?.end, declared: t.declared }))) });
    // Self-checks (probe.js), before the return for ads: an ad must break the stretch being measured.
    if (video) health.sample({ media: video.currentTime, title: selected && !site.adBreak() ? site.subtitleTime(video, selected.timeOrigin || 0) : NaN, playing: !video.paused && !video.seeking, rate: video.playbackRate, length: titleSeconds(selected) });
    if (!settings?.enabled || !video || site.adBreak()) { clockOffset = null; overlay.hide(); return; }
    const videoStyle = getComputedStyle(video), bounds = video.getBoundingClientRect();
    const picture = videoStyle.objectPosition === '50% 50%' ? C.pictureRect(bounds, video.videoWidth, video.videoHeight, videoStyle.objectFit) : bounds;
    // A player may make the element larger than what it shows and crop it: only the part on screen counts.
    const clip = site.pictureClip(video)?.getBoundingClientRect(), rect = clip ? C.cropRect(picture, clip) : picture;
    const time = site.subtitleTime(video, selected?.timeOrigin || 0), known = Number.isFinite(time);
    // Whole seconds: written about once a second, not on every tick.
    overlay.describe({ clockPolicy: site.clockPolicy, subtitleTime: known ? Math.round(time) : '', at: Number.isFinite(lastAt) ? Math.round(lastAt) : '' });
    const active = known ? visible(time) : [];
    // For `frame`: the same clock between two readings of it, and what is drawn now.
    clockOffset = known ? video.currentTime - time : null; drawn = active.map(c => c.id).join();
    // The viewer's place, here too: Chrome stops animation frames (`frame`) for a window it does not
    // draw (covered, minimised), and translation would stop at its limit ahead of a frozen place.
    // Only once this title's subtitles are chosen: after a change of video in the page, the player's
    // element still reports the previous video's time for a moment.
    if (known && selected) lastAt = Math.max(0, time);
    if (known) followLine(time);
    overlay.position = settings.subtitleOffset;
    overlay.draw({ parent: site.overlayParent(), rect, size: settings.fontSize, lang: settings.target, source: sourceOf(), lift: site.controlsHeight(video, rect), ...lines(active),
      colors: { translation: settings.translationColor, original: settings.originalColor, background: settings.background }, type: { font: settings.fontFamily, weight: settings.fontWeight, edge: settings.textEdge }, veil: !!settings.blurTranslation,
      notice: Date.now() < flash.until ? flash.text : cues.length && site.awaitingClock(video) ? 'Move your pointer over the video or pause once to sync subtitles' : problemNotice(info) });
  }
  // The two lines for the cues on screen, each cue on a row of its own, as Show asks: both, the
  // translation only (with the English of a line not translated yet) or the original only. A
  // translation that is the English itself (a name, "OK") is shown once.
  // A translation of a cue with two or more speakers ("- Where?\n- Home.") that came back on one row
  // ("- ¿Dónde? - A casa.", as Google returns it) is split again at the same speakers, so the
  // translation shows the same parts as the original.
  const SPEAKER = /^(?:>>|[-‐–—])\s*\S/;
  function speakers(original, translation) {
    const count = original.split('\n').filter(line => SPEAKER.test(line.trim())).length;
    if (count < 2 || translation.includes('\n')) return translation;
    const parts = translation.trim().split(/\s+(?=(?:>>|[-‐–—])\s*\S)/);
    return parts.length === count && parts.every(part => SPEAKER.test(part)) ? parts.join('\n') : translation;
  }
  function lines(cues) {
    // The player's own subtitles turned off (Bilibili's 字幕 switch): no original line, the translation only.
    const show = display(), translated = [], original = [], noOriginal = site.nativeCaptionsOff();
    for (const cue of cues) {
      const translation = show === 'original' ? '' : speakers(cue.text, (session.lines.get(cue.id) || session.quick.get(cue.id))?.text || '');
      const same = translation && translation.replace(/\W+/g, '').toLowerCase() === cue.text.replace(/\W+/g, '').toLowerCase();
      if (translation && !same && !translated.includes(translation)) translated.push(translation);
      if (!noOriginal && (show !== 'translation' || !translation || same)) original.push(cue.text);
    }
    // A blank line between cues: each is a part of its own on the row (overlay.js rows()).
    return { translated: translated.join('\n\n'), original: original.join('\n\n') };
  }
  // ---- Playback speed ----
  // The viewer's speed (popup or keys) applies on the title while our subtitles are on: an ad plays
  // at normal speed, and with our subtitles off the player is left alone (put back to 1× if we had
  // changed it). A speed the viewer picks in the player's own controls (a rate change within 2 s of
  // their click or key) stands until they move ours; a player that puts the speed back on its own
  // (a new element, the end of an ad) gets ours again. A speed saved in another tab reaches this one
  // only while it is visible, so a video playing in the background does not change under the viewer.
  let speed = { video: null, set: 1, wanted: 1, theirs: false };
  const formatRate = rate => `${Number(rate.toFixed(2))}×`;
  const setRate = rate => { speed.set = rate; video.playbackRate = rate; };
  function applySpeed() {
    if (!video) return;
    if (speed.video !== video) speed = { video, set: 1, wanted: 1, theirs: false };
    const active = settings.enabled && !!selected && !site.adBreak();
    const wanted = active ? Math.max(0.5, Math.min(2, Number(settings.playbackRate) || 1)) : 1;
    if (wanted !== speed.wanted) { if (active && document.hidden) return; speed.theirs = false; }
    speed.wanted = wanted;
    if (!speed.theirs && video.playbackRate !== wanted && (active || speed.set !== 1)) setRate(wanted);
  }
  document.addEventListener('ratechange', e => {
    if (e.target === video && video.playbackRate !== speed.set && Date.now() - lastInput < 2000) { speed.theirs = true; speed.set = video.playbackRate; }
  }, true);
  // Applied at once from the player's actual speed (including one picked in its own controls), then
  // saved, in order. R (step null) goes back to normal speed.
  // While saves of ours are on their way, a speed we sent ourselves that comes back is older than the
  // video's; any other speed was set elsewhere since (the popup) and is taken.
  let speedSave = Promise.resolve(); const speedSending = [];
  function changeSpeed(step) {
    const playbackRate = step === null ? 1 : Math.max(0.5, Math.min(2, Math.round(video.playbackRate * 20 + step) / 20));
    speed.theirs = false; setRate(playbackRate); speed.wanted = playbackRate; settings = { ...settings, playbackRate };
    say(`Speed ${formatRate(playbackRate)}${step > 0 && playbackRate === 2 ? ' (fastest)' : step < 0 && playbackRate === 0.5 ? ' (slowest)' : ''}`);
    speedSending.push(playbackRate);
    speedSave = speedSave.then(() => send({ type: 'setPlaybackRate', playbackRate })).then(() => {}, error => say(error.message)).finally(() => { speedSending.shift(); });
  }
  // ---- Shadowing: one subtitle line at a time ----
  // `line` is the line being played: when it ends it plays again until it has played
  // `repeatLine` times (0: until the viewer moves on), then the video pauses if `pauseAfterLine`.
  // It stops a little before the line's end, so the line is still on screen while the viewer
  // repeats it. A, S and D on the video go to the previous line, this one again, the next one.
  // Lines that overlap count as one: the line being played stays current until it ends, even when
  // a shorter one starts inside it.
  // Only the title's own lines with a known clock: never during an ad or while the clock is unknown.
  // A player may start the video again right after our pause (its own state still says playing):
  // within a second of it and without the viewer touching anything, it is paused again, at most
  // three times. `shadowStats` is for the diagnostics.
  let line, lastTime, pausedAt, repauses, landing, lastInput = 0;
  const resetLine = () => { line = { cue: null, plays: 1, done: true }; lastTime = NaN; pausedAt = 0; repauses = 0; landing = null; };
  resetLine();
  const shadowStats = { ends: 0, pauses: 0, resumedByPlayer: 0, repeats: 0 };
  const STOP_EARLY = 0.1;
  const stopOf = cue => Math.max(cue.start, cue.end - STOP_EARLY);
  const pauseLine = () => { site.pause(video); pausedAt = Date.now(); repauses = 0; shadowStats.pauses++; };
  const lineAt = time => session.cues.findLast(c => c.start <= time + 0.02);
  function followLine(time) {
    const last = lastTime; lastTime = time;
    if (!video || video.paused || video.seeking || site.adBreak()) return;
    // A seek through the player (Netflix, Peacock) lands a while later: until it has (or 4 s have
    // passed), the old position plays on and counts for nothing, so a repeat is not counted twice.
    if (landing) { if (Math.abs(time - landing.at) > landing.within && Date.now() < landing.until) return; landing = null; }
    if (line.done && pausedAt && lastInput < pausedAt && Date.now() - pausedAt < 1000 && repauses < 3 && settings.pauseAfterLine) {
      repauses++; shadowStats.resumedByPlayer++; site.pause(video); return;
    }
    const { cue } = line, stop = cue && stopOf(cue);
    // Back to this line's beginning in the player's own controls: it counts again.
    if (cue && line.done && time >= cue.start - 0.05 && time < stop - 0.3) line = { cue, plays: 1, done: false };
    // Reached by playing, not by a seek that lands past it. In a hidden tab the time arrives about
    // four times a second (timeupdate), so the step allowed grows with the speed.
    if (cue && !line.done && last < stop && time >= stop && time - last < 1.5 * Math.max(1, video.playbackRate)) {
      const times = Number(settings.repeatLine) || 0; shadowStats.ends++;
      if (times === 0 || line.plays < times) { shadowStats.repeats++; playLine(cue, line.plays + 1); return; }
      line.done = true;
      if (settings.pauseAfterLine) pauseLine();
      return;
    }
    const playing = cue && !line.done && time >= cue.start - 0.05 && time < stop;
    const next = lineAt(time);
    if (next && next !== cue && !playing) { line = { cue: next, plays: 1, done: time >= stopOf(next) }; pausedAt = 0; }
  }
  function playLine(cue, plays = 1) {
    landing = { at: cue.start, within: Math.min(0.5, Math.max(0.05, (cue.end - cue.start - STOP_EARLY) / 2)), until: Date.now() + 4000 };
    site.seek(video, cue.start, cue.start + clockOffset);
    line = { cue, plays, done: false }; pausedAt = 0;
    if (video.paused) site.play(video)?.catch(() => {});
  }
  // A hidden tab runs no animation frames and its timers about once a second; the element's own
  // time updates still arrive, so a line's end is still noticed there.
  document.addEventListener('timeupdate', e => {
    if (document.hidden && e.target === video && clockOffset !== null && settings?.enabled) followLine(video.currentTime - clockOffset);
  }, true);
  // Keys on the video, by the letter printed on the key (A is A on any layout), or by the key's place
  // when it types no Latin letter (another script, an input method). A previous line, S this line
  // again, D next line, P pause after each line on or off; − slower, + faster, R normal speed.
  // With the pause on: Backspace plays the previous line, and right after a line Space or Enter
  // plays the next one (in the middle of a line they stay the player's). Only while our subtitles are on the
  // title (never during an ad), and never while typing or on a focused button or link.
  const LETTERS = { a: 'previous', s: 'again', d: 'next', p: 'pause', r: 'normalSpeed', h: 'reveal' };
  const PLACES = { KeyA: 'previous', KeyS: 'again', KeyD: 'next', KeyP: 'pause', KeyR: 'normalSpeed', KeyH: 'reveal', Minus: 'slower', NumpadSubtract: 'slower', Equal: 'faster', NumpadAdd: 'faster' };
  const LINE_KEYS = { Space: 1, Enter: 1, NumpadEnter: 1, Backspace: -1 };
  function keyAction(e) {
    if (e.key === '-' && !e.shiftKey) return 'slower';
    if (e.key === '+' || (e.key === '=' && !e.shiftKey)) return 'faster';
    if (/^[a-z]$/i.test(e.key)) return e.shiftKey ? undefined : LETTERS[e.key.toLowerCase()];
    if (e.key === 'Process' || e.key === 'Unidentified' || (e.key?.length === 1 && /\p{L}/u.test(e.key))) return e.shiftKey && e.code !== 'Equal' ? undefined : PLACES[e.code];
  }
  const typing = t => t?.isContentEditable || /^(TEXTAREA|SELECT)$/.test(t?.tagName) || (t?.tagName === 'INPUT' && !/^(checkbox|radio|range|button|submit|reset|color|file|image)$/i.test(t.type));
  const control = t => !!t?.closest?.('button, a[href], [role=button], [role=link], [role=menuitem], [role=menuitemradio], [role=option], [role=tab], [role=checkbox], [role=slider]');
  let flash = { text: '', until: 0 };
  const say = text => { flash = { text, until: Date.now() + Math.max(2000, text.length * 70) }; render(); };
  const take = e => { e.preventDefault(); e.stopImmediatePropagation(); };
  function onKey(e) {
    // Keys belong to the copy that shows the subtitles (rivalCopy): never two speed steps for one press.
    if (ceded || e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.composedPath()[0];
    if (typing(target) || !settings?.enabled || !video || !selected || site.adBreak()) return;
    const action = keyAction(e), lineKey = settings.pauseAfterLine && !e.shiftKey && !control(target) ? LINE_KEYS[e.code] : undefined;
    if (!action && lineKey === undefined) return;
    // H only while the translation is blurred (Settings → Subtitles → Hide the translation); otherwise it stays the page's.
    if (action === 'reveal') { if (!settings.blurTranslation || display() === 'original') return; take(e); const shown = overlay.toggleShown(); if (shown !== null) say(shown ? 'Translation shown' : 'Translation blurred'); return; }
    if (action === 'slower' || action === 'faster' || action === 'normalSpeed') { take(e); changeSpeed(action === 'normalSpeed' ? null : action === 'slower' ? -1 : 1); return; }
    if (action === 'pause') {
      take(e);
      const on = !settings.pauseAfterLine;
      send({ type: 'setPauseAfterLine', on }).then(next => { settings = forSite(next); say(`Pause after each line: ${on ? 'on' : 'off'}`); }, error => say(error.message));
      return;
    }
    if (clockOffset === null || !session.cues.length) { if (action) { take(e); say('Subtitles are syncing with the video; try again in a moment'); } return; }
    const time = video.currentTime - clockOffset, cues = session.cues;
    // The line the viewer is on: the one a key just went to (while the player is still getting
    // there), the one just played (paused after it, or in the gap after it), otherwise the last one
    // that has started.
    const here = landing && line.cue ? line.cue : line.cue && time >= line.cue.start - 0.05 && time <= line.cue.end + 0.5 ? line.cue : lineAt(time);
    // Right after a line: paused at its end, not after seeking back into it.
    const afterLine = video.paused && line.done && here === line.cue && !!here && time >= stopOf(here) - 0.3;
    // Backspace goes back whenever the pause is on; Space and Enter go on only right after a line.
    const step = action === 'previous' ? -1 : action === 'again' ? 0 : action === 'next' ? 1 : lineKey < 0 || afterLine ? lineKey : undefined;
    if (step === undefined) return;
    take(e);
    const cue = !here ? (step === 1 ? cues[0] : null) : step === 0 ? here
      : step < 0 ? cues.findLast(c => c.start < here.start - 0.05) : cues.find(c => c.start > here.start + 0.05);
    if (!cue) { say(step < 0 ? 'This is the first line' : 'This is the last line'); return; }
    playLine(cue);
    say(`${step < 0 ? 'Previous line' : step === 0 ? 'Again' : 'Next line'} · ${(cues.indexOf(cue) + 1).toLocaleString()} of ${cues.length.toLocaleString()}`);
  }
  let loadingSettings = false, nextSettingsAttempt = 0;
  async function loadSettings() {
    if (loadingSettings || Date.now() < nextSettingsAttempt) return;
    loadingSettings = true;
    try {
      settings = forSite(await send({ type: 'settings' })); session.configure(settings); session.error = ''; tick();
      toCapture('active', { enabled: settings.enabled && !ceded });
      toCapture('replay');
    } catch (e) { session.error = e.message; nextSettingsAttempt = Date.now() + 2000; }
    finally { loadingSettings = false; }
  }
  // Two copies of the extension on one page (a store install beside a development build, seen
  // 2026-12-14 and 2026-12-25): both drew every line, and both paid for its translation. The newer
  // version shows the subtitles (the same version: the smaller extension id); the other steps aside,
  // translates nothing and leaves the player's captions to it. A copy from before 1.14.9 does not
  // know this and keeps drawing: the popup asks to turn one off.
  const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
  function rivalCopy() {
    for (const other of document.querySelectorAll('[id="smart-subtitles"][data-version]')) {
      const id = other.dataset.runtime, v = other.dataset.version;
      if (id === chrome.runtime.id || (!id && v === version)) continue;
      if (newer(v, version) || (v === version && id < chrome.runtime.id)) return v;
    }
    return '';
  }
  function tick() {
    // The extension was reloaded or updated: this script can no longer reach it and a new one
    // takes over. Leave nothing behind that would draw stale lines beside the new overlay.
    if (!chrome.runtime?.id) { clearInterval(timer); overlay.remove(); document.getElementById('smart-subtitles-native-captions')?.remove(); return; }
    overlay.describe({ version, runtime: chrome.runtime.id });
    const rival = rivalCopy();
    if (rival !== ceded) {
      ceded = rival;
      if (rival) { session.reset(); overlay.hide(); nativeHidden = 'ceded'; }
      if (settings) toCapture('active', { enabled: !rival && settings.enabled });
    }
    if (ceded) { overlay.describe({ status: progressInfo().status }); return; }
    if (!settings) { void loadSettings(); return; }
    samePage();
    if (Date.now() - lastScan > 750) {
      lastScan = Date.now();
      samePage();
      const nextVideo = site.contentVideo();
      // Player elements disappear briefly during startup and ad transitions.
      // Keep this title's captures and downloads; only a route change resets them.
      if (!video && nextVideo) toCapture('resume');
      // Another element (Hulu replaces it): the line being played belonged to the old one.
      if (video && nextVideo && nextVideo !== video) resetLine();
      video = nextVideo; if (video) videoSeenAt = Date.now(); if (video && settings.enabled) acquire();
      // No video yet (a Shorts swipe leaves none for a moment): look again at the next tick, not in 750 ms. Live
      // 2026-12-13: the captions arrived at 0.55 s and waited for this scan until 1.0–1.3 s.
      if (!video) lastScan = Date.now() - 750;
      if (video && !contentStarted && !site.adBreak() && !video.paused && video.currentTime > 0.5) contentStarted = Date.now();
    }
    applySpeed(); render();
    if (!framing && framed() && typeof requestAnimationFrame === 'function') { framing = true; requestAnimationFrame(frame); }
    // After render: it reads the place this tick, so a pause reports where the viewer stopped.
    reportWatched();
    // Translation starts where the viewer is and goes on during ads.
    // Original only: nothing is translated (nor paid for) until the translation is shown again.
    if (settings.enabled && display() !== 'original' && video && selected && !session.error && !clearing) {
      if (restoringEpoch !== session.epoch) void restoreSavedTrack();
      // A paid translator's 10 minutes count from where the viewer is, not from the furthest point
      // seen: after a jump to the end and back, it does not pay for everything in between.
      else if (!session.restoring) void session.run({ session: location.origin + page, title: document.title, position: lastAt, at: lastAt, linger: Math.max(HOLD, site.captionLinger) });
    }
  }

  // ---- What the page and its clock currently are, for a report. No subtitle text, no addresses. ----
  function snapshot() {
    const time = video ? site.subtitleTime(video, selected?.timeOrigin || 0) : NaN;
    return { version, at: new Date().toISOString(), site: site.id, watchPage: site.isWatchPage(), settings: settings && { enabled: settings.enabled, target: settings.target, provider: settings.provider, playbackRate: settings.playbackRate, pauseAfterLine: settings.pauseAfterLine, repeatLine: settings.repeatLine },
      video: video ? { id: video.id, currentTime: video.currentTime, duration: video.duration, paused: video.paused, playbackRate: video.playbackRate, seeking: video.seeking, readyState: video.readyState, width: Math.round(video.getBoundingClientRect().width) } : null,
      ad: site.adBreak(), line: { ...shadowStats, current: line.cue && { start: line.cue.start, end: line.cue.end, plays: line.plays, done: line.done } }, clock: { policy: site.clockPolicy, subtitleTime: Number.isFinite(time) ? time : null, awaitingViewer: video ? site.awaitingClock(video) : false, ...(video ? site.clockState(video) : {}) },
      tracks: T.describe(tracks, titleSeconds, selected, siteSource()), source,
      translation: { lines: session.cues.length, held: session.lines.size, complete: session.complete, working: session.busy, service: session.episode?.status || null, error: session.error, interrupted: session.interrupted, attempts: session.attempts, awaiting: session.awaiting, needsUser: session.needsUser, lastFailure: session.lastFailure },
      capture: { ...capture, error: captureError }, cache: session.cacheInfo, popup: progressInfo(),
      // The player's own captions against the file's times, in seconds; empty unless they are turned on.
      playerCaptions: probe.summary(), health: health.report(probe.summary()) };
  }

  chrome.runtime.onMessage.addListener((m, sender, respond) => {
    if (m.type === 'settingsChanged') {
      settings = forSite(speedSending.includes(m.settings.playbackRate) ? { ...m.settings, playbackRate: settings.playbackRate } : m.settings); session.configure(settings);
      toCapture('active', { enabled: settings.enabled && !ceded });
      // Another language or translator has its own record; a finished setup can try again.
      if (m.resetTranslations) session.reset();
      applySpeed(); render(); respond({ ok: true });
    } else if (m.type === 'diagnostics') {
      const info = progressInfo();
      // tone: done, working, error or waiting; the popup draws the progress from these fields.
      const tone = info.final ? 'waiting' : session.complete ? 'done' : session.awaiting ? 'waiting' : session.error ? 'error' : session.busy || session.interrupted || selected ? 'working' : info.action ? 'error' : 'waiting';
      respond({ version, video: !!video, source, total: session.cues.length, translated: session.translated, complete: session.complete, provider: settings?.provider, busy: session.busy, ...info, tone,
        cached: !!session.episode?.cached, usage: session.episode?.usage || null, error: session.error, captureError,
        spent: session.spent?.video ?? session.cacheInfo?.spent ?? 0,
        files: tracks.map(t => ({ name: t.name, language: t.language, cues: t.cues.length })) });
    } else if (m.type === 'exportSubtitles') {
      if (sender.id !== chrome.runtime.id || sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL('popup.html')) return;
      samePage();
      const answer = () => respond({ title: document.title, target: settings?.target || '', cues: session.cues.map(cue => ({
        start: cue.start, end: cue.end, text: cue.text, translation: session.lines.get(cue.id)?.text || '',
      })) });
      if (session.cues.length || !siteOff()) { answer(); return; }
      // A site turned off in Settings → Sites (owner, 2026-12-16: "download subtitles 也要生效"): its subtitles are read
      // once for the download, never translated or shown, and reading stops again after.
      void readForDownload().then(answer, error => respond({ error: error.message }));
      return true;
    } else if (m.type === 'clearVideo') {
      if (sender.id !== chrome.runtime.id || sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL('popup.html')) return;
      samePage();
      if (!session.cues.length || clearing) { respond({ ok: false, error: clearing ? 'Already clearing.' : 'No subtitles on this video yet.' }); return; }
      // Stop the queue first so no batch in flight is saved after the clear; then start again where the viewer is.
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
      if (['waiting', 'ready', 'noEnglish', 'unavailable', 'live', 'login', 'noSubtitles'].includes(data.state)) capture.state = data.state;
      if (data.state === 'unavailable') capture.captionResponse = {
        reason: ['empty_response', 'invalid_caption_format'].includes(data.detail?.reason) ? data.detail.reason : 'unknown',
        bytes: Math.max(0, Math.min(5_000_000, Number(data.detail?.bytes) || 0)),
        observedRequests: Math.max(0, Math.min(4, Number(data.detail?.observedRequests) || 0)),
      };
      capture.nativeCC = typeof data.detail?.nativeCC === 'boolean' ? data.detail.nativeCC : null;
      capture.nativeLoad = { attempted: data.detail?.nativeLoad?.attempted === true,
        originalCC: typeof data.detail?.nativeLoad?.originalCC === 'boolean' ? data.detail.nativeLoad.originalCC : null,
        active: data.detail?.nativeLoad?.active === true, pending: data.detail?.nativeLoad?.pending === true,
        attempts: Math.max(0, Math.min(9, Number(data.detail?.nativeLoad?.attempts) || 0)),
        last: typeof data.detail?.nativeLoad?.last === 'string' ? data.detail.nativeLoad.last.slice(0, 40) : '' };
      capture.selectedLanguage = typeof data.detail?.selectedLanguage === 'string' && /^[a-z]{2,3}(?:[-_][a-z0-9]{2,8})*$/i.test(data.detail.selectedLanguage) ? data.detail.selectedLanguage.slice(0, 32) : '';
    } else if (data.type === 'smart-subtitles-progress') {
      samePage();
      for (const key of ['metadata', 'manifests', 'found', 'pending', 'received']) capture[key] = Math.max(0, Math.min(40000, Number(data[key]) || 0));
    } else if (data.type === 'smart-subtitles-capture-error') captureError = String(data.error).slice(0, 200);
    else if (data.type === 'smart-subtitles-captured' && typeof data.text === 'string' && data.text.length <= 5_000_000) {
      samePage();
      const fingerprint = C.hash(data.text); if (tracks.some(t => t.fingerprint === fingerprint)) return;
      try {
        tracks.push(T.parse(data.text, data, parseXml)); trackAt = Date.now();
        // Keep the list short without losing what the player declared: observed files go first.
        if (tracks.length > 12) tracks.splice(Math.max(0, tracks.findIndex(t => !t.declared)), 1);
        captureError = '';
        // Chosen at once, not at the next scan (up to 750 ms): until then the status would judge the
        // new track as not matching the video, and translation would wait. Its saved lines are looked
        // up at once too, not at the next tick (up to 150 ms; owner 2026-12-13: Shorts latency).
        // Without a video yet, the scan in tick() looks for it now and chooses the track.
        if (settings?.enabled) { if (video) acquire(); else lastScan = 0; tick(); }
      } catch (error) { captureError = error.message; }
    }
  });
  window.addEventListener('smart-subtitles-builtin-ready', () => { session.retry(); tick(); });
  document.addEventListener('fullscreenchange', render);
  window.addEventListener('keydown', onKey, true);
  for (const type of ['keydown', 'pointerdown']) window.addEventListener(type, e => {
    if (!e.isTrusted) return;
    lastInput = Date.now();
    if (settings?.enabled && display() !== 'original') void session.builtin?.unlock(settings.target, sourceOf());
  }, true);
  window.addEventListener('pagehide', () => { reportWatched(true); session.cancel(); });
  // Stopped after its retries by something that passes (no connection, a server error): it goes on
  // by itself when the connection is back or the viewer seeks, without Retry. What only the
  // viewer can fix (a key, a sign-in, a quota) still waits for them.
  const resume = () => { if (session.error && !session.needsUser) { session.retry(); tick(); } };
  window.addEventListener('online', resume);
  document.addEventListener('seeked', e => { if (e.target === video) resume(); }, true);
  void loadSettings();
  const timer = setInterval(tick, 150);
  // Mark ready only after initialization succeeds, so a failed attach can retry.
  globalThis.__smartSubtitles = true;
})();
