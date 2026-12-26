// iQIYI international, measured 2026-12-25 (www.iq.com/play/…): the episode plays in the player's root
// [data-player-hook=container] as a <video> fed by a blob: (MSE) and its currentTime is the episode's time.
// Ads play in Google IMA's own <video> elements inside [data-player-hook=adcontainer], while the episode's
// element waits paused. iQIYI draws its subtitles in [data-player-hook=subtitleelem] (.subtitle_text). Its
// controls are [data-player-hook=bottom], with the class iqp-bottom-hide while hidden.
(function (scope) {
  const P = scope.SubtitlePlayers;
  const ROOT = '[data-player-hook="container"]';
  P.register({
    id: 'iqiyi', name: 'iQIYI', clockPolicy: 'iqiyi-media-v1',
    nativeCaptions: '[data-player-hook="subtitleelem"]',
    contentVideo() {
      const video = [...document.querySelectorAll(`${ROOT} video`)].find(v => !v.closest('[data-player-hook="adcontainer"]') && v.src.startsWith('blob:'));
      return video && P.shown(video) ? video : undefined;
    },
    adBreak: () => [...document.querySelectorAll('[data-player-hook="adcontainer"] video')].some(v => !v.paused && v.getBoundingClientRect().width > 0),
    controlBarElement(video) {
      const bar = video?.closest(ROOT)?.querySelector('[data-player-hook="bottom"]');
      return bar && !bar.classList.contains('iqp-bottom-hide') ? bar : null;
    },
  });
})(globalThis);
