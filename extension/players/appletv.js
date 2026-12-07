// Apple TV. Everything that depends on Apple TV's web player is here and in capture/appletv.js,
// which has the playlist measurements (2026-12-07, desktop Chrome).
//
// The stream is one timeline in parts (an Apple TV logo, a promo, the episode, end cards); the
// page-world script posts where the episode is on the <video>'s timeline (SubtitlePlayers.stitched),
// and the subtitle file uses the episode's own time. Outside the episode nothing is shown and the
// popup waits as for ads. Measured on the player:
// - it plays in a modal <dialog class="playback-view"> (the top layer): an overlay outside it is
//   covered, so ours goes inside it (or in the full-screen element);
// - the <video> is video#apple-music-video-player, filling the dialog (object-fit: contain);
// - Apple's own subtitles are that <video>'s text track, drawn by the browser: ::cue hides them;
// - setting currentTime is safe: the player follows.
(function (scope) {
  const P = scope.SubtitlePlayers, win = scope.window;
  const timeline = P.stitched('smart-subtitles-appletv-timeline');
  win?.postMessage?.({ type: 'smart-subtitles-appletv-hello' }, location.origin);
  const dialog = () => document.querySelector('dialog.playback-view[open]');
  P.register({
    id: 'appletv', name: 'Apple TV', clockPolicy: 'appletv-parts-v1',
    nativeCaptions: 'video#apple-music-video-player::cue',
    contentVideo: () => [...(dialog()?.querySelectorAll('video') || [])].find(P.shown),
    overlayParent: () => document.fullscreenElement || dialog() || document.body,
    adBreak() { return timeline.inAd(this.contentVideo()?.currentTime); },
    timelineSeconds: () => timeline.duration(),
    titleSeconds() { return this.timelineSeconds() || 0; },
    subtitleTime(video) { return !video || video.seeking ? NaN : timeline.titleTime(video.currentTime); },
    clockState: video => ({ mediaTime: video?.currentTime, ...timeline.state() }),
    seek(video, time, mediaTime) {
      const target = timeline.mediaTime(time);
      video.currentTime = Number.isFinite(target) ? target : mediaTime;
    },
  });
})(globalThis);
