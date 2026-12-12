const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });
const words = new Intl.Segmenter('en', { granularity: 'word' });

// Caption boundaries describe screen space and timing, not prose. Keep sentences intact
// and start the next paragraph at the first sentence ending at/after 100 words.
function paragraphs(cues) {
  const source = cues.map(cue => cue.text).join(' ').replace(/\s+/gu, ' ').replace(/ +([,.;:!?])/gu, '$1').trim();
  const blocks = [];
  let paragraph = [], count = 0;
  for (const { segment } of sentences.segment(source)) {
    const sentence = segment.trim();
    if (!sentence) continue;
    paragraph.push(sentence);
    for (const word of words.segment(sentence)) if (word.isWordLike) count++;
    const ending = sentence.replace(/["'”’»\)\]]+$/u, '');
    const abbreviation = /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|e\.g|i\.e|U\.S|U\.K)\.$/iu.test(ending) || /\b[A-Z]\.$/u.test(ending);
    if (count >= 100 && /[.!?。！？…]$/u.test(ending) && !abbreviation) {
      blocks.push(paragraph.join(' ')); paragraph = []; count = 0;
    }
  }
  if (paragraph.length) blocks.push(paragraph.join(' '));
  return blocks;
}

// Bilingual and timed exports retain cue pairing; plain originals read like prose.
export function bilingualText({ title = '', target = '', cues = [] }, { includeTimestamps = false, includeTranslation = false } = {}) {
  if (!cues.length) throw new Error('No subtitles to export yet. Play a video and wait for its subtitles.');
  // The tab title without the notification count YouTube puts first or the site name after it.
  const heading = title.trim().replace(/^\(\d+\+?\)\s*/, '').replace(/\s+[-|–—]\s+(YouTube|Netflix|HBO Max|Max|Peacock|Hulu|Disney\+|Apple TV\+?|Paramount\+)$/i, '').trim() || 'Smart Subtitles';
  const translated = cues.filter(cue => cue.translation?.trim()).length;
  const timestamp = seconds => {
    const ms = Math.max(0, Math.round(seconds * 1000)), pad = (value, width = 2) => String(value).padStart(width, '0');
    return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(ms % 1000, 3)}`;
  };
  const sorted = [...cues].sort((a, b) => a.start - b.start || a.end - b.end);
  // One block per subtitle, each with its own translation.
  const blocks = !includeTimestamps && !includeTranslation ? paragraphs(sorted) : sorted.map(cue => [
    ...(includeTimestamps ? [`[${timestamp(cue.start)} --> ${timestamp(cue.end)}]`] : []), cue.text,
    ...(includeTranslation ? [cue.translation?.trim() || '[Not translated yet]'] : []),
  ].join('\n'));
  const text = (blocks.join('\n\n') + '\n').replace(/\r\n?|\n/g, '\r\n');
  const name = Array.from(heading.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 140).join('');
  return { filename: `${name || 'Smart Subtitles'} - en${includeTranslation ? '-' + target : ''}.txt`, text, translated, total: cues.length, includeTranslation };
}
