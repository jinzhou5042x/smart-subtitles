// A measurement, not a feature: when the player's own captions show and hide each line, compared
// with the times in the subtitle file. It answers "are we earlier or later than the player" with
// numbers from the page instead of an impression, on any service, without knowing its markup:
// the player's caption is found as the element whose text is the line the file says is on screen.
// It only reads, only while the viewer has the player's captions turned on, and stops after
// `limit` lines. The result is part of "Copy diagnostics"; nothing is drawn from it.
(function (scope) {
  const squeeze = text => String(text ?? '').replace(/\s+/g, '').toLowerCase();
  function* textNodes(node) {
    for (const child of Array.from(node.childNodes || [])) {
      if (child.nodeType === 3) { if (squeeze(child.nodeValue)) yield child; }
      else if (child.nodeType === 1) { yield* textNodes(child); if (child.shadowRoot) yield* textNodes(child.shadowRoot); }
    }
  }
  const median = values => { const sorted = [...values].sort((a, b) => a - b); return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : null; };
  const round = value => value === null ? null : Math.round(value * 1000) / 1000;
  function createProbe({ root = () => document.body, limit = 60 } = {}) {
    let region = null, searched = -Infinity, shown = null, searches = 0, found = 0;
    const lines = [];
    // The largest element whose whole text is this line: the caption region, which outlives a line.
    function find(wanted) {
      for (const node of textNodes(root())) {
        if (!wanted.includes(squeeze(node.nodeValue))) continue;
        let element = node.parentNode;
        while (element && squeeze(element.textContent) !== wanted && wanted.includes(squeeze(element.textContent))) element = element.parentNode;
        if (!element || squeeze(element.textContent) !== wanted) continue;
        while (element.parentNode && element.parentNode.nodeType === 1 && squeeze(element.parentNode.textContent) === wanted) element = element.parentNode;
        return element;
      }
      return null;
    }
    return {
      // Every frame: the subtitle time, all cues of the file, and the wall clock.
      sample(time, cues, now = Date.now()) {
        if (lines.length >= limit || !cues.length) return;
        if (region && region.isConnected === false) region = null;
        if (!region) {
          const current = cues.find(c => c.start <= time && time < c.end);
          // The player's own captions are usually off: after 20 searches that found nothing the
          // page is no longer walked (it costs a full DOM walk each time).
          if (!current || now - searched < 500 || searches - found >= 20) return;
          searched = now; searches++; region = find(squeeze(current.text));
          if (!region) return;
          found++;
        }
        const text = squeeze(region.textContent);
        if (text === (shown?.text || '')) return;
        // The player's line changed: close the one that was showing, open the one that appeared.
        if (shown?.cue) lines.push({ start: shown.at - shown.cue.start, end: time - shown.cue.end, gapAfter: shown.gapAfter });
        const cue = text ? cues.filter(c => squeeze(c.text) === text).sort((a, b) => Math.abs(a.start - time) - Math.abs(b.start - time))[0] : null;
        const next = cue && cues.find(c => c.start >= cue.end);
        shown = text ? { text, at: time, cue: cue && Math.abs(cue.start - time) < 5 ? cue : null, gapAfter: cue && next ? next.start - cue.end : Infinity } : null;
      },
      // Seconds relative to the file: positive = the player is later than the file's time.
      summary() {
        if (!lines.length) return { measured: 0, searches, found: !!region };
        const part = list => ({ lines: list.length, appears: round(median(list.map(l => l.start))), disappears: round(median(list.map(l => l.end))) });
        return { measured: lines.length, searches, found: !!region, all: part(lines), beforeAnotherLine: part(lines.filter(l => l.gapAfter <= 0.1)), beforeAPause: part(lines.filter(l => l.gapAfter > 0.1)),
          last: lines.slice(-12).map(l => [round(l.start), round(l.end), l.gapAfter === Infinity ? null : round(l.gapAfter)]) };
      },
    };
  }
  // Self-checks while a title plays, for "Copy diagnostics" and the overlay's dataset: signs that
  // the lines are out of step without the viewer having to notice it.
  // - drift: a jump of the title's clock by more than 2 s while the element plays on; and within a stretch of plain playback (no seek, no ad, no pause) the title's clock must
  //   move as the element's does; a clock calibrated from something else (a rounded timeline, a
  //   wrong manifest) shows up here as seconds gained or lost over 20 s;
  // - past the end: the title's clock beyond the title's length (a timeline from other media);
  // - player: the player's own captions, when they are on, appear more than 0.75 s away from the
  //   file's times (probe above, over at least 6 lines).
  // Nothing here changes what is shown.
  const STRETCH = 20, DRIFT = 0.5, JUMP = 2, BEYOND = 30, PLAYER = 0.75, PLAYER_LINES = 6;
  function createHealth() {
    let anchor = null, stretches = 0, beyond = 0;
    const drifts = [];
    return {
      // Every reading of the clock: the element's time, the title's (NaN when unknown), whether the
      // element is playing, the wall clock in ms, the playback rate and the title's length.
      sample({ media, title, playing, now = Date.now(), rate = 1, length = 0 }) {
        if (!playing || !Number.isFinite(media) || !Number.isFinite(title)) { anchor = null; return; }
        if (length > 0 && title > length + BEYOND) beyond++;
        if (!anchor) { anchor = { media, title, now }; return; }
        const moved = media - anchor.media, expected = (now - anchor.now) / 1000 * Math.max(rate, 0.1);
        // A jump (seek, a part change the clock does not know about, a stalled element) starts again.
        if (moved < 0 || moved > expected * 1.5 + 1) { anchor = { media, title, now }; return; }
        // The title's clock jumped while the element played on (measured 2026-12-14: another
        // manifest replaced the timeline, 49 s at once): reported at once, not after the stretch.
        const jumped = title - anchor.title - moved;
        if (Math.abs(jumped) > JUMP) { drifts.push(Math.round(jumped * 1000) / 1000); if (drifts.length > 20) drifts.shift(); anchor = { media, title, now }; return; }
        if (moved < STRETCH) return;
        const drift = jumped;
        stretches++;
        if (Math.abs(drift) > DRIFT) drifts.push(Math.round(drift * 1000) / 1000);
        if (drifts.length > 20) drifts.shift();
        anchor = { media, title, now };
      },
      // probe: SubtitleProbe's summary.
      report(probe) {
        const issues = [];
        if (drifts.length) issues.push('drift');
        if (beyond) issues.push('past-end');
        if (probe?.measured >= PLAYER_LINES && Math.abs(probe.all?.appears) > PLAYER) issues.push('player');
        return { ok: !issues.length, issues, stretches, drifts: [...drifts], beyond };
      },
    };
  }
  scope.SubtitleProbe = { createProbe, createHealth };
})(globalThis);
