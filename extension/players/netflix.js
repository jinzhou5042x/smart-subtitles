// Netflix. Everything that depends on Netflix's web player is here and in capture/netflix.js,
// which has the measurements (2026-12-06, desktop Chrome, ad-supported plan).
//
// The <video>'s currentTime is not the episode's time: it also counts the ads played so far and
// may start again after a seek. The page-world script posts the player's own clock a few times a
// second: `offset` = media time - episode time, constant between two ads or seeks. Here the
// episode's time is video.currentTime - offset, so it moves with every frame; it is unknown
// (nothing shown) during an ad, a seek, and until a reading taken after the last seek arrives.
// Seeking goes through the player (setting currentTime would break Netflix's playback).
(function (scope) {
  const P = scope.SubtitlePlayers, win = scope.window;
  const FRESH_MS = 1500;
  let clock = null, seekedAt = -Infinity;
  const watched = new WeakSet();
  const now = () => scope.performance?.now?.() ?? Date.now();
  const page = () => globalThis.SubtitleSites.pageKey(location.href);
  win?.addEventListener?.('message', event => {
    if (event.source !== win || event.origin !== location.origin || event.data?.type !== 'smart-subtitles-netflix-clock') return;
    const d = event.data;
    if (d.page !== page() || ![d.offset, d.segment, d.at].every(Number.isFinite)) return;
    // The player's time lags the element's by a frame or two; far apart, it has not caught up with a seek yet.
    if (Number.isFinite(d.video) && Math.abs(d.video - (d.segment + d.offset)) > 0.5) return;
    clock = { page: d.page, at: d.at, offset: d.offset, segment: d.segment, ad: d.ad === true, duration: Number(d.duration) > 0 ? Number(d.duration) : 0 };
  });
  const fresh = () => !!clock && clock.page === page() && now() - clock.at < FRESH_MS && clock.at > seekedAt;
  // A seek (ours, the viewer's, or the player's own at an ad) makes the last offset unusable.
  function watch(video) {
    if (!video || watched.has(video) || typeof video.addEventListener !== 'function') return;
    watched.add(video);
    for (const event of ['seeking', 'seeked', 'emptied', 'loadstart']) video.addEventListener(event, () => { seekedAt = now(); });
  }
  const badge = () => [...document.querySelectorAll('[data-uia="ads-info-text"]')].some(P.shown);
  P.register({
    id: 'netflix', name: 'Netflix', clockPolicy: 'netflix-segment-v1',
    // Netflix's own subtitles, measured 2026-12-06.
    nativeCaptions: '.player-timedtext',
    // The controls (timeline, buttons, title), measured 2026-12-12: present only while shown.
    controlBar: '[data-uia="controls-standard"]',
    contentVideo() {
      const video = [...document.querySelectorAll('.watch-video video, [data-uia="video-canvas"] video')].find(P.shown) || P.largestVideo();
      watch(video); return video;
    },
    // Measured 2026-12-06: in a 1661×764 window the <video> (object-fit: contain) is 1661×860 at y = −48
    // and its container crops it; Netflix's own captions sit inside the container.
    pictureClip: video => video?.closest?.('.watch-video, [data-uia="video-canvas"]') || video?.parentElement || null,
    adBreak: () => (!!clock && clock.page === page() && now() - clock.at < FRESH_MS && clock.ad) || badge(),
    timelineSeconds: () => clock?.page === page() && clock.duration || null,
    titleSeconds() { return this.timelineSeconds() || 0; },
    subtitleTime(video) {
      watch(video);
      if (!video || video.seeking || !fresh() || this.adBreak()) return NaN;
      const time = video.currentTime - clock.offset;
      // Where the last reading says the episode should be by now; far from it, something (an ad, a
      // seek the element has not reported) happened since: show nothing until the next reading.
      const expected = clock.segment + (video.paused ? 0 : (now() - clock.at) / 1000 * (video.playbackRate || 1));
      return Number.isFinite(time) && time >= 0 && Math.abs(time - expected) < 1 ? time : NaN;
    },
    clockState: video => ({ mediaTime: video?.currentTime, offset: clock?.offset ?? null, segment: clock?.segment ?? null, ad: clock?.ad ?? null,
      age: clock ? Math.round(now() - clock.at) : null, afterSeek: clock ? clock.at > seekedAt : null }),
    // `time` is the episode's time, as the subtitle files have it.
    seek(video, time) {
      seekedAt = now();
      win?.postMessage({ type: 'smart-subtitles-netflix-seek', page: page(), time }, location.origin);
    },
  });
})(globalThis);
