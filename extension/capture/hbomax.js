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
// - Measured 2026-12-13: right after dash.mpd the page also fetches the episode without ads
//   (…/<n>_fallback.mpd: the episode's parts back to back from 0, same length). The <video> plays
//   dash.mpd (its duration is dash.mpd's, ads included), so the fallback is never the timeline:
//   taken as one, every line after the pre-roll came 134 s early and mid-roll ads were not known.
// - HBO Max's clock counts the episode and those extras: at element time 119.3 s the episode was at
//   81.26 s and the player showed -1:26:28 left of 5269.556 s (episode 4844.631 s + 93.927 + 330.997).
// - Setting video.currentTime is safe here: the player's clock, captions and ad markers follow.
//
// So this file posts the episode's parts on the stitched timeline, and the ad periods, to
// players/hbomax.js, and keeps every subtitle file but the episode's joined track out of the
// track choice. It never changes the player's requests or subtitle choice.
(function (scope) {
  const MANIFEST = /(?<!_fallback)\.mpd(?:[?#]|$)/i, FALLBACK = /_fallback\.mpd(?:[?#]|$)/i;
  const english = set => set.getAttribute('contentType') === 'text' && /^(?:en|eng)(?:[-_]|$)/i.test(set.getAttribute('lang') || '');
  let api = null;

  function timeline(xml, url, { dash }) {
    const mpd = xml.documentElement, root = dash.baseOf(mpd, url), pieces = [], ads = [];
    let stream = 0;
    for (const { node: period, start, length } of dash.periods(mpd)) {
      stream = Math.max(stream, start + length);
      const set = dash.own(period, 'AdaptationSet').find(english);
      if (!set) continue;
      const representation = dash.own(set, 'Representation')[0];
      const template = representation && (dash.own(representation, 'SegmentTemplate')[0] || dash.own(set, 'SegmentTemplate')[0]);
      if (!template?.getAttribute('media')) { ads.push({ start, end: start + length }); continue; }
      // The same address capture.js gives the joined track.
      const track = new URL(template.getAttribute('media'), dash.baseOf(representation, dash.baseOf(set, dash.baseOf(period, root)))).href.replace(/[?#].*$/, '');
      const scale = Number(template.getAttribute('timescale')) || 1;
      const first = dash.own(dash.own(template, 'SegmentTimeline')[0] || template, 'S')[0]?.getAttribute('t');
      const offset = Number(template.getAttribute('presentationTimeOffset') ?? first ?? 0) / scale;
      pieces.push({ start, end: start + length, offset, track });
    }
    const time = new Map();
    for (const p of pieces) time.set(p.track, (time.get(p.track) || 0) + p.end - p.start);
    const track = [...time].sort((a, b) => b[1] - a[1])[0]?.[0];
    const parts = pieces.filter(p => p.track === track).map(({ start, end, offset }) => ({ start, end, offset }));
    const duration = Math.max(0, ...parts.map(p => p.offset + p.end - p.start));
    return parts.length && parts.every(p => [p.start, p.end, p.offset].every(Number.isFinite)) ? { periods: parts, ads, duration, track, stream } : null;
  }

  const adapter = {
    // The episode's manifest is the one the <video> plays: its stream is as long as the element.
    // Measured 2026-12-14: about 40 s before the credits end the page loads the NEXT episode's
    // manifest, still on this episode's address; it was longer and replaced the timeline (lines
    // 49 s off until the next episode began). Before the element's length is known, the longest
    // manifest on the page wins (another one loaded there later, a short video of an ad, does not).
    // The episode's ad-free fallback is never read.
    manifest(xml, url, page, context) {
      api = context;
      if (FALLBACK.test(url)) return true;
      const found = timeline(xml, url, context), known = context.timeline(page);
      if (!found) return false;
      const length = Math.max(0, ...[...document.querySelectorAll('video')].map(v => v.duration).filter(Number.isFinite));
      const plays = t => length > 0 && Math.abs(t.stream - length) < 2;
      if (!known || (plays(found) && !plays(known)) || (!plays(known) && known.duration <= found.duration)) context.timeline(page, found);
      return false;
    },
    // Only the episode's track is read: not the preview or featurette after it.
    wantsTrack: (address, page) => address === api?.timeline(page)?.track,
    // Loaded after the player's request: its manifest is read again (measured: the same URL returns
    // the same periods, ad breaks included, for the rest of the session).
    scan(context) {
      api = context;
      if (!globalThis.SubtitleSites.watching(location.href) || context.timeline(context.here())) return;
      const url = context.lastResource(MANIFEST); if (url) void context.manifest(url, context.here());
    },
    // Single files named in the manifest are the ads' empty subtitles: never needed.
    allowFetch: () => false,
    // The episode's joined track only: not a segment the player loaded, an ad's empty file or an extra.
    normalize(url, text, page) {
      const found = api?.timeline(page);
      if (!found?.track || !url.startsWith(found.track + '#') || !/^﻿?WEBVTT/.test(text)) return null;
      return { text, language: 'en', duration: found.duration, declared: true, name: '' };
    },
  };
  (scope.SubtitleCaptureAdapters ||= {}).hbomax = adapter;
})(globalThis);
