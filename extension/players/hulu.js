// Hulu. Everything that depends on Hulu's web player is in this file.
//
// Hulu plays the title in a dedicated element, #content-video-player, whose currentTime already
// is the subtitle track's time; ads play in a separate element. The integer UI timeline is less
// precise and must never introduce an offset (incident of 2026-10-06), so the clock is the
// ordinary html5 one: nothing to calibrate, nothing to restore after a reload.
(function (scope) {
  const P = scope.SubtitlePlayers, ads = P.adWatcher();
  P.register({
    id: 'hulu', name: 'Hulu', clockPolicy: 'hulu-media-v1',
    // During player replacement, do not mistake the intro or ad video for the content.
    contentVideo() { const content = document.querySelector('#content-video-player'); return content && P.shown(content) ? content : undefined; },
    // The controls (title, timeline, buttons), measured 2026-12-12: always in the page; hidden by
    // their parent's opacity, so the panel counts only while that parent shows.
    controlBarElement() {
      const fade = document.querySelector('.ControlsContainer__transition');
      return fade && P.shown(fade) ? fade.querySelector('.ControlsContainer__panel') : null;
    },
    // A pre-roll or mid-roll ad break. The episode stands still meanwhile and its subtitles stay
    // hidden; a paused ad that is still on screen counts too, so subtitles never cover an ad.
    adBreak: () => ads.observe(),
    // The player's timeline length in seconds; some titles report video.duration as Infinity.
    timelineSeconds: () => document.querySelector('.Timeline__slider[aria-label="Timeline"]')?.getAttribute('aria-valuemax'),
  });
})(globalThis);
