// Peacock. Everything that depends on Peacock's web player is here and in capture/peacock.js,
// which has the measurements (2026-12-06, desktop Chrome, an ad-supported account).
//
// Ads are stitched into the stream on the server, so the <video>'s currentTime runs through them.
// The page-world script posts the episode's parts on that timeline, from the manifest the player
// loaded: { start, end } on the element and `offset`, where the part starts in the episode. The
// episode's time is offset + (currentTime - start) inside a part; anywhere else an ad is playing
// and nothing is shown. The subtitle files use the episode's time, so the same translations serve
// every viewing whatever ads are inserted. Seeking goes through Peacock's own controller, on the
// episode's time (setting currentTime would leave Peacock's clock and ad tracking behind).
(function (scope) {
  const P = scope.SubtitlePlayers, win = scope.window;
  let timeline = null;
  const page = () => globalThis.SubtitleSites.pageKey(location.href);
  win?.addEventListener?.('message', event => {
    if (event.source !== win || event.origin !== location.origin || event.data?.type !== 'smart-subtitles-peacock-timeline') return;
    const d = event.data;
    if (d.page !== page() || !Array.isArray(d.periods) || !d.periods.length || d.periods.length > 400) return;
    const periods = d.periods.filter(p => [p.start, p.end, p.offset].every(Number.isFinite) && p.end > p.start && p.offset >= 0).sort((a, b) => a.start - b.start);
    if (periods.length) timeline = { page: d.page, periods, duration: Number(d.duration) > 0 ? Number(d.duration) : 0 };
  });
  // The timeline is posted while subtitles are on; ask once at load (after an extension reload).
  win?.postMessage?.({ type: 'smart-subtitles-peacock-hello' }, location.origin);
  const known = () => timeline?.page === page() ? timeline : null;
  const part = time => known()?.periods.find(p => time >= p.start && time < p.end) || null;
  // Peacock's own ad marker, measured 2026-12-06: the player overlay gains an adBreakActive-* class.
  const badge = () => !!document.querySelector('[data-testid="overlay"][class*="adBreakActive"]');
  P.register({
    id: 'peacock', name: 'Peacock', clockPolicy: 'peacock-periods-v1',
    // Peacock's own subtitles, measured 2026-12-06 (cues from a hidden "TAPE Text Track").
    nativeCaptions: '[data-testid="video-component"] > div[class^="subtitles-"]',
    contentVideo: () => [...document.querySelectorAll('[data-testid="video-component"] video')].find(P.shown) || P.largestVideo(),
    adBreak() {
      if (badge()) return true;
      const video = this.contentVideo();
      return !!known() && !!video && Number.isFinite(video.currentTime) && !part(video.currentTime);
    },
    timelineSeconds: () => known()?.duration || null,
    titleSeconds() { return this.timelineSeconds() || 0; },
    subtitleTime(video) {
      if (!video || video.seeking || badge() || !Number.isFinite(video.currentTime)) return NaN;
      const found = part(video.currentTime);
      return found ? found.offset + video.currentTime - found.start : NaN;
    },
    clockState: video => ({ mediaTime: video?.currentTime, parts: known()?.periods.length ?? 0, episode: known()?.duration ?? null, ad: badge() }),
    // `time` is the episode's time, as the subtitle files have it; Peacock plays any ad break on the way.
    seek(video, time) { win?.postMessage({ type: 'smart-subtitles-peacock-seek', page: page(), time }, location.origin); },
  });
})(globalThis);
