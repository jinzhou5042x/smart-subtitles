// YouTube desktop, 2026-10-27: #movie_player contains video.html5-main-video; its
// currentTime follows the native timeline. Native captions have no HTML TextTrack.
// The player's ad-showing/ad-interrupting flags are handled independently of media time.
(function (scope) {
  const P = scope.SubtitlePlayers;
  // The Shorts player stays in the page after leaving Shorts; a hover preview is a player too.
  // Shorts, measured 2026-12-12: one div#shorts-player.html5-video-player in ytd-reel-video-renderer-cow
  // (earlier: one player per ytd-reel-video-renderer, the shown one [is-active]).
  const root = () => (location.pathname.startsWith('/shorts/') && document.querySelector('#shorts-player.html5-video-player, ytd-reel-video-renderer[is-active] .html5-video-player')) || document.querySelector('#movie_player') || document.querySelector('.html5-video-player');
  const control = video => video.closest?.('.html5-video-player')?.querySelector('.ytp-play-button');
  P.register({
    id: 'youtube', name: 'YouTube', clockPolicy: 'youtube-media-v1',
    // YouTube's own captions, measured 2026-12-06 (.caption-window segments live inside it).
    nativeCaptions: '.ytp-caption-window-container',
    // The control bar, only while shown (the player has .ytp-autohide while it is hidden).
    // The bar of this video's own player (a hover preview has another), unless it is hidden.
    controlBarElement(video) {
      const player = video?.closest('.html5-video-player');
      return player && !player.classList.contains('ytp-autohide') ? player.querySelector('.ytp-chrome-bottom') : null;
    },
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
