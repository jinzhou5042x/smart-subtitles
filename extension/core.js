// Shared by the isolated content script and Node tests. No dependencies.
(function (scope) {
  const hash = text => { let h = 2166136261; for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); };
  // Subtitle text as it is shown: markup tags (<i>, <c.yellow>, <v Bob>, <00:01.000>) removed, then
  // entities decoded once (so "&amp;lt;" stays "&lt;" and "I <3 you > me" keeps its words). Text a
  // parser already decoded (TTML) passes `decoded` and is only tidied.
  const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', lrm: '', rlm: '', hellip: '…', mdash: '—', ndash: '–' };
  const entity = (whole, name) => name[0] !== '#' ? (ENTITIES[name.toLowerCase()] ?? whole)
    : (code => Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole)(name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1)));
  function clean(text, { decoded = false } = {}) {
    let value = String(text);
    if (!decoded) value = value.replace(/<\/?[a-zA-Z][^<>]*>|<\d[\d:.]*>/g, '').replace(/&(#\d{1,7}|#[xX][\da-fA-F]{1,6}|[a-zA-Z]{2,8});/g, entity);
    return value.replace(/[\u200e\u200f]/g, '').replace(/[\t ]+/g, ' ').replace(/ *\n */g, '\n').trim();
  }
  // Sound labels are not dialogue: "[music]", "[Applause]", "(laughs)", "(UPBEAT MUSIC PLAYING)", "*sighs*", a lone "♪♪".
  // They broke sentences and came back translated ("[音乐]") (owner, 2026-12-12). Removed by form, not by word:
  // anything in square brackets except YouTube's bleeped word "[ __ ]"; a short *aside*; a short parenthesis without ? or !
  // at the start or end of a line (in the middle it is usually speech: "I'll come (if you want) later.").
  // A line left with no letters or digits, or with only a speaker's name ("MAN:"), goes too; lyrics with words stay.
  // Chinese captions write them in full-width brackets (【音乐】, （笑声）) or, in Bilibili's automatic captions, as
  // "♪ 音乐 ♪": a whole line of a few characters between notes is a label, a longer one is sung.
  const CHINESE_SOUND = /^[\s♪♫]*[【（(〔][^】）)〕\n]{1,8}[】）)〕][\s♪♫]*$|^\s*[♪♫]+\s*\p{Script=Han}{1,4}\s*[♪♫]+\s*$/u;
  function withoutSounds(text) {
    if (!/[[(*♪【（〔]/.test(text)) return text;
    if (/[【（〔]|[♪♫]\s*\p{Script=Han}/u.test(text)) text = text.split('\n').filter(line => !CHINESE_SOUND.test(line)).join('\n');
    if (!/[[(*♪]/.test(text)) return text;
    const lines = text.split('\n').map(line => {
      const rest = line
        .replace(/\[(?!\s*_+\s*\])[^[\]\n]{1,80}\]/g, '\u0000')
        .replace(/^([-–—]?\s*)\(([^()?!\n]{1,60})\)|\(([^()?!\n]{1,60})\)(?=[\s.]*$)/g, (whole, dash = '', first, last, at, all) =>
          (first ?? last).trim().split(/\s+/).length <= 6 && !(last && /\p{Lu}{2,}\s*$/u.test(all.slice(0, at))) ? dash + '\u0000' : whole)
        .replace(/\*([^*\n]{1,40})\*/g, (whole, inside) => inside.trim().split(/\s+/).length <= 4 ? '\u0000' : whole);
      if (rest === line) return line;
      // Only around what was taken out: "important [music] part" → "important part", "Okay [laughter], so" → "Okay, so".
      // A dialogue dash keeps its own spacing ("-[fencers] Ooh." → "-Ooh.", "- [sighs] Oliver." → "- Oliver.").
      const left = rest.replace(/^([-–—]\s*)\u0000[\u0000 ]*/, '$1')
        .replace(/ *\u0000[\u0000 ]*([,.!?;:…]?)/g, (_, mark) => mark || ' ')
        .replace(/^([-–—]?)\s*[,;:]\s*/, '$1 ').trim();
      // A speaker left with nothing to say ("MAN: [laughs]"); only here, so an all-caps line "AND THE WINNER IS:" stays.
      return /^[-–—\s]*\p{Lu}[\p{Lu}\d .'#-]*:$/u.test(left) ? '' : left;
    }).filter(line => /[\p{L}\p{N}]/u.test(line));
    // "- Ha!\n- [laughs]" leaves one speaker: the dialogue dash then reads as a stray mark.
    const result = lines.join('\n');
    return lines.length === 1 && result !== text ? result.replace(/^[-–—]\s*/, '') : result;
  }
  function cue(start, end, text) { text = withoutSounds(clean(text)); return { id: hash(`${start.toFixed(3)}|${end.toFixed(3)}|${text}`), start, end, text }; }
  function timestamp(s) { const p = s.replace(',', '.').split(':').map(Number); return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1]; }
  function ttmlTime(value, frameRate = 30, subFrameRate = 1, tickRate = 1) {
    let m = String(value).trim().match(/^(\d{2,}):(\d{2}):(\d{2})(?:\.(\d+)|:(\d{2,})(?:\.(\d+))?)?$/);
    if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + (m[4] ? Number('0.' + m[4]) : m[5] ? (Number(m[5]) + Number(m[6] || 0) / subFrameRate) / frameRate : 0);
    m = String(value).trim().match(/^(\d+(?:\.\d+)?)(h|m|s|ms|f|t)$/);
    return m ? Number(m[1]) * ({ h: 3600, m: 60, s: 1, ms: 0.001, f: 1 / frameRate, t: 1 / tickRate })[m[2]] : NaN;
  }
  function parseSubtitles(text) {
    if (text.length > 5_000_000) throw new Error('The subtitle file is larger than 5 MB');
    if (/X-TIMESTAMP-MAP/i.test(text)) throw new Error('Segmented subtitles carry their own clock; use the player subtitle track or a complete SRT/VTT file');
    const result = [];
    for (const block of text.replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '').split(/\n\s*\n/)) {
      if (/^(NOTE|STYLE|REGION)(\s|$)/.test(block)) continue;
      const lines = block.split('\n');
      const i = lines.findIndex(l => l.includes('-->')); if (i < 0) continue;
      const m = lines[i].match(/((?:\d+:)?\d{2}:\d{2}[.,]\d{3})\s*-->\s*((?:\d+:)?\d{2}:\d{2}[.,]\d{3})/);
      if (!m) continue;
      const c = cue(timestamp(m[1]), timestamp(m[2]), lines.slice(i + 1).join('\n'));
      if (c.text && c.end > c.start && c.end - c.start <= 120) result.push(c);
    }
    if (!result.length) throw new Error('No valid SRT/VTT subtitles found');
    return distinct(result);
  }
  // The same line written twice is kept once; two different lines whose 32-bit ids collide both stay, the later
  // one with an id of its own (ids key translations everywhere after this).
  function distinct(cues) {
    const seen = new Set(), ids = new Set(), out = [];
    for (const c of cues) {
      const key = `${c.start}|${c.end}|${c.text}`; if (seen.has(key)) continue; seen.add(key);
      let id = c.id; for (let n = 1; ids.has(id); n++) id = `${c.id}-${n}`;
      ids.add(id); out.push(id === c.id ? c : { ...c, id });
    }
    return out.sort((a, b) => a.start - b.start);
  }
  function active(cues, time) { return cues.filter(c => c.start <= time && time < c.end); }
  // What is on screen at `time`. Subtitles that follow one another are written a frame or two
  // apart (0.033 s in 482 of 694 changes of one episode, 2026-10-10); taking that gap literally
  // makes the lines blink off between them. The earlier subtitle is held through a gap of up to
  // `bridge` seconds. `linger` keeps a line on screen after its end while no other line has started:
  // the player's own measured linger (site.js), or longer so that a bilingual pair (twice the text
  // of the original alone) can be read to the end. The next line always replaces it.
  function onScreen(cues, time, { bridge = 0.1, linger = 0 } = {}) {
    const now = active(cues, time); if (now.length) return now;
    let ended = -Infinity, next = Infinity;
    for (const c of cues) { if (c.end <= time) ended = Math.max(ended, c.end); else if (c.start > time) next = Math.min(next, c.start); }
    return next - ended <= bridge || time - ended < linger ? cues.filter(c => c.end === ended) : [];
  }
  function mediaDuration(duration, timelineMax) {
    if (Number.isFinite(duration) && duration > 0) return duration;
    const fallback = Number(timelineMax);
    return Number.isFinite(fallback) && fallback > 0 ? fallback : 0;
  }
  // A subtitle file belongs to the whole title when its last line ends in the title's final third
  // and not after it. Without a known length nothing qualifies.
  function coversTitle(cues, seconds) {
    return seconds > 0 && cues.length > 0 && cues.at(-1).end >= seconds * 0.65 && cues.at(-1).end <= seconds + 30;
  }
  function pictureRect(rect, videoWidth, videoHeight, fit = 'contain', aspect = 0) {
    let { left, top, width, height } = rect;
    if (!(videoWidth > 0 && videoHeight > 0 && width > 0 && height > 0)) return { left, top, width, height };
    if (fit === 'contain' || fit === 'scale-down') {
      const scale = Math.min(width / videoWidth, height / videoHeight, fit === 'scale-down' ? 1 : Infinity);
      const w = videoWidth * scale, h = videoHeight * scale;
      left += (width - w) / 2; top += (height - h) / 2; width = w; height = h;
    }
    if (aspect > width / height && (fit === 'contain' || fit === 'scale-down')) {
      const h = width / aspect; top += (height - h) / 2; height = h;
    }
    return { left, top, width, height };
  }
  // The part of `rect` inside `clip` (the element that crops the picture); `rect` itself if they do not overlap.
  function cropRect(rect, clip) {
    const left = Math.max(rect.left, clip.left), top = Math.max(rect.top, clip.top);
    const right = Math.min(rect.left + rect.width, clip.left + clip.width), bottom = Math.min(rect.top + rect.height, clip.top + clip.height);
    return right > left && bottom > top ? { left, top, width: right - left, height: bottom - top } : rect;
  }
  // Language labels in Hulu's metadata are missing or keyed in ways that are easy to miss, so the
  // source file is checked by its text. English dialogue is about a third common English function
  // words. A file is 'other' only when it is clearly another language: common words of a frequent
  // Hulu subtitle language, or mostly non-Latin letters. Anything undecided ('unknown', e.g. mostly
  // lyrics, names or sound effects) is treated as English. Bracketed labels are ignored.
  const words = list => new Set(list.split(' '));
  const ENGLISH_WORDS = words("the and you to is it that of what this with have are was your for not but just know can don't i'm it's we they she my do be all so get got there like right yeah okay hey gonna want would will he's that's i you're what's there's didn't can't won't let's");
  const OTHER_WORDS = [
    words('que de el la los las es por para con una pero está qué sí del muy cómo también eso esto estoy tengo'),
    words('je tu il elle est pas les des une que qui vous nous avec pour dans mais être fait suis très'),
    words('ich du er sie ist nicht das die der und ein eine mit auf für sind wir ihr was wie aber'),
    words('que não você eu ele ela uma com para mas está isso muito aqui então também tem'),
    words('che non sono il di una per con questo è ma cosa sei come anche ho ci')
  ];
  function analyse(cues) {
    let letters = 0, latin = 0, han = 0, total = 0, english = 0;
    const other = OTHER_WORDS.map(() => 0);
    for (const c of cues.slice(0, 600)) {
      const text = c.text.toLowerCase().replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/’/g, "'");
      for (const ch of text) if (/\p{L}/u.test(ch)) { letters++; if (/\p{Script=Latin}/u.test(ch)) latin++; else if (/\p{Script=Han}/u.test(ch)) han++; }
      for (const word of text.match(/[\p{L}']+/gu) || []) {
        total++; if (ENGLISH_WORDS.has(word)) english++;
        OTHER_WORDS.forEach((set, i) => { if (set.has(word)) other[i]++; });
      }
    }
    return { english: total ? english / total : 0, other: total ? Math.max(...other) / total : 0, nonLatin: letters ? 1 - latin / letters : 0, han: letters ? han / letters : 0 };
  }
  // 'en', 'zh' (Chinese: mostly Han characters; Japanese has kana besides), 'other' (clearly another language) or
  // 'unknown' (treated as English).
  function sourceLanguage(cues) {
    const { english, other, nonLatin, han } = analyse(cues);
    if (english >= 0.15 && english >= other) return 'en';
    if (han > 0.8) return 'zh';
    if (other >= 0.15 || nonLatin > 0.5) return 'other';
    return 'unknown';
  }
  scope.SubtitleCore = { hash, clean, cue, distinct, ttmlTime, parseSubtitles, onScreen, mediaDuration, coversTitle, pictureRect, cropRect, sourceLanguage };
})(globalThis);
