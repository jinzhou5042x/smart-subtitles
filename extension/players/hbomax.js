// HBO Max. Everything that depends on HBO Max's web player is here and in capture/hbomax.js,
// which has the manifest measurements (2026-12-07, desktop Chrome, Basic with Ads).
//
// Ads are stitched into the stream on the server; the page-world script posts the episode's parts
// on the <video>'s timeline and the ad periods (SubtitlePlayers.stitched). Between the parts is an
// ad, or after the episode a preview or featurette: nothing is shown there. Measured on the player:
// - the <video> is [data-testid="VideoElement"], filling the player (object-fit: contain);
// - during an ad, [data-testid="player-ux-ad-label"] ("Ad 1 of 3") is in the page;
// - the player's own captions are drawn in [data-testid="caption_renderer_overlay"];
// - setting currentTime moves the player's clock, captions and ad markers with it.
(function (scope) {
  const P = scope.SubtitlePlayers, win = scope.window;
  const timeline = P.stitched('smart-subtitles-hbomax-timeline');
  win?.postMessage?.({ type: 'smart-subtitles-hbomax-hello' }, location.origin);
  const badge = () => !!document.querySelector('[data-testid="player-ux-ad-label"]');
  P.register({
    id: 'hbomax', name: 'HBO Max', clockPolicy: 'hbomax-periods-v1',
    nativeCaptions: '[data-testid="caption_renderer_overlay"]',
    contentVideo: () => [...document.querySelectorAll('video[data-testid="VideoElement"]')].find(P.shown) || P.largestVideo(),
    adBreak() { return badge() || timeline.inAd(this.contentVideo()?.currentTime); },
    timelineSeconds: () => timeline.duration(),
    titleSeconds() { return this.timelineSeconds() || 0; },
    subtitleTime(video) { return !video || video.seeking || badge() ? NaN : timeline.titleTime(video.currentTime); },
    clockState: video => ({ mediaTime: video?.currentTime, ...timeline.state(), ad: badge() }),
    // `time` is the episode's time; the part that holds it gives the element's time, so a line
    // in another part than the one playing lands right too.
    seek(video, time, mediaTime) {
      const target = timeline.mediaTime(time);
      video.currentTime = Number.isFinite(target) ? target : mediaTime;
    },
  });
})(globalThis);
