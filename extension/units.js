// What a translator receives: every subtitle on its own, so each line on screen shows exactly its
// own translation (owner, 2026-12-01: "每条字幕必须单独翻译，严格对应"). Lines are no longer joined into
// sentences: a joined sentence showed one long translation, unchanged, for up to four lines.
// The page (batches) and the background (requests) both go through here.
(function (scope) {
  const MAX_LINES = 1;
  // `cues` in track order. Returns arrays of cues, one cue each.
  function units(cues) { return cues.map(cue => [cue]); }
  // The request a translator gets (one item per subtitle) and its answer as one segment per line.
  function toUnits(cues) {
    return {
      cues: cues.map(c => ({ id: c.id, text: c.text.trim(), start: c.start, end: c.end })),
      expand: segments => cues.map((c, i) => ({ sourceIds: [c.id], text: segments[i].text, start: c.start, end: c.end })),
    };
  }
  scope.SubtitleUnits = { units, toUnits, MAX_LINES };
})(globalThis);
