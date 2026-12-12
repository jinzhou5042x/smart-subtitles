// Paramount+. Everything that depends on Paramount+'s web player is here and in
// capture/paramount.js, which has the manifest measurements (2026-12-11, desktop Chrome).
//
// Ads are stitched into the stream on the server; the page-world script posts the title's parts on
// the <video>'s timeline and the ad periods (SubtitlePlayers.stitched). Measured on the player:
// - the <video> is inside <cbsplayer> (.aa-player-skin), filling the player;
// - its own subtitles are drawn in .aa-player-skin-cc-renderer-container;
// - setting currentTime moves Paramount+'s clock and its own subtitles with it.
globalThis.SubtitlePlayers.stitchedPlayer({
  id: 'paramount', name: 'Paramount+', clockPolicy: 'paramount-periods-v1',
  nativeCaptions: '.aa-player-skin-cc-renderer-container',
  video: '.aa-player-skin video', largest: true,
});
