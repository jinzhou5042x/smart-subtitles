// Peacock. Everything that depends on Peacock's web player is here and in capture/peacock.js,
// which has the measurements (2026-12-06, desktop Chrome, an ad-supported account).
//
// Ads are stitched into the stream on the server, so the <video>'s currentTime runs through them.
// The page-world script posts the episode's parts on that timeline (SubtitlePlayers.stitched);
// anywhere else an ad is playing and nothing is shown. The subtitle files use the episode's time,
// so the same translations serve every viewing whatever ads are inserted. Seeking goes through
// Peacock's own controller, on the episode's time (setting currentTime would leave Peacock's clock
// and ad tracking behind).
globalThis.SubtitlePlayers.stitchedPlayer({
  id: 'peacock', name: 'Peacock', clockPolicy: 'peacock-periods-v1',
  nativeCaptions: '[data-testid="video-component"] > div[class^="subtitles-"]',
  video: '[data-testid="video-component"] video', largest: true,
  badge: '[data-testid="overlay"][class*="adBreakActive"]', seekInPage: true,
});
