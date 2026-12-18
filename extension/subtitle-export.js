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

// Chinese subtitles (Bilibili's automatic ones: short clauses without punctuation, back to back): no word spaces to
// count and often no sentence ends, so a paragraph ends after about 120 characters at a sentence end or a pause
// between lines (0.8 s), and at the latest after 300 characters. Lines are joined with a space unless one ends in
// punctuation; no punctuation is added.
const HAN = /\p{Script=Han}/gu;
const isChinese = cues => { const text = cues.map(c => c.text).join(''); const han = (text.match(HAN) || []).length; return han > 0.5 * (text.match(/\p{L}/gu) || []).length; };
const joinChinese = parts => parts.reduce((out, part) => !out ? part : /[，。！？；：、…」』”）,.!?;:]$/u.test(out) ? out + part : `${out} ${part}`, '');
function chineseParagraphs(cues) {
  const blocks = []; let parts = [], size = 0;
  cues.forEach((cue, i) => {
    const text = cue.text.replace(/\s+/gu, ' ').trim(); if (!text) return;
    parts.push(text); size += (text.match(HAN) || []).length;
    const next = cues[i + 1], pause = next ? next.start - cue.end >= 0.8 : true;
    if (size >= 300 || (size >= 120 && (pause || /[。！？…」』”]$/u.test(text)))) { blocks.push(joinChinese(parts)); parts = []; size = 0; }
  });
  if (parts.length) blocks.push(joinChinese(parts));
  return blocks;
}

// Bilingual and timed exports retain cue pairing; plain originals read like prose.
export function bilingualText({ title = '', target = '', cues = [] }, { includeTimestamps = false, includeTranslation = false } = {}) {
  if (!cues.length) throw new Error('No subtitles to export yet. Play a video and wait for its subtitles.');
  // The tab title without the notification count YouTube puts first or the site name after it.
  const heading = title.trim().replace(/^\(\d+\+?\)\s*/, '').replace(/\s+[-|–—]\s+(YouTube|Netflix|HBO Max|Max|Peacock|Hulu|Disney\+|Apple TV\+?|Paramount\+)$/i, '').replace(/_哔哩哔哩_bilibili$/i, '').trim() || 'Quill Subtitles';
  const translated = cues.filter(cue => cue.translation?.trim()).length;
  const timestamp = seconds => {
    const ms = Math.max(0, Math.round(seconds * 1000)), pad = (value, width = 2) => String(value).padStart(width, '0');
    return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(ms % 1000, 3)}`;
  };
  const sorted = [...cues].sort((a, b) => a.start - b.start || a.end - b.end);
  // One block per subtitle, each with its own translation.
  const chinese = isChinese(sorted);
  const blocks = !includeTimestamps && !includeTranslation ? (chinese ? chineseParagraphs(sorted) : paragraphs(sorted)) : sorted.map(cue => [
    ...(includeTimestamps ? [`[${timestamp(cue.start)} --> ${timestamp(cue.end)}]`] : []), cue.text,
    ...(includeTranslation ? [cue.translation?.trim() || '[Not translated yet]'] : []),
  ].join('\n'));
  const text = (blocks.join('\n\n') + '\n').replace(/\r\n?|\n/g, '\r\n');
  const name = Array.from(heading.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 140).join('');
  return { filename: `${name || 'Quill Subtitles'} - ${chinese ? 'zh' : 'en'}${includeTranslation ? '-' + target : ''}.txt`, text, translated, total: cues.length, includeTranslation };
}
