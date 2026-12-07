// HBO Max, in the page's own world. Measured on 2026-12-07 in desktop Chrome (Basic with Ads):
//
// - Playback loads one DASH manifest by XHR (…/dash.mpd, type static), stitched with ads on the
//   server. mediaPresentationDuration is the whole stream, and the <video>'s currentTime runs
//   through it, ads included.
// - Ads are periods of their own: their English text set only names an empty file
//   (…/gmss/subtitle/empty-dash-subs.vtt). The episode is the periods whose English text set is a
//   SegmentTemplate (t/<asset>/t0/$Number$.vtt, one segment per part, numbering continued);
//   presentationTimeOffset (or the first S@t) is where the part starts in the episode. The segments
//   carry episode times and are readable from the page.
// - After the episode, the same stream can hold other videos with their own subtitles starting at
//   0 (a preview of the next episode, a featurette), each with its own asset path. The episode is
//   the asset with the most time; the others are neither the title nor ads.
// - HBO Max's clock counts the episode and those extras: at element time 119.3 s the episode was at
//   81.26 s and the player showed -1:26:28 left of 5269.556 s (episode 4844.631 s + 93.927 + 330.997).
// - Setting video.currentTime is safe here: the player's clock, captions and ad markers follow.
//
// So this file posts the episode's parts on the stitched timeline, and the ad periods, to
// players/hbomax.js, and keeps every subtitle file but the episode's joined track out of the
// track choice. It never changes the player's requests or subtitle choice.
(function (scope) {
  const MANIFEST = /\.mpd(?:[?#]|$)/i;
  const timelines = new Map(); // page -> { periods: [{ start, end, offset }], ads: [{ start, end }], duration, track }
  let api = null, timer = 0, navigatedAt = 0;
  const remember = (key, value) => { timelines.delete(key); timelines.set(key, value); if (timelines.size > 12) timelines.delete(timelines.keys().next().value); };
  const isoSeconds = value => { const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/.exec(value || ''); return m ? (+(m[1] || 0)) * 86400 + (+(m[2] || 0)) * 3600 + (+(m[3] || 0)) * 60 + (+(m[4] || 0)) : NaN; };
  const own = (node, tag) => [...node.children].filter(child => child.localName === tag);
  const baseOf = (node, parent) => { const b = own(node, 'BaseURL')[0]?.textContent.trim(); return b ? new URL(b, parent).href : parent; };
  const english = set => set.getAttribute('contentType') === 'text' && /^(?:en|eng)(?:[-_]|$)/i.test(set.getAttribute('lang') || '');

  function timeline(xml, url) {
    const mpd = xml.documentElement, periods = own(mpd, 'Period');
    if (!periods.length || periods.length > 400) return null;
    const total = isoSeconds(mpd.getAttribute('mediaPresentationDuration')), root = baseOf(mpd, url);
    const pieces = [], ads = []; let at = 0;
    periods.forEach((period, i) => {
      const start = Number.isFinite(isoSeconds(period.getAttribute('start'))) ? isoSeconds(period.getAttribute('start')) : at;
      const next = periods[i + 1] && isoSeconds(periods[i + 1].getAttribute('start'));
      const length = Number.isFinite(isoSeconds(period.getAttribute('duration'))) ? isoSeconds(period.getAttribute('duration')) : Number.isFinite(next) ? next - start : total - start;
      at = start + length;
      const set = own(period, 'AdaptationSet').find(english);
      if (!set) return;
      const representation = own(set, 'Representation')[0];
      const template = representation && (own(representation, 'SegmentTemplate')[0] || own(set, 'SegmentTemplate')[0]);
      if (!template?.getAttribute('media')) { ads.push({ start, end: start + length }); return; }
      // The same address capture.js gives the joined track.
      const track = new URL(template.getAttribute('media'), baseOf(representation, baseOf(set, baseOf(period, root)))).href.replace(/[?#].*$/, '');
      const scale = Number(template.getAttribute('timescale')) || 1;
      const first = own(own(template, 'SegmentTimeline')[0] || template, 'S')[0]?.getAttribute('t');
      const offset = Number(template.getAttribute('presentationTimeOffset') ?? first ?? 0) / scale;
      pieces.push({ start, end: start + length, offset, track });
    });
    const time = new Map();
    for (const p of pieces) time.set(p.track, (time.get(p.track) || 0) + p.end - p.start);
    const track = [...time].sort((a, b) => b[1] - a[1])[0]?.[0];
    const parts = pieces.filter(p => p.track === track).map(({ start, end, offset }) => ({ start, end, offset }));
    const duration = Math.max(0, ...parts.map(p => p.offset + p.end - p.start));
    return parts.length && parts.every(p => [p.start, p.end, p.offset].every(Number.isFinite)) ? { periods: parts, ads, duration, track } : null;
  }
  function post() {
    if (!api?.active() || !globalThis.SubtitleSites.watching(location.href)) return;
    const page = api.here(), found = timelines.get(page);
    if (found) window.postMessage({ type: 'smart-subtitles-hbomax-timeline', page, periods: found.periods, ads: found.ads, duration: found.duration }, location.origin);
  }
  // Without a manifest seen (the extension was loaded after playback started), the player's own
  // manifest is read again from the browser's resource list. Measured: the same URL returns the
  // same periods (ad breaks included) for the rest of the session.
  function replayManifest(context) {
    if (timelines.has(context.here())) return;
    const entry = (performance.getEntriesByType?.('resource') || []).findLast(e => e.startTime >= navigatedAt && MANIFEST.test(e.name));
    if (entry) void context.manifest(entry.name, context.here());
  }
  function install() {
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
      if (event.source === window && event.origin === location.origin && event.data?.type === 'smart-subtitles-hbomax-hello') post();
    });
  }

  const adapter = {
    metadata() { return false; },
    // The episode's manifest is the longest one on its page: another one loaded there later (a
    // short video of an ad) never replaces it.
    manifest(xml, url, page) {
      const found = timeline(xml, url), known = timelines.get(page);
      if (found && !(known && known.duration > found.duration)) { remember(page, found); post(); }
      return false;
    },
    // Only the episode's track is read: not the preview or featurette after it.
    wantsTrack: (address, page) => address === timelines.get(page)?.track,
    scan(context) {
      api = context;
      if (!timer && context.active()) timer = setInterval(post, 1000);
      if (globalThis.SubtitleSites.watching(location.href)) replayManifest(context);
    },
    // Single files named in the manifest are the ads' empty subtitles: never needed.
    allowFetch: () => false,
    stop() { clearInterval(timer); timer = 0; },
    retry() {},
    // The episode's joined track only: not a segment the player loaded, an ad's empty file or an extra.
    normalize(url, text, page) {
      const track = timelines.get(page)?.track;
      if (!track || !url.startsWith(track + '#') || !/^﻿?WEBVTT/.test(text)) return null;
      return { text, language: 'en', duration: timelines.get(page).duration, declared: true, name: '' };
    },
  };
  if (scope.location && globalThis.SubtitleSites.identify(location.href) === 'hbomax') install();
  (scope.SubtitleCaptureAdapters ||= {}).hbomax = adapter;
})(globalThis);
