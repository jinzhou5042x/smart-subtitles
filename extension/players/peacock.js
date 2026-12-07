// Peacock. Everything that depends on Peacock's web player is here and in capture/peacock.js,
// which has the measurements (2026-12-06, desktop Chrome, an ad-supported account).
//
// Ads are stitched into the stream on the server, so the <video>'s currentTime runs through them.
// The page-world script posts the episode's parts on that timeline (SubtitlePlayers.stitched);
// anywhere else an ad is playing and nothing is shown. The subtitle files use the episode's time,
// so the same translations serve every viewing whatever ads are inserted. Seeking goes through
// Peacock's own controller, on the episode's time (setting currentTime would leave Peacock's clock
// and ad tracking behind).
(function (scope) {
  const P = scope.SubtitlePlayers, win = scope.window;
  const timeline = P.stitched('smart-subtitles-peacock-timeline');
  const page = () => globalThis.SubtitleSites.pageKey(location.href);
  // The timeline is posted while subtitles are on; ask once at load (after an extension reload).
  win?.postMessage?.({ type: 'smart-subtitles-peacock-hello' }, location.origin);
  // Peacock's own ad marker, measured 2026-12-06: the player overlay gains an adBreakActive-* class.
  const badge = () => !!document.querySelector('[data-testid="overlay"][class*="adBreakActive"]');
  P.register({
    id: 'peacock', name: 'Peacock', clockPolicy: 'peacock-periods-v1',
    // Peacock's own subtitles, measured 2026-12-06 (cues from a hidden "TAPE Text Track").
    nativeCaptions: '[data-testid="video-component"] > div[class^="subtitles-"]',
    contentVideo: () => [...document.querySelectorAll('[data-testid="video-component"] video')].find(P.shown) || P.largestVideo(),
    adBreak() { return badge() || timeline.inAd(this.contentVideo()?.currentTime); },
    timelineSeconds: () => timeline.duration(),
    titleSeconds() { return this.timelineSeconds() || 0; },
    subtitleTime(video) { return !video || video.seeking || badge() ? NaN : timeline.titleTime(video.currentTime); },
    clockState: video => ({ mediaTime: video?.currentTime, ...timeline.state(), ad: badge() }),
    // `time` is the episode's time, as the subtitle files have it; Peacock plays any ad break on the way.
    seek(video, time) { win?.postMessage({ type: 'smart-subtitles-peacock-seek', page: page(), time }, location.origin); },
  });
})(globalThis);
