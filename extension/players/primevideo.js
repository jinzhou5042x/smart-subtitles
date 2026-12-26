// Prime Video. Everything that depends on Prime Video's web player is here and in
// capture/primevideo.js, which has the playback-data measurements (2026-12-14, desktop Chrome).
//
// The player inserts its ads into the title's <video>; the page-world script posts the title's
// parts on that element's timeline and the ad breaks between them (SubtitlePlayers.stitched), and
// marks the element (data-quill-subtitles-video): the show's trailer has a <video> of its own in
// the same player. Measured on the player:
// - it is laid over the page in div.dv-player-fullscreen: the <video> elements in
//   .atvwebplayersdk-video-surface, the controls beside them in .atvwebplayersdk-player-container
//   (0×0 once closed);
// - its own captions are spans .atvwebplayersdk-captions-text (with their dark backing);
// - the seek slider input[aria-label="Seek"] is on screen only with the rest of the controls, at
//   the bottom of the picture: our lines go above it;
// - the "Ad" label (.atvwebplayersdk-ad-timer-remaining-time) appears ~7 s after a break starts and
//   stays ~6 s after it ends: used only while the breaks are not known;
// - setting currentTime a little way within a part is followed by the player; a script jump of
//   40 minutes ended in "Video Unavailable" once (cause not known): we never seek out of the part.
globalThis.SubtitlePlayers.stitchedPlayer({
  id: 'primevideo', name: 'Prime Video', clockPolicy: 'primevideo-inserts-v1',
  nativeCaptions: '.atvwebplayersdk-captions-text',
  // capture/primevideo.js marks the title's element only while the player is open.
  video: '.atvwebplayersdk-video-surface video[data-quill-subtitles-video]',
  badge: '.atvwebplayersdk-ad-timer-remaining-time', badgeFallback: true, samePart: true,
  controlBarElement: () => document.querySelector('.atvwebplayersdk-player-container input[aria-label="Seek"]'),
});
