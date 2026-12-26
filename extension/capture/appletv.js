// Apple TV, in the page's own world. Measured on 2026-12-07 in desktop Chrome (tv.apple.com):
//
// - A title plays in a modal <dialog class="playback-view"> over the page it was started from; the
//   URL does not change. The title's id is the `id` parameter of its HLS master playlist
//   (…/hls/subscription/playlist.m3u8). The home page's preview videos load such playlists too,
//   with the dialog closed: they are not the title.
// - The master lists every subtitle language; English is "English" and an SDH "English " (with
//   sounds described), each on three CDN pathways. Playback is one stream in parts separated by
//   EXT-X-DISCONTINUITY: an Apple TV logo, a promo of another title with its own subtitles, the
//   episode (one WebVTT file, cue times from its own start), then end cards.
// - The player puts a part's cues at that part's start in the VIDEO playlist (the audio and
//   subtitle playlists' durations differ slightly: 43.270 and 43.514 s against the video's
//   43.126 s for the same part, and the player's own cues were at 43.126 + cue time). The video's
//   first frame in the part has the PTS the subtitles' X-TIMESTAMP-MAP names (10 s), so nothing
//   else is added.
// - Setting video.currentTime is safe; the player's own subtitles are the <video>'s text track.
//
// So this file marks the title in playback on <html> (sites.js reads it as the page key), reads the
// English subtitle playlist and one video playlist, and publishes the episode's part only, with its
// place on the <video>'s timeline posted to players/appletv.js.
(function (scope) {
  const MASTER = /\/hls\/subscription\/playlist\.m3u8(?:[?#]|$)/i;
  const titles = new Map(); // id -> { track, periods, duration }
  const masters = []; // recent master playlists: { id, url, text, at }
  let api = null, openedAt = 0, adopted = '', replayed = false;
  const started = performance.now();
  // The page keeps an empty playback dialog open from the start (0×0, class is-initial-load): only a
  // dialog with a size is playback (measured 2026-12-12).
  const dialog = () => { const d = document.querySelector('dialog.playback-view[open]'); return d && d.getBoundingClientRect().width > 0 ? d : null; };
  // The player's own playlist carries signed playback parameters; the page also prefetches the
  // playlists of previews (home and show pages, other titles) without them, during playback too.
  const PLAYBACK = /[?&](?:vsgn|xapsub|webbrowser)=/;
  const SIGNED_WAIT = 3000;
  const mark = id => { if (id) document.documentElement.dataset.quillSubtitlesTitle = id; else delete document.documentElement.dataset.quillSubtitlesTitle; };
  const attributes = line => Object.fromEntries([...line.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)].map(m => [m[1], m[2].replace(/^"|"$/g, '')]));

  // The parts of a media playlist: { start, duration, files } between discontinuities.
  function parts(text, base) {
    const parts = [{ start: 0, duration: 0, files: [] }]; let at = 0;
    for (const line of text.split(/\r?\n/).map(l => l.trim())) {
      if (line === '#EXT-X-DISCONTINUITY') parts.push({ start: at, duration: 0, files: [] });
      else if (line.startsWith('#EXTINF:')) { const d = parseFloat(line.slice(8)) || 0; parts.at(-1).duration += d; at += d; }
      else if (line && !line.startsWith('#')) { const file = new URL(line, base).href; if (!parts.at(-1).files.includes(file)) parts.at(-1).files.push(file); }
    }
    return parts.filter(p => p.duration > 0);
  }
  async function text(url) { const r = await fetch(url, { credentials: 'same-origin' }); if (!r.ok) throw new Error('playlist'); return r.text(); }

  async function adopt(master) {
    adopted = master.id; mark(master.id);
    if (titles.has(master.id)) { sync(); return; }
    const lines = master.text.split(/\r?\n/);
    const english = lines.filter(l => l.startsWith('#EXT-X-MEDIA:')).map(l => attributes(l.slice(13)))
      .filter(a => a.TYPE === 'SUBTITLES' && a.URI && a.FORCED !== 'YES' && /^(?:en|eng)(?:[-_]|$)/i.test(a.LANGUAGE || ''));
    // Dialogue only when there is a choice: the SDH rendition also describes sounds.
    const rendition = english.find(a => !/describes-music-and-sound/.test(a.CHARACTERISTICS || '')) || english[0];
    if (!rendition) return; // no English subtitles: the popup says none were found
    const pathway = rendition['PATHWAY-ID'];
    const at = lines.findIndex((l, i) => l.startsWith('#EXT-X-STREAM-INF:') && (!pathway || attributes(l.slice(18))['PATHWAY-ID'] === pathway) && lines[i + 1] && !lines[i + 1].startsWith('#'));
    const subtitleURL = new URL(rendition.URI, master.url).href;
    const [subtitles, video] = await Promise.all([text(subtitleURL), at >= 0 ? text(new URL(lines[at + 1].trim(), master.url).href).catch(() => '') : '']);
    if (adopted !== master.id) return;
    const textParts = parts(subtitles, subtitleURL), videoParts = video ? parts(video, master.url) : [];
    // The title is the longest part with subtitles that are not Apple's empty fillers.
    const index = textParts.reduce((best, p, i) => p.files.some(f => !/\/empty-\d+\.webvtt(?:[?#]|$)/i.test(f)) && (best < 0 || p.duration > textParts[best].duration) ? i : best, -1);
    if (index < 0) return;
    const part = textParts[index], picture = videoParts.length === textParts.length ? videoParts[index] : part;
    const page = master.id, key = `${page}|${part.files[0].replace(/[?#].*$/, '')}`;
    const found = { key, periods: [{ start: picture.start, end: picture.start + picture.duration, offset: 0 }], duration: part.duration,
      fetch: [key, part.files, page, rendition.LANGUAGE || 'en', part.duration, (rendition.NAME || 'English').trim()] };
    titles.set(master.id, found); if (titles.size > 12) titles.delete(titles.keys().next().value);
    sync();
  }
  // The title's place on the timeline (posted by capture.js) and its subtitles, once capture.js has
  // been met (capture.js skips a track it already has).
  function sync() {
    const found = titles.get(adopted);
    if (!api || !found) return;
    api.timeline(adopted, { periods: found.periods, ads: [], duration: found.duration }); api.fetchSegments(...found.fetch);
  }
  // A master playlist is the title's when it loads while the dialog is open, or just before it opens
  // (never one from an earlier opening: a title played again may not load its playlist again).
  // This runs on its own timer from the start: the page key, and so everything else, waits for it.
  function check() {
    const open = !!dialog();
    if (open && !openedAt) openedAt = performance.now();
    if (!open) { openedAt = 0; replayed = false; if (adopted) { adopted = ''; mark(''); } return; }
    const since = openedAt - 5000, recent = masters.filter(m => m.at >= since);
    // An unsigned one only if no signed one came within 3 s of opening (a preview loaded just before
    // Play was taken for 0.5 s otherwise, measured 2026-12-12).
    const signed = recent.findLast(m => PLAYBACK.test(m.url));
    const latest = signed || (performance.now() - openedAt >= SIGNED_WAIT ? recent.at(-1) : null);
    if (!signed && !latest && recent.length) return;
    if (latest && latest.id !== adopted) void adopt(latest).catch(() => {});
    else if (!latest && !replayed) replay(openedAt - started < 1000 ? 0 : since);
  }
  // Loaded after playback started (the popup injects this into a tab opened before the extension
  // was loaded): the player's master playlist is read again from the browser's resource list.
  function replay(since) {
    replayed = true;
    const entries = (performance.getEntriesByType?.('resource') || []).filter(e => e.startTime >= since && MASTER.test(e.name));
    const entry = entries.findLast(e => PLAYBACK.test(e.name)) || entries.at(-1);
    if (entry) void text(entry.name).then(body => { if (dialog()) adapter.playlist(body, entry.name); }).catch(() => {});
  }

  const adapter = {
    playlist(text, url, page, context) {
      if (context) api = context;
      if (!MASTER.test(url)) return true;
      let id = ''; try { id = new URL(url).searchParams.get('id') || new URL(url).searchParams.get('a') || ''; } catch { /* not a URL */ }
      if (!/^\d{1,20}$/.test(id)) return true;
      masters.push({ id, url, text, at: performance.now() }); if (masters.length > 12) masters.shift();
      check();
      return true;
    },
    scan(context) { api = context; check(); sync(); },
    allowFetch: () => false,
    retry() { const id = adopted; adopted = ''; replayed = false; titles.delete(id); check(); },
    // The title's joined part only: not the player's own subtitle file or the promo's.
    normalize(url, text, page) {
      const found = titles.get(page);
      if (!found || url !== found.key.slice(found.key.indexOf('|') + 1) || !/^﻿?WEBVTT/.test(text)) return null;
      return { text, language: 'en', duration: found.duration, declared: true, name: '' };
    },
  };
  if (scope.location && globalThis.SubtitleSites.identify(location.href) === 'appletv') setInterval(check, 500);
  (scope.SubtitleCaptureAdapters ||= {}).appletv = adapter;
})(globalThis);
