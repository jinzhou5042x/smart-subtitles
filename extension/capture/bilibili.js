// Bilibili, in the page's own world. Measured on 2026-12-16 in desktop Chrome (www.bilibili.com/video/<BV id>/,
// signed in):
//
// - On opening a video the player asks for its data by XHR: GET api.bilibili.com/x/player/wbi/v2?aid=…&cid=…
//   (signed: w_rid, wts). data.bvid and data.page_no name the video and its part; data.subtitle.subtitles lists
//   its subtitles: { lan ('ai-zh' Bilibili's automatic Chinese, 'zh-CN' an uploader's, 'ai-en' … its machine
//   translations), lan_doc, ai_type, subtitle_url ('//aisubtitle.hdslb.com/bfs/ai_subtitle/prod/…?auth_key=…') }.
//   Signed out the list is empty and data.need_login_subtitle is true: subtitles need a Bilibili account.
// - The player loads a subtitle file only while its CC is on; the file is readable from the page (CORS) and is
//   JSON: { body: [{ from, to, content, sid, location, music }] } in seconds of the video. Bilibili's automatic
//   Chinese: short clauses (~9 characters, ~2 s) without punctuation, back to back; "♪ 音乐 ♪" for music.
//   Of 12 popular videos, 11 had automatic Chinese subtitles.
// - The <video>'s currentTime is the video's time (no inserted ads on ordinary videos).
//
// So this file keeps each video part's subtitle list, and reads the Chinese one of the part on screen: an
// uploader's own first, else Bilibili's automatic one. It is handed on as WebVTT.
(function (scope) {
  const PLAYER = /\/x\/player(?:\/wbi)?\/v2(?:[?#]|$)/;
  const parts = new Map(); // page key (`${bvid}-${part}`) -> { subtitles: [{ url, lan, name, automatic }], login }
  const files = new Map(); // subtitle URL -> { page, lan, name, automatic }
  let api = null;
  const keep = (map, key, value, size = 24) => { map.delete(key); map.set(key, value); if (map.size > size) map.delete(map.keys().next().value); };
  const chinese = lan => /^(?:ai-)?zh(?:[-_]|$)/i.test(lan || '');

  function player(data) {
    const bvid = data?.bvid, part = Number(data?.page_no) || 1;
    if (!/^BV[0-9A-Za-z]{10}$/.test(bvid || '')) return;
    const page = `${bvid}-${part}`;
    const subtitles = (data.subtitle?.subtitles || []).slice(0, 40).filter(s => s && chinese(s.lan) && typeof s.subtitle_url === 'string' && s.subtitle_url)
      .map(s => { let url = ''; try { url = new URL(s.subtitle_url, location.href).href; } catch { /* not a URL */ } return { url, lan: s.lan, automatic: /^ai-/i.test(s.lan), name: `${s.lan_doc || 'Chinese'}${/^ai-/i.test(s.lan) ? ' (automatic)' : ''}`.slice(0, 80) }; })
      .filter(s => /^https:/.test(s.url))
      // An uploader's own subtitles before Bilibili's automatic ones.
      .sort((a, b) => Number(a.automatic) - Number(b.automatic));
    keep(parts, page, { subtitles, login: data.need_login_subtitle === true && !(data.subtitle?.subtitles || []).length, others: (data.subtitle?.subtitles || []).length });
    for (const s of subtitles) keep(files, s.url, { page, lan: s.lan, name: s.name, automatic: s.automatic }, 64);
    sync();
  }
  // Nothing is read while the extension is off on Bilibili (Settings → Sites or the switch): the page is left alone.
  function sync() {
    if (!api?.active()) return;
    const page = api.here(), part = parts.get(page);
    if (!part) return;
    const file = part.subtitles[0];
    if (file) void api.fetchSubtitle(file.url, page, 'zh', true, true);
    else api.status(part.login ? 'login' : 'noSubtitles');
  }
  // A video already open when this script arrived (the extension was loaded or updated): the player's last
  // request is asked again, at most every 10 s, and read like the player's own.
  let askedAt = 0;
  function recover() {
    if (!api?.active() || parts.has(api.here()) || performance.now() - askedAt < 10000) return;
    const url = api.lastResource(PLAYER, 0); if (!url) return;
    askedAt = performance.now();
    fetch(url, { credentials: 'include' }).catch(() => {});
  }

  // Bilibili's subtitle JSON as WebVTT. Lines without text, or out of order, are left out.
  const stamp = t => { const ms = Math.max(0, Math.round(t * 1000)), pad = (n, w = 2) => String(n).padStart(w, '0'); return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(ms % 1000, 3)}`; };
  function webvtt(json) {
    const body = Array.isArray(json?.body) ? json.body : null;
    if (!body) return '';
    const cues = body.filter(c => Number.isFinite(c?.from) && Number.isFinite(c?.to) && c.to > c.from && typeof c.content === 'string' && c.content.trim())
      .map(c => `${stamp(c.from)} --> ${stamp(c.to)}\n${c.content.replace(/\r\n?/g, '\n').trim().replace(/\n\s*\n/g, '\n')}`);
    return cues.length ? `WEBVTT\n\n${cues.join('\n\n')}\n` : '';
  }

  const adapter = {
    response(url, page, context, body) {
      api = context;
      if (PLAYER.test(url)) body().then(text => { try { player(JSON.parse(text)?.data); } catch { /* not ours */ } }).catch(() => {});
    },
    // The player's data is read above; the general reading of it would fetch every language.
    metadata: () => true,
    scan(context) { api = context; sync(); recover(); },
    allowFetch: url => files.has(url),
    retry() { askedAt = 0; sync(); recover(); },
    // The part on screen's Chinese file only.
    normalize(url, text, page) {
      const file = files.get(url);
      if (!file || file.page !== page) return null;
      let json; try { json = JSON.parse(text); } catch { return null; }
      const vtt = webvtt(json);
      return vtt ? { text: vtt, language: 'zh', duration: 0, declared: true, automatic: file.automatic, name: file.name } : null;
    },
  };
  (scope.SubtitleCaptureAdapters ||= {}).bilibili = adapter;
})(globalThis);
