// Paramount+, in the page's own world. Measured on 2026-12-11 in desktop Chrome (a Premium
// account, which still plays a short Paramount+ promo before some titles):
//
// - The player (Shaka, inside <cbsplayer>) loads one DASH manifest by fetch from Google's ad
//   insertion (https://pubads.g.doubleclick.net/ondemand/dash/content/<n>/vid/<content id>/…/
//   manifest.mpd), stitched with ads on the server. mediaPresentationDuration is the whole stream
//   and the <video>'s currentTime runs through it, ads included: a 34.034 s pre-roll put Ghosts
//   1x01's line at 2:07.560 on screen at element time 163.4 s, and Paramount+'s clock read 02:04.
// - Ads are periods of their own (id "pre-roll-1-ad-1", …) with no text AdaptationSet; the title is
//   the period(s) with one.
// - The English subtitles are either one WebVTT file in the title's time (older packaging, on-demand
//   profile: <BaseURL>en.vtt</BaseURL> or en-US.vtt, which the player also fetches with ?CMCD=…
//   when its own subtitles are on), or WebVTT in fragmented MP4 (newer packaging, live profile:
//   mimeType application/mp4, codecs wvtt, 6 s seg_$Number$.m4s with an init segment), which
//   capture.js joins. Both are readable from the page (vod-gcs-cedexis.cbsaavideo.com,
//   vod.pplus.paramount.tech).
// - A movie's page and its playback share one URL (#open is added on Watch Now). Before playback,
//   and on the home page, a silent preview plays from splice-media.paramountplus.com (HLS, no
//   subtitles): it is never the title.
// - Setting video.currentTime is safe: Paramount+'s clock and its own subtitles follow.
//
// So this file posts the title's parts on the stitched timeline, and the ad periods, to
// players/paramount.js and keeps every subtitle file but the title's English ones out of the
// track choice. It never changes the player's requests or subtitle choice.
(function (scope) {
  const MANIFEST = /^https:\/\/[\w.-]+\.doubleclick\.net\/ondemand\/dash\/[^?#]*\/manifest\.mpd(?:[?#]|$)/i;
  const english = language => /^(?:en|eng)(?:[-_]|$)/i.test(language || '');
  const textSet = set => set.getAttribute('contentType') === 'text' || /text\/vtt|wvtt/i.test((set.getAttribute('mimeType') || '') + (set.getAttribute('codecs') || '') + [...set.children].map(c => (c.getAttribute?.('mimeType') || '') + (c.getAttribute?.('codecs') || '')).join(''));
  // The title's English subtitle addresses (sidecar files and joined tracks), per page.
  const tracks = new Map();
  let api = null;
  const contentId = url => /\/vid\/([^/?#]+)/.exec(url)?.[1] || '';

  function timeline(xml, url, { dash }) {
    const mpd = xml.documentElement, root = dash.baseOf(mpd, url), periods = [], ads = [], addresses = new Set();
    let title = 0;
    for (const { node: period, start, length } of dash.periods(mpd)) {
      const sets = dash.own(period, 'AdaptationSet').filter(textSet);
      if (!sets.length) { ads.push({ start, end: start + length }); continue; }
      const periodBase = dash.baseOf(period, root);
      let offset = title;
      for (const set of sets.filter(s => english(s.getAttribute('lang')))) {
        const setBase = dash.baseOf(set, periodBase);
        for (const representation of dash.own(set, 'Representation')) {
          const base = dash.baseOf(representation, setBase);
          const file = dash.own(representation, 'BaseURL')[0] || dash.own(set, 'BaseURL')[0];
          if (file) addresses.add(base.replace(/[?#].*$/, ''));
          const template = dash.own(representation, 'SegmentTemplate')[0] || dash.own(set, 'SegmentTemplate')[0];
          if (!template?.getAttribute('media')) continue;
          addresses.add(new URL(template.getAttribute('media'), base).href.replace(/[?#].*$/, ''));
          const pto = Number(template.getAttribute('presentationTimeOffset')), scale = Number(template.getAttribute('timescale')) || 1;
          if (Number.isFinite(pto) && template.hasAttribute('presentationTimeOffset')) offset = pto / scale;
        }
      }
      periods.push({ start, end: start + length, offset });
      title = offset + length;
    }
    const valid = periods.length && periods.every(p => [p.start, p.end, p.offset].every(Number.isFinite));
    return valid ? { periods, ads, duration: title, addresses } : null;
  }

  const adapter = {
    // The title's manifest names the title on screen; any other (a clip started from another page)
    // is left alone.
    manifest(xml, url, page, context) {
      api = context;
      if (!MANIFEST.test(url)) return false;
      const id = contentId(url);
      if (id && page && !page.includes(id)) return true;
      const found = timeline(xml, url, context);
      if (!found) return false;
      tracks.set(page, found.addresses); if (tracks.size > 12) tracks.delete(tracks.keys().next().value);
      const { addresses, ...posted } = found;
      context.timeline(page, posted);
      return false;
    },
    // The previews on the home page and a movie's page are not titles.
    playlist: (text, url) => /(?:^|\.)splice-media\.paramountplus\.com$/i.test(new URL(url).hostname),
    // Only the title's English tracks are read.
    wantsTrack: (address, page) => !!tracks.get(page)?.has(address),
    // Loaded after the player's request: its manifest is read again (the same URL returns the same
    // periods for the session).
    scan(context) {
      api = context;
      if (!globalThis.SubtitleSites.watching(location.href) || context.timeline(context.here())) return;
      const url = context.lastResource(MANIFEST); if (url) void context.manifest(url, context.here());
    },
    allowFetch: url => { try { return !!tracks.get(api?.here())?.has(url.replace(/[?#].*$/, '')); } catch { return false; } },
    // The title's English subtitles only, in the title's time.
    normalize(url, text, page) {
      const known = tracks.get(page), address = String(url).replace(/[?#].*$/, '');
      if (!known?.has(address) || !/^﻿?WEBVTT/.test(text)) return null;
      return { text, language: 'en', duration: api?.timeline(page)?.duration || 0, declared: true, name: '' };
    },
  };
  (scope.SubtitleCaptureAdapters ||= {}).paramount = adapter;
})(globalThis);
