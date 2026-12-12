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
// Measured again 2026-12-12 (Parks and Recreation, an ad-supported profile): titles now also play
// from a JSON manifest, …/master_cmaf.psf: { baseUrl, duration, periods: [{ text: [{ id, language,
// timelineId }], timelines: [{ mediaUrlTemplate, startNumber, segments: [{ t, d, r }] }], events:
// { sgai } }] }. Ads are inserted by the player (sgai "insert" points, a small .mpd per ad); the
// <video>'s currentTime and duration are the episode's own (730 s showed 0:12:10; duration 1310.309
// = the manifest's), and the English WebVTT segments are in episode time.
//
// So this file (1) posts the episode's periods on the stitched timeline to players/peacock.js,
// which turns the element's time into the episode's and knows where the ads are; (2) seeks through
// Peacock's controller; (3) keeps single segments the player loads itself (when its own subtitles
// are on) out of the track choice. It never changes the player's requests or subtitle choice.
(function (scope) {
  const SEGMENT = /\/seg-\d+\.(?:web)?vtt(?:[?#]|$)/i;
  const STITCHED = /\/v1\/dash\/[^?#]*\.mpd(?:[?#]|$)/i;
  const PSF = /\/master_cmaf\.psf(?:[?#]|$)/i;
  let api = null;
  // Per page: the .psf read for it ({ url, ok }) or the last failure ({ failed: time }).
  const readPSF = new Map();
  const RETRY = 30000;

  // The English text track of a .psf, or null: only a plain $Number$ template, no open-ended
  // repeats (r < 0) and one period with English text, so the track is never cut short or shifted.
  function psfTrack(data, url) {
    const duration = Number(data?.duration), periods = Array.isArray(data?.periods) ? data.periods : [];
    const withEnglish = periods.filter(period => (period.text || []).some(t => /^en\b/i.test(t.language || '')));
    if (!(duration > 0) || withEnglish.length !== 1) return null;
    const period = withEnglish[0], english = period.text.filter(t => /^en\b/i.test(t.language || ''));
    const text = english.find(t => !/sdh|forced/i.test(`${t.id} ${t.label}`)) || english[0];
    const timelines = period.timelines;
    const timeline = Array.isArray(timelines) ? timelines[text.timelineId] ?? timelines.find(t => t?.id === text.timelineId) : timelines?.[text.timelineId];
    const raw = timeline?.mediaUrlTemplate, segments = timeline?.segments;
    if (typeof raw !== 'string' || !Array.isArray(segments) || !raw.includes('$Number$') || /\$(?!Number\$)[^$/]*\$/.test(raw.replace(/\$Number\$/g, ''))) return null;
    if (segments.some(segment => Number(segment.r) < 0)) return null;
    const count = segments.reduce((n, segment) => n + 1 + Math.max(0, Number(segment.r) || 0), 0), first = Number(timeline.startNumber) || 1;
    if (!count || count > 2000) return null;
    const base = new URL(period.baseUrl || data.baseUrl || url, url), address = new URL(raw, base);
    // A signed base (a token in its query) signs its segments too.
    if (!address.search && base.search) address.search = base.search;
    const template = address.href;
    return { duration, template, label: text.label || 'English', urls: Array.from({ length: count }, (_, i) => template.replaceAll('$Number$', String(first + i))) };
  }

  // The JSON manifest: one English WebVTT track in the title's own time, the <video> playing the
  // title alone (while an ad plays, the element holds the ad's media: another duration). The first
  // one read for a page is the title's: a later one (the next title, loaded ahead) never replaces
  // it. A failure is tried again after 30 s. Returns whether the page has a .psf track.
  // body: the player's own response text (a promise), read instead of fetching the manifest again.
  async function psf(url, page, context, body) {
    const known = readPSF.get(page);
    if (known?.url || (known?.failed && Date.now() - known.failed < RETRY)) return !!known?.ok;
    // A page whose stitched DASH manifest was read keeps it (its element plays the ads too).
    if (context.timeline(page) && !context.timeline(page).mediaDuration) return false;
    readPSF.set(page, { url, ok: false });
    try {
      let text = body ? await body() : null;
      if (text == null) {
        const response = await window.fetch(url, { credentials: 'omit' });
        if (!response.ok) throw new Error(String(response.status));
        text = await response.text();
      }
      const track = psfTrack(JSON.parse(text), url);
      if (!track) return false;
      readPSF.set(page, { url, ok: true });
      context.timeline(page, { periods: [{ start: 0, end: track.duration, offset: 0 }], duration: track.duration, mediaDuration: track.duration });
      void context.fetchSegments(`peacock-psf|${track.template}`, track.urls, page, 'en', track.duration, track.label);
      return true;
    } catch { readPSF.set(page, { failed: Date.now() }); return false; }
  }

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
      // A page playing a .psf title keeps that timeline.
      if (readPSF.get(page)?.ok) return true;
      const found = timeline(xml, context);
      if (found) context.timeline(page, found);
      return false;
    },
    // Loaded after the player's request: its manifest is read again.
    scan(context) {
      api = context;
      if (!globalThis.SubtitleSites.watching(location.href)) return;
      const json = context.lastResource(PSF);
      if (json) { void psf(json, context.here(), context); if (readPSF.get(context.here())?.ok) return; }
      if (context.timeline(context.here())) return;
      const url = context.lastResource(STITCHED); if (url) void context.manifest(url, context.here());
    },
    // The JSON manifest as soon as the player has it.
    response(url, page, context, body) { api = context; if (PSF.test(url) && globalThis.SubtitleSites.watching(location.href)) void psf(url, page, context, body); },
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
