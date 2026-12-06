// Netflix, in the page's own world. Measured on 2026-12-06 in desktop Chrome (cadmium player
// 6.x, ad-supported plan):
//
// - The playback manifest arrives MSL-encrypted (/msl/playapi/cadmium/licensedmanifest) and the
//   player decrypts it and reads it with JSON.parse: { result: { movieId, duration, textTracks } }.
//   Each text track has { language, rawTrackType, isForcedNarrative, isNoneTrack, downloadables:
//   { 'imsc1.1' | 'dfxp-ls-sdh' | 'simplesdh' | 'nflx-cmisc': { urls: [{ url }] } } }. Only some
//   tracks are "hydrated" (have downloadables): the viewer's languages and the title's own.
//   The files are TTML (tickRate 10 000 000) on https://<server>.nflxvideo.net/?o=…, readable
//   from the page without cookies.
// - The episode's time is the player's getSegmentTime() (ms), the time the subtitle files use.
//   The <video>'s currentTime also counts the ads played so far and starts again after some
//   seeks, so it is never the episode's time. getCurrentTime() is the <video>'s time as the player
//   knows it; getCurrentTime() - getSegmentTime() is constant between two ads or seeks.
// - Ads play in the same <video>; adManager.adPresenting._value is true during them (the
//   segment time stands still) together with [data-uia="ads-info-text"] on screen.
// - Setting video.currentTime from a page breaks Netflix's playback (a well-known player error);
//   seeking goes through the player's seek(ms) on the episode's time.
//
// So this file (1) reads the manifests the player parses, never changing them or its requests,
// and names the English TTML files for the title on screen; (2) posts the player's clock to the
// content script (players/netflix.js) a few times a second while subtitles are on; and (3) seeks
// for it. It never selects or changes the viewer's own subtitle choice.
(function (scope) {
  const PROFILES = ['imsc1.1', 'dfxp-ls-sdh', 'simplesdh'];
  const CDN = /^https:\/\/[\w.-]+\.nflxvideo\.net\/\?o=/i;
  const manifests = new Map();   // movieId -> { at, duration, tracks: [{ url, language, forced, kind, name }] }
  const files = new Map();       // url -> { movie, language, forced, name }
  let api = null, timer = 0;
  const remember = (map, key, value) => { map.delete(key); map.set(key, value); if (map.size > 24) map.delete(map.keys().next().value); };
  const english = language => /^en(?:[-_]|$)/i.test(language || '');
  const movieOf = page => /^\d+$/.test(page || '') ? Number(page) : NaN;

  // A manifest the player has just parsed, if it is one. Cheap for everything else.
  function manifest(value) {
    const result = value?.result;
    if (!result || !Array.isArray(result.textTracks) || !Number.isFinite(result.movieId)) return false;
    if (result.isAd === true) return true;
    const tracks = [];
    for (const track of result.textTracks.slice(0, 200)) {
      if (!track || track.isNoneTrack || track.type !== 'timedtext' && track.type !== undefined) continue;
      const profile = PROFILES.find(name => track.downloadables?.[name]?.urls?.length);
      if (!profile) continue;
      const url = track.downloadables[profile].urls.map(u => u?.url).find(u => typeof u === 'string' && CDN.test(u));
      if (!url) continue;
      const kind = String(track.rawTrackType || '').toLowerCase();
      const entry = { url, language: String(track.language || ''), forced: track.isForcedNarrative === true, kind,
        name: `${track.languageDescription || track.language || 'Subtitles'}${kind === 'closedcaptions' ? ' (CC)' : ''}${track.isForcedNarrative ? ' (forced)' : ''}`.slice(0, 80) };
      tracks.push(entry);
      remember(files, url, { movie: result.movieId, ...entry });
    }
    const known = manifests.get(result.movieId);
    // A later, partly hydrated manifest of the same title must not hide files found before.
    const merged = known ? [...known.tracks.filter(t => !tracks.some(n => n.url === t.url)), ...tracks] : tracks;
    remember(manifests, result.movieId, { at: Date.now(), duration: Number(result.duration) / 1000 || 0, tracks: merged });
    if (api) request(api);
    return true;
  }
  // Observe JSON.parse: the decrypted manifest never travels as a response of its own.
  const parse = JSON.parse;
  function observedParse(...args) {
    const value = Reflect.apply(parse, this, args);
    if (typeof args[0] === 'string' && args[0].length > 2000 && value && typeof value === 'object') { try { manifest(value); } catch { /* never interfere */ } }
    return value;
  }

  // The English files for the title on screen: full subtitles, closed captions too (the track
  // choice prefers the fullest English track that covers the title), never forced narratives.
  function request(context) {
    const page = context.here(), movie = movieOf(page), found = manifests.get(movie);
    if (!found) return false;
    for (const track of found.tracks) if (english(track.language) && !track.forced) void context.fetchSubtitle(track.url, page, track.language, true, true);
    return true;
  }
  // Without a manifest (the extension was installed or reloaded after the title started), the
  // player's own subtitle requests for this title are read again from the browser's resource
  // timing list: exact URLs it already used, nothing generated. Only requests after the later of
  // the last move to another title and the last manifest request count, so a file of a title
  // watched before is never taken for this one; the track choice still checks it covers the title.
  let navigatedAt = 0;
  function replayResources(context) {
    const entries = performance.getEntriesByType?.('resource') || [];
    const lastManifest = entries.findLast(e => /\/playapi\/cadmium\/(?:licensed)?manifest\//.test(e.name))?.startTime || 0;
    const since = Math.max(navigatedAt, lastManifest), page = context.here();
    let count = 0;
    for (const entry of entries.slice(-400)) {
      if (count >= 6 || entry.startTime < since || entry.initiatorType !== 'xmlhttprequest' || !CDN.test(entry.name)) continue;
      const size = entry.decodedBodySize || entry.transferSize || 0;
      if (size && (size < 400 || size > 3_000_000)) continue;
      count++; void context.fetchSubtitle(entry.name, page, '', true, false);
    }
  }

  // ---- The player ----
  function player() {
    try {
      const videoPlayer = scope.netflix?.appContext?.state?.playerApp?.getAPI?.()?.videoPlayer;
      const ids = videoPlayer?.getAllPlayerSessionIds?.() || [];
      const id = [...ids].reverse().find(i => /^watch/.test(i)) || ids.at(-1);
      return id ? videoPlayer.getVideoPlayerBySessionId(id) : null;
    } catch { return null; }
  }
  function adPlaying(p) {
    try { const presenting = p.getAdManager?.()?.adPresenting; if (typeof presenting?._value === 'boolean') return presenting._value; } catch { /* older player */ }
    return !!document.querySelector('[data-uia="ads-info-text"]');
  }
  // The clock, for players/netflix.js: `offset` is the <video>'s time minus the episode's.
  // At the start of an ad the episode's time stands still a moment before adPresenting turns true
  // (measured: up to half a second), so a still episode time under a moving <video> counts as one.
  let last = null;
  function clock() {
    if (!api?.active() || !globalThis.SubtitleSites.watching(location.href)) return;
    const p = player(); if (!p) return;
    try {
      const segment = p.getSegmentTime(), media = p.getCurrentTime(), duration = p.getDuration(), video = document.querySelector('video')?.currentTime;
      if (!Number.isFinite(segment) || !Number.isFinite(media)) return;
      // Both in ms, both the player's own: they move together except while an ad plays.
      const still = !!last && media - last.media > 150 && segment - last.segment < 20;
      last = { segment, media };
      window.postMessage({ type: 'smart-subtitles-netflix-clock', page: api.here(), at: performance.now(), movie: p.getMovieId?.(),
        segment: segment / 1000, offset: (media - segment) / 1000, video, ad: adPlaying(p) || still, duration: Number.isFinite(duration) ? duration / 1000 : 0 }, location.origin);
    } catch { /* the player is being replaced */ }
  }
  // Hooks into the page, on Netflix only: the manifests it parses, its moves between titles, and
  // seek requests from the content script.
  function install() {
    if (JSON.parse !== observedParse) {
      try { Object.defineProperty(JSON, 'parse', { value: observedParse, writable: true, configurable: true }); } catch { /* frozen: the resource fallback remains */ }
    }
    for (const method of ['pushState', 'replaceState']) {
      const original = history[method];
      history[method] = function (...args) {
        const before = globalThis.SubtitleSites.pageKey(location.href), result = Reflect.apply(original, this, args);
        if (globalThis.SubtitleSites.pageKey(location.href) !== before) navigatedAt = performance.now();
        return result;
      };
    }
    window.addEventListener('popstate', () => { navigatedAt = performance.now(); });
    window.addEventListener('message', event => {
      if (event.source !== window || event.origin !== location.origin || event.data?.type !== 'smart-subtitles-netflix-seek') return;
      const { page, time } = event.data;
      if (!api || page !== api.here() || !Number.isFinite(time) || time < 0) return;
      try { player()?.seek(Math.round(time * 1000)); } catch { /* the player reports its own errors */ }
    });
  }

  const adapter = {
    metadata(data) { try { manifest(data); } catch { /* not a manifest */ } return true; },
    scan(context) {
      api = context;
      if (!timer && context.active()) timer = setInterval(clock, 200);
      if (!globalThis.SubtitleSites.watching(location.href)) return;
      if (!request(context)) replayResources(context);
    },
    allowFetch: url => CDN.test(url),
    // Subtitles off or the page closing: the clock stops; manifests are still noted, for when they come back on.
    stop() { clearInterval(timer); timer = 0; },
    retry() {},
    // Only TTML, only for the title on screen; a file the manifest lists for another title
    // (the next episode is prepared before it starts) or as forced narrative is refused.
    normalize(url, text, page) {
      if (!/^\s*(?:<\?xml[^>]*>\s*)?<(?:\w+:)?tt[\s>]/i.test(text)) return null;
      const known = files.get(url), movie = movieOf(page);
      if (known && (known.movie !== movie || known.forced)) return null;
      if (!known && manifests.get(movie)?.tracks.some(t => english(t.language) && !t.forced)) return null;
      const language = known?.language || /\bxml:lang="([^"]{2,20})"/.exec(text)?.[1] || '';
      return { text, language, duration: 0, declared: true, name: known?.name || 'Netflix subtitles' };
    },
  };
  if (scope.location && globalThis.SubtitleSites.identify(location.href) === 'netflix') install();
  (scope.SubtitleCaptureAdapters ||= {}).netflix = adapter;
  scope.SubtitleNetflixCapture = { manifest, files, manifests };
})(globalThis);
