// What a translator receives: whole sentences, never parts of one. Subtitle files split sentences
// across lines ("I don't think we should" / "go there tonight."), and a model asked to return one
// translation per line has to cut its sentence back into those pieces: it moves words to the wrong
// line, merges lines or returns too few. So consecutive lines of one sentence are sent as one unit,
// and every line of that sentence shows the unit's translation. Which lines belong together is
// decided here, by the same rule for the page (batches) and the background (requests).
(function (scope) {
  const SENTENCE_END = /(?:[.?!…♪]|[。？！])["'”’)\]»]*$/;
  const NEW_SPEAKER = /^(?:>>|[-–—]\s|\[|\()/;
  const GAP = 1.5, MAX_LINES = 4, MAX_CHARS = 400;
  // Signs that a line goes on: the next one starts in lower case ("…we should" / "go there"), this
  // one ends on a comma-like mark, or both meet on an ellipsis ("I was going to..." / "...say it").
  // Without such a sign lines stay apart, as they always were: files without punctuation are not
  // merged into long blocks, and "I should" / "I said." is not guessed at.
  const OPEN_END = /[,;:–—-]["'”’)\]»]*$/, LOWER_START = /^["'“‘(]*\p{Ll}/u, ELLIPSIS_START = /^["'“‘]*(?:\.\.\.|…)/;
  // Whether line `b` carries on the sentence line `a` leaves open.
  function continues(a, b) {
    if (!a || !b || b.start - a.end > GAP || b.start < a.start) return false;
    const text = a.text.trim(), next = b.text.trim();
    if (ELLIPSIS_START.test(next)) return /(?:\.\.\.|…)["'”’]*$/.test(text);
    if (SENTENCE_END.test(text) || NEW_SPEAKER.test(next)) return false;
    return LOWER_START.test(next) || OPEN_END.test(text);
  }
  // `cues` in track order; lines next to each other in `cues` may join. Returns arrays of cues.
  function units(cues, adjacent = () => true) {
    const groups = [];
    for (const cue of cues) {
      const group = groups.at(-1), last = group?.at(-1);
      const length = group ? group.reduce((n, c) => n + c.text.length + 1, 0) : 0;
      if (group && group.length < MAX_LINES && length + cue.text.length <= MAX_CHARS && adjacent(last, cue) && continues(last, cue)) group.push(cue);
      else groups.push([cue]);
    }
    return groups;
  }
  // The request a translator gets (one item per sentence, with its first line's ID) and how its
  // answer becomes one segment per line again.
  function toUnits(cues) {
    const groups = units(cues);
    return {
      cues: groups.map(g => ({ id: g[0].id, text: g.map(c => c.text.trim()).join(' '), start: g[0].start, end: g.at(-1).end })),
      expand: segments => groups.flatMap((g, i) => g.map(c => ({ sourceIds: [c.id], text: segments[i].text, start: c.start, end: c.end }))),
    };
  }
  scope.SubtitleUnits = { continues, units, toUnits, MAX_LINES };
})(globalThis);
