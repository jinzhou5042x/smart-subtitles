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
globalThis.SubtitlePlayers.stitchedPlayer({
  id: 'hbomax', name: 'HBO Max', clockPolicy: 'hbomax-periods-v1',
  nativeCaptions: '[data-testid="caption_renderer_overlay"]',
  video: 'video[data-testid="VideoElement"]', largest: true, badge: '[data-testid="player-ux-ad-label"]',
});
