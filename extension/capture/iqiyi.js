// iQIYI international (www.iq.com), in the page's own world. Measured on 2026-12-25 in desktop Chrome, signed out:
//
// - The first title of a page load comes with the page: window.__playerdata__.__dash.data (the player's "dash"
//   answer, rendered on the server). After a move to another episode or title inside the site (no reload) that
//   object is empty, and the player asks by XHR: GET intl-api.iq.com/3f4/cache-video.iq.com/dash?… (signed by the
//   player). Its JSON answer is { code: 'A00000', data: { tvid, dstl ('http://meta.video.iqiyi.com'), program:
//   { video, audio, stl: [{ lid, _name, _selected, srt, webvtt, xml, … }] } } }: every subtitle language at once
//   (lid 1 Simplified Chinese, 2 Traditional Chinese, 3 English, and 11 others). The answer comes BEFORE the
//   address changes to the new episode (seen: the Lotus Casebook's answer while the address was still the
//   previous title's), so an answer is given to the next page when that page starts within a few seconds.
// - A file's path is relative to dstl. Over https the page may read it (CORS); plain http is refused. The .vtt is
//   WebVTT in the episode's own time; its cues equal what iQIYI draws at the <video>'s currentTime.
// - Ads play in other <video> elements (Google IMA, #adcontainer); the episode's own element waits paused.
//
// So this file reads the title's Simplified Chinese file (English only when there is none) and hands it on as it is.
(function (scope) {
  const DASH = /\/cache-video\.iq\.com\/dash(?:[?#]|$)/;
  const BASE = 'https://meta.video.iqiyi.com';
  // How long before a page starts its player's answer may arrive (seen: about 0.3 s; generous for slow pages).
  const AHEAD = 5000;
  const LANGUAGES = { 1: 'zh', 3: 'en' };
  const files = new Map(); // subtitle URL -> { page, language, name }
  const pages = new Map(); // page key -> answer { tvid, subtitles: [{ url, language, name }] }
  let api = null, latest = null, page = '', pageAt = 0, served = false;
  const keep = (map, key, value, size = 24) => { map.delete(key); map.set(key, value); if (map.size > size) map.delete(map.keys().next().value); };

  // The player's answer as the files to read: Chinese and English, over https.
  function answer(data, at) {
    const stl = data?.program?.stl;
    if (!Array.isArray(stl)) return null;
    const subtitles = stl.slice(0, 40).filter(s => LANGUAGES[s?.lid] && typeof s.webvtt === 'string' && s.webvtt).map(s => {
      let url = ''; try { const u = new URL(s.webvtt, BASE); u.protocol = 'https:'; url = u.href; } catch { /* not a path */ }
      return { url, language: LANGUAGES[s.lid], name: String(s._name || (LANGUAGES[s.lid] === 'zh' ? 'Simplified Chinese' : 'English')).slice(0, 80) };
    }).filter(s => /^https:\/\/[^/]+\.iqiyi\.com\//.test(s.url));
    // Chinese, the site's own language; English only for a title without it (both at once raced: whichever came first won).
    const chinese = subtitles.filter(s => s.language === 'zh');
    if (chinese.length) subtitles.splice(0, subtitles.length, ...chinese.slice(0, 1));
    return { tvid: String(data.tvid ?? ''), subtitles, at, page: '' };
  }
  // The answer for the page on screen: its own, else the newest one not given to another page, if it came at most
  // AHEAD before this page started (or after).
  function current() {
    const here = api.here();
    if (here !== page) { page = here; pageAt = performance.now(); }
    if (pages.has(here)) return pages.get(here);
    // The first title of the page load: the server's copy of the answer.
    // Looked for until it is there (the first scans can run before the player has it).
    if (!latest && !served) { const first = answer(scope.__playerdata__?.__dash?.data, performance.now()); if (first) { served = true; latest = first; } }
    if (!latest || latest.page || latest.at < pageAt - AHEAD) return null;
    served = true;
    latest.page = here; keep(pages, here, latest);
    for (const s of latest.subtitles) keep(files, s.url, { page: here, language: s.language, name: s.name }, 64);
    return latest;
  }
  // Nothing is read while the extension is off on iQIYI (Settings → Sites): the page is left alone.
  function sync() {
    if (!api?.active() || !scope.SubtitleSites.watching(location.href)) return;
    const found = current(); if (!found) return;
    if (!found.subtitles.length) { api.status('noSubtitles'); return; }
    for (const s of found.subtitles) void api.fetchSubtitle(s.url, api.here(), s.language, true, true);
  }

  const adapter = {
    response(url, at, context, body) {
      api = context;
      if (!DASH.test(url)) return;
      body().then(text => {
        let json; try { json = JSON.parse(text); } catch { return; }
        if (json?.code !== 'A00000') return;
        const next = answer(json.data, performance.now());
        // The same title asked again (a quality change, a retry): it stays with its page.
        if (next && !(latest && latest.tvid === next.tvid && latest.page)) { latest = next; sync(); }
      }).catch(() => {});
    },
    // The player's answer is read above; the general reading of JSON would fetch every language.
    metadata: () => true,
    scan(context) { api = context; sync(); },
    allowFetch: url => files.has(url),
    retry() { sync(); },
    // The title on screen's files only, as the WebVTT they are.
    normalize(url, text, at) {
      const file = files.get(url);
      if (!file || file.page !== at || !/^\s*WEBVTT/.test(text)) return null;
      return { text, language: file.language, duration: 0, declared: true, name: file.name };
    },
  };
  (scope.SubtitleCaptureAdapters ||= {}).iqiyi = adapter;
})(globalThis);
