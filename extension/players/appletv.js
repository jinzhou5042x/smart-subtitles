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
{
  // An empty 0×0 playback dialog stays open on every page (is-initial-load): not playback.
  const dialog = () => { const d = document.querySelector('dialog.playback-view[open]'); return d && d.getBoundingClientRect().width > 0 ? d : null; };
  globalThis.SubtitlePlayers.stitchedPlayer({
    id: 'appletv', name: 'Apple TV', clockPolicy: 'appletv-parts-v1',
    nativeCaptions: 'video#apple-music-video-player::cue',
    video: 'video', within: dialog,
    overlayParent: () => document.fullscreenElement || dialog() || document.body,
  });
}
