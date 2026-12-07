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
  let api = null;

  // The episode's parts on the stream's timeline: the periods with a WebVTT text set, each starting
  // in the episode where its presentationTimeOffset says (or where the previous part ended).
  function timeline(xml, { dash }) {
    const parts = []; let episode = 0;
    for (const { node, start, length } of dash.periods(xml.documentElement)) {
      const text = dash.own(node, 'AdaptationSet').find(set => /text\/vtt/i.test(set.getAttribute('mimeType') || dash.own(set, 'Representation')[0]?.getAttribute('mimeType') || ''));
      if (!text) continue;
      const template = dash.own(text, 'SegmentTemplate')[0] || dash.own(dash.own(text, 'Representation')[0] || text, 'SegmentTemplate')[0];
      const pto = Number(template?.getAttribute('presentationTimeOffset')), scale = Number(template?.getAttribute('timescale')) || 1;
      const offset = Number.isFinite(pto) ? pto / scale : episode;
      parts.push({ start, end: start + length, offset });
      episode = offset + length;
    }
    return parts.length && parts.every(p => [p.start, p.end, p.offset].every(Number.isFinite)) ? { periods: parts, duration: episode } : null;
  }

  // Peacock's own session controller, found through React's props on the video component.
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

  const adapter = {
    // The ads' own manifests (/dai/) are not the episode's.
    manifest(xml, url, page, context) {
      api = context;
      if (/\/dai\//.test(new URL(url).pathname)) return true;
      const found = timeline(xml, context);
      if (found) context.timeline(page, found);
      return false;
    },
    // Loaded after the player's request: its manifest is read again.
    scan(context) {
      api = context;
      if (!globalThis.SubtitleSites.watching(location.href) || context.timeline(context.here())) return;
      const url = context.lastResource(STITCHED); if (url) void context.manifest(url, context.here());
    },
    seek(time) { controller()?.seek(time); },
    allowFetch: url => { try { return /(?:^|\.)peacocktv\.com$/.test(new URL(url).hostname); } catch { return false; } },
    // The joined track (segments are not tracks on their own), in episode time.
    normalize(url, text, page) {
      if (SEGMENT.test(url) || !/^﻿?WEBVTT/.test(text)) return null;
      return { text, language: 'en', duration: api?.timeline(page)?.duration || 0, declared: true, name: '' };
    },
  };
  (scope.SubtitleCaptureAdapters ||= {}).peacock = adapter;
})(globalThis);
