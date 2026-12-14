// Prime Video, in the page's own world. Measured on 2026-12-14 in desktop Chrome
// (www.primevideo.com, US, Prime with ads):
//
// - A title plays in a player laid over the page it was started from (/detail/<id> of the show or
//   movie); the URL does not change, not even when the next episode starts. The page asks for
//   each title's playback data (POST …/playback/prs/GetVodPlaybackResources?titleId=<id>) and
//   PREFETCHES it for titles not playing (the Play button's episode, the trailer) as it loads.
// - That data names the title's length (vodPlaylistedPlaybackUrls.result.playbackUrls
//   .fullTitleDurationMs), its subtitles (timedTextUrls.result.subtitleUrls: TTML2 files on a CDN,
//   readable from the page, in the title's time; type Subtitle or Sdh, forced narratives apart) and
//   the places of its ad breaks (intraTitlePlaylist: Remote items between Main parts).
// - Ads are inserted by the player into the same <video>: its duration is the title's plus every ad
//   break fetched so far. Each break is fetched (…/cdp/getVideoAds?adMarkerId=<title ms>&
//   adDeliverySessionId=…) about 45 s before it is reached, and once at the start (marker 0); the
//   reply lists the ads with their lengths (an empty list: no ads there, the duration stays). Its
//   adDeliverySessionId appears in exactly one title's playback data. Measured: 3676.006 + 129.129 =
//   3805.135, the element's duration after the first mid-roll; after the break the element's time
//   minus 129.129 was the player's own position (±0.25 s, its slider redraws late). The "Ad" label
//   appears ~7 s after a break starts and stays ~6 s after it ends: never the clock.
// - The rating card ("Rated TV-14") is drawn over the title, not inserted.
// - Autoplay moves the same <video> to the next title: its playback data and pre-roll are fetched
//   at that moment and the duration changes to the new title's with its ads.
// - When the player closes, its container (.atvwebplayersdk-player-container) is 0×0 and the
//   element stays in the page, hidden, sometimes already loaded with the next episode; the show's
//   trailer keeps playing in its own <video> on the page.
// - Setting video.currentTime within a part of the title is followed by the player; across two ad
//   breaks it broke playback ("Video Unavailable"): players/primevideo.js seeks within a part only.
//
// So this file keeps every title's playback data and ad breaks, marks on <html> the title whose
// length with its ads is the duration of a <video> on screen while the player is open (sites.js
// reads it as the page key), posts its parts on that <video>'s timeline and reads its English
// subtitles.
(function (scope) {
  const PLAYBACK = /\/playback\/prs\/GetVodPlaybackResources(?:[?#]|$)/i, ADS = /\/cdp\/getVideoAds(?:[?#]|$)/i;
  const titles = new Map();   // titleId -> { id, duration, subtitles: [{ url, language, name }], pods: Map(seconds -> length) }
  const sessions = new Map(); // adDeliverySessionId -> titleId
  const files = new Map();    // subtitle URL -> { id, language, name }
  let api = null, adopted = '';
  const keep = (map, key, value, size = 24) => { map.delete(key); map.set(key, value); if (map.size > size) map.delete(map.keys().next().value); };
  const mark = id => { if (id) document.documentElement.dataset.smartSubtitlesTitle = id; else delete document.documentElement.dataset.smartSubtitlesTitle; };
  const clock = text => { const parts = String(text || '').split(':').map(Number); return parts.length === 3 && parts.every(Number.isFinite) ? parts[0] * 3600 + parts[1] * 60 + parts[2] : NaN; };
  const param = (url, name) => { try { return new URL(url).searchParams.get(name) || ''; } catch { return ''; } };
  const english = code => /^en(?:[-_]|$)/i.test(code || '');

  function playback(data, url) {
    const id = param(url, 'titleId'), play = data?.vodPlaylistedPlaybackUrls?.result?.playbackUrls;
    const duration = Number(play?.fullTitleDurationMs) / 1000;
    if (!id || !(duration > 0)) return;
    const subtitles = (data?.timedTextUrls?.result?.subtitleUrls || []).slice(0, 200)
      .filter(s => s && english(s.languageCode) && s.type !== 'ForcedNarrative' && typeof s.url === 'string' && /^https:/.test(s.url))
      .map(s => ({ url: new URL(s.url).href, language: s.languageCode, sdh: s.type === 'Sdh', name: `${s.displayName || 'English'}${s.type === 'Sdh' ? ' (SDH)' : ''}`.slice(0, 80) }));
    // The ad session this title's breaks are fetched under (in its pause-ad and ad-break URLs). Each
    // request starts one (a playback, or a prefetch, also of a title already playing): each keeps
    // its own breaks, and the one whose length matches the element is the one playing.
    const found = /adDeliverySessionId=([^&"\\]+)/.exec(JSON.stringify(play))?.[1];
    let session = ''; try { session = found ? decodeURIComponent(found) : ''; } catch { session = found; }
    const plays = titles.get(id)?.plays || new Map();
    if (!plays.has(session)) keep(plays, session, new Map(), 6);
    keep(titles, id, { id, duration, subtitles, plays });
    for (const s of subtitles) keep(files, s.url, { id, language: s.language, name: s.name }, 64);
    if (session) keep(sessions, session, id, 48);
    check();
  }
  function adBreak(data, url) {
    const session = data?.description?.adDeliverySessionId || param(url, 'adDeliverySessionId');
    const marker = Number(data?.description?.adMarkerId ?? param(url, 'adMarkerId')) / 1000, title = titles.get(sessions.get(session));
    const pods = title?.plays.get(session);
    if (!pods || !Number.isFinite(marker) || marker < 0 || marker > title.duration) return;
    const length = (Array.isArray(data?.playlist) ? data.playlist : []).reduce((sum, item) => sum + (clock(item?.description?.duration) || 0), 0);
    pods.set(marker, { length: Math.round(length * 1000) / 1000, at: performance.now() });
    check();
  }
  // The title on the <video>'s timeline: its parts between the ad breaks fetched so far.
  function layout(title, play) {
    const pods = [...play].map(([marker, pod]) => [marker, pod.length]).filter(([, length]) => length > 0).sort((a, b) => a[0] - b[0]);
    const periods = [], ads = []; let at = 0, shift = 0;
    for (const [marker, length] of pods) {
      if (marker > at) periods.push({ start: at + shift, end: marker + shift, offset: at });
      ads.push({ start: marker + shift, end: marker + shift + length });
      shift += length; at = Math.max(at, marker);
    }
    if (title.duration > at) periods.push({ start: at + shift, end: title.duration + shift, offset: at });
    return { periods, ads, duration: title.duration, mediaDuration: title.duration + shift };
  }
  const open = () => { const r = document.querySelector('.atvwebplayersdk-player-container')?.getBoundingClientRect(); return !!r && r.width > 0 && r.height > 0; };
  // The player's <video> elements with a length, the playing ones first (the show's trailer has
  // its own element in the player, paused while an episode plays). They are in the video surface,
  // beside the container of the controls, not inside it.
  const elements = () => [...document.querySelectorAll('.atvwebplayersdk-video-surface video')]
    .filter(v => v.getBoundingClientRect().width > 0 && Number.isFinite(v.duration) && v.duration > 0)
    .sort((a, b) => Number(a.paused) - Number(b.paused));
  const choose = (id, video) => {
    if (id !== adopted) { adopted = id; mark(id); }
    for (const v of document.querySelectorAll('video[data-smart-subtitles-video]')) if (v !== video) delete v.dataset.smartSubtitlesVideo;
    if (video && !video.dataset.smartSubtitlesVideo) video.dataset.smartSubtitlesVideo = '';
  };
  let unknownSince = 0;
  // A play's breaks, and the same without those read in the last 2 minutes (the element may not
  // have grown yet: a break's reply and its insertion are not at the same moment).
  const RECENT = 120000;
  function variants(play) {
    const recent = [...play.keys()].filter(m => play.get(m).length > 0 && performance.now() - play.get(m).at < RECENT).slice(-3), out = [];
    for (let mask = 0; mask < 1 << recent.length; mask++) out.push(new Map([...play].filter(([m]) => !recent.some((r, i) => mask & 1 << i && r === m))));
    return out;
  }
  // Which title plays: the one whose length with its ad breaks is the duration of a <video> in the
  // open player. Kept while its element is longer by less than a break (an ad break inserted before
  // its reply was read); dropped when the player closes.
  function check() {
    if (!open()) { unknownSince = 0; if (adopted) choose('', null); return; }
    const videos = elements();
    // The element playing, or the one chosen before (paused); none at the very start of a playback.
    const main = videos.find(v => !v.paused) || videos.find(v => v.dataset.smartSubtitlesVideo !== undefined);
    for (const video of main ? [main] : []) for (const title of [...titles.values()].reverse()) for (const play of [...title.plays.values()].reverse()) {
      const timeline = variants(play).map(p => layout(title, p)).find(t => Math.abs(t.mediaDuration - video.duration) < 0.1);
      if (!timeline) continue;
      unknownSince = 0; choose(title.id, video); sync(timeline); return;
    }
    const known = adopted && last.get(adopted), video = known && main && main.duration > known.mediaDuration && main.duration - known.mediaDuration < 600 ? main : null;
    if (video) { choose(adopted, video); return; }
    // A title playing whose data this script never saw (the extension was loaded or updated while
    // it played): after 8 s it is named by its length, so the popup can say to play it again.
    const playing = main && !main.paused ? main : null;
    if (!playing) { if (adopted && !adopted.startsWith('unknown-')) choose('', null); return; }
    unknownSince ||= performance.now();
    if (performance.now() - unknownSince >= 8000) choose(`unknown-${Math.round(playing.duration)}`, playing);
    else if (adopted && !adopted.startsWith('unknown-')) choose('', null);
  }
  // Its timeline (posted by capture.js) and its English subtitles: one file, dialogue without sound
  // descriptions when there is the choice (capture.js skips what it already has).
  const last = new Map();
  function sync(now) {
    const title = titles.get(adopted);
    if (!title) return;
    keep(last, adopted, now, 12);
    if (!api || api.here() !== adopted) return;
    const known = api.timeline(adopted);
    if (!known || known.mediaDuration !== now.mediaDuration || known.periods.length !== now.periods.length) api.timeline(adopted, now);
    const file = title.subtitles.find(s => !s.sdh) || title.subtitles[0];
    if (file) void api.fetchSubtitle(file.url, adopted, file.language, true, true);
    else api.status('noEnglish');
  }

  const adapter = {
    response(url, page, context, body) {
      api = context;
      const kind = PLAYBACK.test(url) ? playback : ADS.test(url) ? adBreak : null;
      if (kind) body().then(text => { try { kind(JSON.parse(text), url); } catch { /* not ours */ } }).catch(() => {});
    },
    // The playback data is read above; the general reading of it would fetch every language.
    metadata: () => true,
    scan(context) { api = context; check(); },
    allowFetch: url => files.has(url),
    retry() { check(); },
    // The adopted title's English files only, as TTML.
    normalize(url, text, page) {
      const file = files.get(url), title = titles.get(page);
      if (!file || file.id !== page || !title || !/<(?:[\w-]+:)?tt[\s>]/.test(text)) return null;
      return { text, language: file.language, duration: title.duration, declared: true, name: file.name };
    },
  };
  if (scope.location && globalThis.SubtitleSites?.identify(location.href) === 'primevideo') setInterval(check, 500);
  (scope.SubtitleCaptureAdapters ||= {}).primevideo = adapter;
})(globalThis);
