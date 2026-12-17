// The player layer: one contract, one adapter per streaming service.
//
// Everything above this layer (subtitle tracks, translation, overlay, popup) asks the same
// questions of every service and never looks at a service's page itself:
//
//   id, name            the service, as in sites.js
//   isWatchPage()       is this a playback page (not a preview or browse page); from sites.js
//   episodeKey()        identifies the title on screen; changes when another one starts; from sites.js
//   contentVideo()      the title's own <video>, or undefined while there is none
//   overlayParent()     where the overlay must live to stay visible (full screen)
//   pictureClip(video)  the element that crops the <video> when the player makes it larger than it shows, or null
//   adBreak()           is an ad on screen now
//   titleSeconds(video, track)   the title's length, to judge whether a track covers it; 0 if unknown
//   captionLinger       seconds the player's own captions keep a line after its end when nothing
//                       follows; ours leave with them. 0 until measured (Copy diagnostics, playerCaptions)
//   nativeCaptions      CSS selector of the player's own caption display, hidden (never switched off)
//                       while ours are shown; '' where it has not been measured
//   nativeCaptionsOff()  the viewer has turned the player's own subtitles off: ours then show no original line
//   controlBar          CSS selector of the player's controls while they are on screen (none while
//                       hidden); our lines move up above them. '' where it has not been measured
//   controlBarElement(video) the same, for controls a selector cannot reach (a shadow root) or that
//                  belong to this video's own player
//   (adapters may define timelineSeconds(), the player's own timeline length, for titleSeconds)
//   subtitleTime(video, origin)  seconds on the subtitle track's timeline, or NaN: show nothing
//   awaitingClock(video)         only the viewer can help the clock now (show the prompt)
//   clockPolicy, clockState(video)   which clock this is and what it currently believes
//   pause(video), play(video)       native controls when the player needs stateful playback
//   seek(video, time, mediaTime)    go to `time` on the subtitle track's timeline (`mediaTime` on the
//                                   element's own); a player that breaks when a page sets currentTime seeks itself
//
// An adapter is a plain object passed to SubtitlePlayers.register; whatever it leaves out comes
// from `html5`, the behaviour of an ordinary page with one <video> whose currentTime is the
// title's time. A new service is its entry in sites.js plus one file, players/<id>.js; the manifest
// and the script lists follow from the entry (npm run manifest).
// What an adapter believes about its player must come from a measurement, with its date beside it.
//
// Everything here lives in the page and is rebuilt from nothing on a reload: no clock, offset
// or sample is stored anywhere.
(function (scope) {
  // Faded out by a parent (opacity is not inherited in the computed style): up to the player's root.
  const faded = element => { for (let e = element.parentElement, n = 0; e && n < 8; e = e.parentElement, n++) if (Number(getComputedStyle(e).opacity) <= 0.05) return true; return false; };
  const shown = element => {
    const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0.05;
  };
  function deepFind(root, selector) {
    if (!root) return null;
    const found = root.querySelector(selector); if (found) return found;
    for (const element of root.querySelectorAll('*')) {
      const nested = element.shadowRoot && deepFind(element.shadowRoot, selector);
      if (nested) return nested;
    }
    return null;
  }
  const largestVideo = () => [...document.querySelectorAll('video')].filter(v => v.id !== 'ad-video-player' && shown(v) && v.getBoundingClientRect().width > 200).sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width)[0];

  // The ad markers seen on Hulu (2026-10); an adapter whose player marks ads differently passes
  // its own `detect` to adWatcher.
  function markedAd() {
    if ([...document.querySelectorAll('[data-ad-playing="true"], .ad-showing')].some(shown)) return true;
    const ad = document.querySelector('#ad-video-player');
    return !!ad && !ad.ended && ad.readyState >= 2 && (!ad.paused || shown(ad));
  }
  // Ad breaks, per page. `generation` counts every start and end of a break. `leftover` is what
  // `snapshot` returned during the break and at its end, for clocks whose controls can still
  // hold ad or pre-ad values when the ad flag disappears. `maximum` is free for the adapter.
  function adWatcher(snapshot = () => ({}), detect = markedAd) {
    const none = page => ({ page, active: false, generation: 0, maximum: null, leftover: {} });
    let ads = none('');
    return {
      get state() { return ads; },
      observe() {
        const page = globalThis.SubtitleSites.pageKey(location.href);
        if (ads.page !== page) ads = none(page);
        const active = detect();
        if (active || active !== ads.active) ads.leftover = snapshot();
        if (active !== ads.active) ads.generation++;
        ads.active = active;
        return active;
      }
    };
  }

  const html5 = {
    id: 'demo', name: 'Video', clockPolicy: 'media-v1', captionLinger: 0, nativeCaptions: '', controlBar: '', nativeCaptionsOff: () => false,
    isWatchPage: () => globalThis.SubtitleSites.watching(location.href),
    episodeKey: () => globalThis.SubtitleSites.pageKey(location.href),
    contentVideo: largestVideo,
    overlayParent: () => document.fullscreenElement || document.body,
    // How much of the picture's bottom the player's controls cover now, in pixels.
    // rect: the picture as the overlay draws it (on Netflix the <video> is larger and cropped).
    controlsHeight(video, rect = video?.getBoundingClientRect()) {
      const bar = this.controlBarElement?.(video) || (this.controlBar && document.querySelector(this.controlBar));
      if (!bar || !rect || !shown(bar) || faded(bar)) return 0;
      const picture = rect, top = bar.getBoundingClientRect().top;
      return Math.max(0, Math.min(picture.height / 3, picture.bottom - top));
    },
    pictureClip: () => null,
    adBreak: () => false,
    timelineSeconds: () => null,
    titleSeconds(video) { return globalThis.SubtitleCore.mediaDuration(video?.duration, this.timelineSeconds()); },
    // The element's own time is the title's time; there is nothing to calibrate or restore.
    subtitleTime(video) { return this.adBreak() || video.seeking || !Number.isFinite(video.currentTime) ? NaN : video.currentTime; },
    awaitingClock: () => false,
    clockState: video => ({ mediaTime: video?.currentTime }),
    pause: video => video.pause(),
    play: video => video.play(),
    seek: (video, time, mediaTime) => { video.currentTime = mediaTime; },
  };
  // Services that stitch ads into one stream on their servers (Peacock, HBO Max, Apple TV's promos,
  // measured 2026-12):
  // the <video>'s time runs through the ads, while the subtitles use the title's own time. The
  // page-world script reads the parts of the title from the manifest the player loaded and posts
  // them as `type`: { start, end } on the element's timeline and `offset`, where the part starts in
  // the title. Between parts is an ad (or something else that is not the title): nothing is shown.
  function stitched(type) {
    const win = scope.window, page = () => globalThis.SubtitleSites.pageKey(location.href);
    const valid = list => (Array.isArray(list) ? list : []).filter(p => [p?.start, p?.end].every(Number.isFinite) && p.end > p.start).sort((a, b) => a.start - b.start);
    let timeline = null;
    win?.addEventListener?.('message', event => {
      if (event.source !== win || event.origin !== location.origin || event.data?.type !== type) return;
      const d = event.data;
      if (d.page !== page() || !Array.isArray(d.periods) || !d.periods.length || d.periods.length > 400) return;
      const periods = valid(d.periods).filter(p => Number.isFinite(p.offset) && p.offset >= 0);
      if (periods.length) timeline = { page: d.page, periods, ads: valid(d.ads).slice(0, 400), duration: Number(d.duration) > 0 ? Number(d.duration) : 0, mediaDuration: Number(d.mediaDuration) > 0 ? Number(d.mediaDuration) : 0 };
    });
    const known = () => timeline?.page === page() ? timeline : null;
    const part = time => known()?.periods.find(p => time >= p.start && time < p.end) || null;
    return {
      known, part,
      // Inside a listed ad period; without such a list, anywhere outside the title once it is known.
      // Where the player swaps the element's media for an ad (Peacock's JSON manifest), the element's
      // duration is not the title's.
      // The element holds other media (an ad inserted by the player): much shorter than the title, or
      // not known yet while the player swaps media. Never longer: the last segments may run past the
      // manifest's duration.
      otherMedia: video => { const t = known(); if (!t?.mediaDuration || !video) return false; const d = video.duration; return !Number.isFinite(d) ? d !== Infinity : d < t.mediaDuration - 5; },
      inAd: time => { const t = known(); return !!t && Number.isFinite(time) && (t.ads.length ? t.ads.some(a => time >= a.start && time < a.end) : !part(time)); },
      titleTime: time => { const p = Number.isFinite(time) ? part(time) : null; return p ? p.offset + time - p.start : NaN; },
      mediaTime: title => { const p = known()?.periods.find(q => title >= q.offset && title < q.offset + q.end - q.start); return p ? p.start + title - p.offset : NaN; },
      duration: () => known()?.duration || null,
      state: () => ({ parts: known()?.periods.length ?? 0, ads: known()?.ads.length ?? 0, title: known()?.duration ?? null }),
    };
  }
  // The adapter of such a service: `video` selects its <video> (inside `within()`, the page by
  // default; `largest`: else the largest video), `badge` its own ad marker if it has one. Seeking
  // either sets the element's time (mapped into the right part) or, with `seekInPage`, asks the
  // page world to seek through the player on the title's time (Peacock: never set currentTime).
  // `badgeFallback`: the marker only while no timeline is known (Prime Video's shows late and stays
  // after the break). `samePart`: a seek never leaves the part the player is in (never over an ad).
  function stitchedPlayer({ video, within = () => document, largest = false, badge = '', badgeFallback = false, seekInPage = false, samePart = false, ...facts }) {
    const t = stitched(`smart-subtitles-${facts.id}-timeline`), win = scope.window, ad = () => !!badge && !(badgeFallback && t.known()) && !!document.querySelector(badge);
    win?.postMessage?.({ type: `smart-subtitles-${facts.id}-hello` }, location.origin);
    register({ ...facts,
      contentVideo: () => [...(within()?.querySelectorAll(video) || [])].find(shown) || (largest ? largestVideo() : undefined),
      adBreak() { const v = this.contentVideo(); return ad() || t.otherMedia(v) || t.inAd(v?.currentTime); },
      titleSeconds: () => t.duration() || 0,
      subtitleTime: video => !video || video.seeking || ad() || t.otherMedia(video) ? NaN : t.titleTime(video.currentTime),
      clockState: video => ({ mediaTime: video?.currentTime, ...t.state(), ...(badge ? { ad: ad() } : {}) }),
      seek: seekInPage
        ? (video, time) => win?.postMessage({ type: `smart-subtitles-${facts.id}-seek`, page: globalThis.SubtitleSites.pageKey(location.href), time }, location.origin)
        : (video, time, mediaTime) => {
          const target = t.mediaTime(time);
          if (samePart && !(Number.isFinite(target) && t.part(target) && t.part(target) === t.part(video.currentTime))) return;
          video.currentTime = Number.isFinite(target) ? target : mediaTime;
        },
    });
  }
  const adapters = [], register = adapter => adapters.push(Object.setPrototypeOf(adapter, html5));
  const current = () => adapters.find(a => globalThis.SubtitleSites.identify(location.href) === a.id) || html5;
  const site = Object.defineProperties({}, Object.fromEntries(['name', 'id', 'clockPolicy', 'captionLinger', 'nativeCaptions'].map(key => [key, { get: () => current()[key], enumerable: true }])));
  for (const method of ['isWatchPage', 'episodeKey', 'contentVideo', 'overlayParent', 'controlsHeight', 'pictureClip', 'adBreak', 'titleSeconds', 'subtitleTime', 'awaitingClock', 'clockState', 'pause', 'play', 'seek', 'nativeCaptionsOff']) site[method] = (...args) => current()[method](...args);
  // Only playback pages have a title on screen.
  const contentVideo = site.contentVideo; site.contentVideo = () => site.isWatchPage() ? contentVideo() : undefined;
  scope.SubtitlePlayers = { register, html5, shown, deepFind, largestVideo, adWatcher, stitchedPlayer };
  scope.SubtitleSite = site;
})(globalThis);
