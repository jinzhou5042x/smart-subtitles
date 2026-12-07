// Peacock, in the page's own world. Measured on 2026-12-06 in desktop Chrome (an ad-supported
// account; kids titles play without ads):
//
// - Playback loads a DASH manifest stitched with ads on the server (AWS MediaTailor:
//   https://<cdn>.peacocktv.com/pck-vod/…/v1/dash/…/master_cmaf.mpd). Ads are periods of their own
//   (id "<break>_<n>", their own /atp/ BaseURL, no subtitles); the episode is the other periods, each
//   with an English text/vtt AdaptationSet whose SegmentTemplate's presentationTimeOffset is where
//   that part starts in the episode. Its WebVTT segments (subtitles/english/seg-N.vtt) carry episode
//   times and are readable from the page; capture.js joins them across periods into one file.
//   The origin manifest without ads (/dai/…) is loaded too; it is not the player's timeline.
// - The <video>'s currentTime is the stitched timeline, ads included (an ad ending at 30.07 s in the
//   manifest ended at 30.09 s on the element). Peacock's own clock shows the episode's time.
// - Setting video.currentTime moves the picture but not Peacock's player state (its clock, ad
//   tracking). Its session controller (React props of [data-testid="video-component"]) seeks on
//   the episode's time: seek(120) showed 0:02:03 on Peacock's clock. A seek past an ad break that
//   has not played lands at the start of that break and plays it.
// - During an ad, [data-testid="overlay"] has an adBreakActive-* class.
//
// So this file (1) posts the episode's periods on the stitched timeline to players/peacock.js,
// which turns the element's time into the episode's and knows where the ads are; (2) seeks through
// Peacock's controller; (3) keeps single segments the player loads itself (when its own subtitles
// are on) out of the track choice. It never changes the player's requests or subtitle choice.
(function (scope) {
  const SEGMENT = /\/seg-\d+\.(?:web)?vtt(?:[?#]|$)/i;
  const STITCHED = /\/v1\/dash\/[^?#]*\.mpd(?:[?#]|$)/i;
  const timelines = new Map(); // page -> { periods: [{ start, end, offset }], duration }
  let api = null, timer = 0, navigatedAt = 0;
  const remember = (key, value) => { timelines.delete(key); timelines.set(key, value); if (timelines.size > 12) timelines.delete(timelines.keys().next().value); };
  const isoSeconds = value => { const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/.exec(value || ''); return m ? (+(m[1] || 0)) * 86400 + (+(m[2] || 0)) * 3600 + (+(m[3] || 0)) * 60 + (+(m[4] || 0)) : NaN; };
  const own = (node, tag) => [...node.children].filter(child => child.localName === tag);

  // The episode's parts on the stitched timeline: { start, end } on the <video>, `offset` where the
  // part starts in the episode. A period with a subtitle track is the episode; one without is an ad.
  function timeline(xml) {
    const mpd = xml.documentElement, periods = own(mpd, 'Period');
    if (!periods.length || periods.length > 400) return null;
    const total = isoSeconds(mpd.getAttribute('mediaPresentationDuration'));
    const parts = []; let at = 0, episode = 0;
    periods.forEach((period, i) => {
      const start = Number.isFinite(isoSeconds(period.getAttribute('start'))) ? isoSeconds(period.getAttribute('start')) : at;
      const next = periods[i + 1] && isoSeconds(periods[i + 1].getAttribute('start'));
      const length = Number.isFinite(isoSeconds(period.getAttribute('duration'))) ? isoSeconds(period.getAttribute('duration')) : Number.isFinite(next) ? next - start : total - start;
      at = start + length;
      const text = own(period, 'AdaptationSet').find(set => /text\/vtt/i.test(set.getAttribute('mimeType') || own(set, 'Representation')[0]?.getAttribute('mimeType') || ''));
      if (!text) return;
      const template = own(text, 'SegmentTemplate')[0] || own(own(text, 'Representation')[0] || text, 'SegmentTemplate')[0];
      const pto = Number(template?.getAttribute('presentationTimeOffset')), scale = Number(template?.getAttribute('timescale')) || 1;
      const offset = Number.isFinite(pto) ? pto / scale : episode;
      parts.push({ start, end: start + length, offset });
      episode = offset + length;
    });
    return parts.length && parts.every(p => [p.start, p.end, p.offset].every(Number.isFinite)) ? { periods: parts, duration: episode } : null;
  }
  function post() {
    if (!api?.active() || !globalThis.SubtitleSites.watching(location.href)) return;
    const page = api.here(), found = timelines.get(page);
    if (found) window.postMessage({ type: 'smart-subtitles-peacock-timeline', page, ...found }, location.origin);
  }

  // Peacock's session controller, from the React props above its video component.
  function controller() {
    try {
      const element = document.querySelector('[data-testid="video-component"]');
      const key = element && Object.keys(element).find(k => k.startsWith('__reactFiber'));
      const seen = new Set();
      const look = (value, depth) => {
        if (!value || typeof value !== 'object' || depth > 4 || seen.has(value)) return null;
        seen.add(value);
        if (typeof value.sessionController?.seek === 'function') return value.sessionController;
        for (const item of Array.isArray(value) ? value : [value.children, value.props].filter(Boolean)) { const found = look(item, depth + 1); if (found) return found; }
        return null;
      };
      for (let fiber = key && element[key], i = 0; fiber && i < 20; fiber = fiber.return, i++) { const found = look(fiber.memoizedProps, 0); if (found) return found; }
    } catch { /* the player is being replaced */ }
    return null;
  }

  // Without a manifest seen (the extension was loaded after playback started), the player's own
  // manifest request is read again from the browser's resource list: the exact URL it used.
  function replayManifest(context) {
    if (timelines.has(context.here())) return;
    const entry = (performance.getEntriesByType?.('resource') || []).findLast(e => e.startTime >= navigatedAt && STITCHED.test(e.name));
    if (entry) void context.manifest(entry.name, context.here());
  }

  function install() {
    // Room for the player's manifest among the page's many images, for replayManifest.
    try { performance.setResourceTimingBufferSize?.(2000); } catch { /* not supported */ }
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
      if (event.source !== window || event.origin !== location.origin) return;
      const data = event.data;
      if (data?.type === 'smart-subtitles-peacock-hello') { post(); return; }
      if (data?.type !== 'smart-subtitles-peacock-seek') return;
      if (!api || data.page !== api.here() || !Number.isFinite(data.time) || data.time < 0) return;
      try { controller()?.seek(data.time); } catch { /* the player reports its own errors */ }
    });
  }

  const adapter = {
    metadata() { return false; },
    // The stitched manifest gives the timeline; the origin one (no ads, its own paths) is left alone.
    manifest(xml, url, page) {
      if (/\/dai\//.test(new URL(url).pathname)) return true;
      const found = timeline(xml);
      if (found) { remember(page, found); post(); }
      return false;
    },
    scan(context) {
      api = context;
      if (!timer && context.active()) timer = setInterval(post, 1000);
      if (globalThis.SubtitleSites.watching(location.href)) replayManifest(context);
    },
    allowFetch: url => { try { return /(?:^|\.)peacocktv\.com$/.test(new URL(url).hostname); } catch { return false; } },
    stop() { clearInterval(timer); timer = 0; },
    retry() {},
    // The joined track only: a single segment the player loaded is part of the episode.
    normalize(url, text, page) {
      if (SEGMENT.test(url) || !/^﻿?WEBVTT/.test(text)) return null;
      return { text, language: 'en', duration: timelines.get(page)?.duration || 0, declared: true, name: '' };
    },
  };
  if (scope.location && globalThis.SubtitleSites.identify(location.href) === 'peacock') install();
  (scope.SubtitleCaptureAdapters ||= {}).peacock = adapter;
  scope.SubtitlePeacockCapture = { timeline };
})(globalThis);
