// YouTube desktop, 2026-10-27: #movie_player contains video.html5-main-video; its
// currentTime follows the native timeline. Native captions have no HTML TextTrack.
// The player's ad-showing/ad-interrupting flags are handled independently of media time.
(function (scope) {
  const P = scope.SubtitlePlayers;
  const root = () => document.querySelector('ytd-reel-video-renderer[is-active] .html5-video-player') || document.querySelector('#movie_player, .html5-video-player');
  const control = video => video.closest?.('.html5-video-player')?.querySelector('.ytp-play-button');
  P.register({
    id: 'youtube', name: 'YouTube', clockPolicy: 'youtube-media-v1',
    // YouTube's own captions, measured 2026-12-06 (.caption-window segments live inside it).
    nativeCaptions: '.ytp-caption-window-container',
    contentVideo() {
      const player = root();
      if (!player) return undefined;
      return [...player.querySelectorAll('video.html5-main-video')].filter(P.shown).sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width)[0];
    },
    adBreak() { const player = root(); return !!player && (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting')); },
    pause(video) { if (!video.paused) control(video)?.click(); if (!video.paused) video.pause(); },
    play(video) { if (video.paused) control(video)?.click(); return video.paused ? video.play() : Promise.resolve(); },
  });
})(globalThis);
