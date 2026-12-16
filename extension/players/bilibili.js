// Bilibili, measured 2026-12-16 (www.bilibili.com/video/…): the video plays in .bpx-player-video-wrap > video, and
// its currentTime is the video's time, so the clock is the ordinary html5 one. The player's own subtitles are drawn
// in .bpx-player-subtitle-wrap. Its controls are .bpx-player-control-bottom; while they are hidden the player's
// root (.bpx-player-container) has data-ctrl-hidden="true".
(function (scope) {
  const P = scope.SubtitlePlayers;
  P.register({
    id: 'bilibili', name: 'Bilibili', clockPolicy: 'bilibili-media-v1',
    nativeCaptions: '.bpx-player-subtitle-wrap',
    contentVideo() { const video = document.querySelector('.bpx-player-video-wrap video'); return video && P.shown(video) ? video : undefined; },
    controlBarElement(video) {
      const root = video?.closest('.bpx-player-container');
      return root && root.dataset.ctrlHidden !== 'true' ? root.querySelector('.bpx-player-control-bottom') : null;
    },
  });
})(globalThis);
