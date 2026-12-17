// Subtitle tracks: what was found for the title on screen and which one is used.
// No DOM and no service-specific knowledge; the player adapter only says how long the title is.
//
// A track is { name, language, detected, declared, cues, duration, timeOrigin, fingerprint }:
//   declared  the player's own data named this file as a subtitle track (playback metadata, a
//             manifest, a <track>), as opposed to a response that merely looked like subtitles
//   duration  the length of the track's complete playlist in seconds, 0 for a single file
//   detected  'en', 'zh', 'other' or 'unknown', judged from the text (labels are often missing or wrong)
(function (scope) {
  const C = scope.SubtitleCore;
  const labeledEnglish = track => /^en(?:[-_]|$)/i.test(track.language || '');
  const xmlText = text => /^\s*(<\?xml|<(?:\w+:)?tt[\s>])/i.test(text);

  // Parses a captured file into a track. `parseXml` is the page's XML parser (TTML only).
  function parse(text, { name = '', language = '', duration = 0, timeOrigin = 0, declared = false, automatic = false } = {}, parseXml) {
    language = String(language || '').slice(0, 40);
    if (/^english$/i.test(language)) language = 'en';
    let cues;
    if (xmlText(text)) {
      const xml = parseXml(text);
      if (!xml || xml.querySelector('parsererror')) throw new Error('Invalid TTML');
      language ||= xml.documentElement.getAttribute('xml:lang') || '';
      cues = scope.SubtitleTTML.parseTTML(xml);
    } else cues = C.parseSubtitles(text);
    if (cues.length > 20000) throw new Error('Too many subtitle entries');
    return {
      name: String(name).slice(0, 150), language, detected: C.sourceLanguage(cues), declared: declared === true, automatic: automatic === true, cues, fingerprint: C.hash(text),
      duration: Number.isFinite(duration) && duration > 0 && duration < 86400 ? duration : 0,
      timeOrigin: Number.isFinite(timeOrigin) && Math.abs(timeOrigin) < 100000 ? timeOrigin : 0
    };
  }
  // A native text track of the <video>, read without touching its mode.
  function fromTextTrack(textTrack) {
    // A cue listed twice has one id: kept once.
    const cues = [...new Map([...textTrack.cues].map(c => C.cue(c.startTime, c.endTime, c.text || '')).filter(c => c.text && c.end > c.start && c.end - c.start <= 120).map(c => [c.id, c])).values()].sort((a, b) => a.start - b.start);
    return { name: 'text track', language: textTrack.language || '', detected: C.sourceLanguage(cues), declared: true, cues, duration: 0, timeOrigin: 0, fingerprint: C.hash(JSON.stringify(cues)) };
  }
  // Why each track is or is not usable; `titleSeconds(track)` comes from the player adapter. `source`: the site's
  // subtitle language (sites.js): Chinese text counts only where Chinese is the source, English only elsewhere.
  // The source language is detected (owner, 2026-12-16: "source 是 auto"): English or Chinese anywhere, the site's
  // own subtitle language first; any other language is not read.
  const wrongLanguage = track => track.detected === 'other';
  const inSiteLanguage = (track, source) => (track.detected === 'zh') === (source === 'zh');
  function assess(tracks, titleSeconds, source = 'en') {
    return tracks.map(track => {
      const seconds = Number(titleSeconds(track)) || 0;
      const completeDuration = track.declared && track.duration >= seconds * 0.95 && track.duration <= seconds + 30;
      const reason = !track.cues.length ? 'empty' : wrongLanguage(track) ? 'another language' : !seconds ? 'title length unknown' : !(completeDuration || C.coversTitle(track.cues, seconds)) ? 'does not cover the title' : '';
      return { track, seconds, usable: !reason, reason };
    });
  }
  // The title's English subtitles: declared tracks first, manual ahead of automatic, then English
  // by text, English by label, and finally the fullest track (usually SDH).
  function choose(tracks, titleSeconds, source = 'en') {
    const rank = t => [Number(inSiteLanguage(t, source)), Number(t.declared), Number(!t.automatic), Number(t.detected === 'en'), Number(labeledEnglish(t)), t.cues.length];
    return assess(tracks, titleSeconds, source).filter(a => a.usable).map(a => a.track)
      .sort((a, b) => { const x = rank(a), y = rank(b); for (let i = 0; i < x.length; i++) if (y[i] !== x[i]) return y[i] - x[i]; return 0; })[0] || null;
  }
  // The same judgement as a list for diagnostics.
  function describe(tracks, titleSeconds, selected, source = 'en') {
    return assess(tracks, titleSeconds, source).map(({ track, seconds, usable, reason }) => ({ name: track.name, language: track.language, detected: track.detected, declared: track.declared, automatic: track.automatic === true, lines: track.cues.length, ends: track.cues.at(-1)?.end, titleSeconds: seconds, usable, reason, selected: !!selected && selected.fingerprint === track.fingerprint }));
  }
  scope.SubtitleTracks = { parse, fromTextTrack, assess, choose, describe };
})(globalThis);
