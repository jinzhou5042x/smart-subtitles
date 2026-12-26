// The service registry: the one list of streaming services this product works on.
//
// Everything that has to know which services exist reads it from here: the manifest (generated
// by scripts/manifest.mjs), the page scripts and their order, the popup, the background worker's
// sender checks, subtitle discovery in the page world, and the tests. Nothing else names a host.
// It is loaded in every script world and by Node, so it holds only facts that follow from a URL;
// what a service's player does on the page belongs to its adapter in players/<id>.js (site.js).
//
// A service:
//   id, name        `name` is shown to users; the adapter is players/<id>.js
//   source          the language of its subtitles: 'en' when left out, 'zh' (Bilibili)
//   hosts           its sites, as registrable domains (subdomains included, https only)
//   sample          a playback URL, for the contract tests
//   watch(url)      is this URL a playback page; left out: every page of the service
//   key(url)        identifies the title on screen; left out: the path. A service that keeps the
//                   title in the query string must say so here, or every title looks the same
//   resourceHosts   CDN domains whose subtitle files the extension may fetch for the page when
//                   the page itself is refused (no CORS header); no cookies, no redirects
//   capture         { subtitle, metadata }: RegExps for subtitle files and playback metadata
//                   whose URLs the general rules in capture.js do not recognise
//   development     the local test clip; never named to users, never packaged for the store
(function (scope) {
  const domain = (host, root) => host === root || host.endsWith('.' + root);
  const playing = () => globalThis.document?.documentElement?.dataset.smartSubtitlesTitle || '';
  const PARAMOUNT = /^\/(?:[a-z]{2}\/)?(?:shows|movies)\/(?:[\w-]+\/)?video\/([\w-]+)(?:\/[\w-]*)?\/?$/;
  const SUBTITLE_FILE = /\.(m3u8|vtt|webvtt|ttml2?|dfxp|srt)$/i;
  const AMAZON = 'www.amazon.com', AMAZON_VIDEO = '/gp/video/';
  const BILIBILI = /^\/video\/(BV[0-9A-Za-z]{10})\/?$/;
  // iQIYI international: /play/<title slug>-<id> (the id alone also works), measured 2026-12-25.
  const IQIYI = /^\/play\/(?:[^/]*-)?([0-9a-z]{6,16})\/?$/i;
  const services = [
    // Episodes play on /watch/<id>. Autoplay of the next episode moves to a new path.
    { id: 'hulu', name: 'Hulu', hosts: ['hulu.com'], sample: 'https://www.hulu.com/watch/abc',
      watch: url => url.pathname.startsWith('/watch/') },
    { id: 'disney', name: 'Disney+', hosts: ['disneyplus.com'], sample: 'https://www.disneyplus.com/play/abc',
      watch: url => /^\/(?:[a-z]{2}(?:-[a-z]{2,4})?\/)?(?:play|video)\/[^/]+\/?$/i.test(url.pathname),
      // Only public subtitle/manifest CDN hosts; never an account, license or media endpoint.
      resourceHosts: ['dssott.com', 'dssedge.com'] },
    { id: 'youtube', name: 'YouTube', hosts: ['youtube.com', 'youtube-nocookie.com'], sample: 'https://www.youtube.com/watch?v=abcdefghijk',
      watch: url => (url.pathname === '/watch' && /^[\w-]{11}$/.test(url.searchParams.get('v') || '')) || /^\/(?:shorts|embed|live)\/[\w-]{11}\/?$/.test(url.pathname),
      key: url => url.pathname === '/watch' ? url.searchParams.get('v') || '' : /^\/(?:shorts|embed|live)\/([\w-]{11})/.exec(url.pathname)?.[1] || '',
      captureAdapter: 'capture/youtube.js',
      capture: { subtitle: /\/api\/timedtext(?:[?#]|$)/i, metadata: /\/youtubei\/v1\/(?:player|next|reel\/reel_item_watch|reel\/reel_watch_sequence)(?:[?#]|$)/i } },
    // Netflix plays a title on /watch/<id>; the next episode moves to its own id. Subtitle files come
    // from its video CDN as `https://<server>.nflxvideo.net/?o=…`, listed by the playback manifest
    // (capture/netflix.js); video segments there use /range/ paths and are never matched.
    { id: 'netflix', name: 'Netflix', hosts: ['netflix.com'], sample: 'https://www.netflix.com/watch/81234567',
      watch: url => /^\/watch\/\d+\/?$/.test(url.pathname),
      key: url => /^\/watch\/(\d+)/.exec(url.pathname)?.[1] || url.pathname,
      captureAdapter: 'capture/netflix.js',
      capture: { subtitle: /^https:\/\/[\w.-]+\.nflxvideo\.net\/\?o=/i } },
    // Peacock plays on /watch/playback/<kind>/<slug>/<id>; the next episode moves to its own id. Its
    // subtitles are WebVTT segments listed in the DASH manifest (on its own CDN, peacocktv.com
    // subdomains), which capture.js reads; capture/peacock.js adds the ad periods and seeking.
    { id: 'peacock', name: 'Peacock', hosts: ['peacocktv.com'], sample: 'https://www.peacocktv.com/watch/playback/vod/_/5be52114-b871-3dc6-b2a2-d85df3f11eeb',
      watch: url => /^\/watch\/playback\/[^/]+\/[^/]+\/[^/]+\/?$/.test(url.pathname),
      key: url => /^\/watch\/playback\/[^/]+\/[^/]+\/([^/]+)/.exec(url.pathname)?.[1] || url.pathname,
      captureAdapter: 'capture/peacock.js' },
    // The local test clip, played by the plain html5 behaviour in site.js (no adapter file).
    { id: 'hbomax', name: 'HBO Max', hosts: ['hbomax.com'], sample: 'https://www.hbomax.com/video/watch/d598abd3-d30a-4f46-83a5-4c70b8048908',
      watch: url => /^\/video\/watch\/[\w-]+(?:\/[\w-]+)?\/?$/.test(url.pathname),
      key: url => /^\/video\/watch\/([\w-]+(?:\/[\w-]+)?)/.exec(url.pathname)?.[1] || url.pathname,
      captureAdapter: 'capture/hbomax.js' },
    // Apple TV plays in a dialog over whatever page it was started from: the URL never names the
    // title. capture/appletv.js marks the title in playback on <html> (data-smart-subtitles-title).
    { id: 'appletv', name: 'Apple TV', hosts: ['tv.apple.com'], sample: 'https://tv.apple.com/',
      watch: () => !!playing(),
      key: () => playing(),
      captureAdapter: 'capture/appletv.js' },
    // Paramount+ plays an episode on /shows/video/<id>/ (or /shows/<show>/video/<id>/<slug>) and a
    // movie on /movies/video/<id>/, the movie's own page, after Watch Now. Its subtitles are listed
    // in the DASH manifest Google's ad insertion serves, which capture/paramount.js reads.
    { id: 'paramount', name: 'Paramount+', hosts: ['paramountplus.com'], sample: 'https://www.paramountplus.com/shows/video/jzfISYtV0qTGSg_ohRqNz_9d3_ha4sXH/',
      watch: url => PARAMOUNT.test(url.pathname),
      key: url => PARAMOUNT.exec(url.pathname)?.[1] || url.pathname,
      captureAdapter: 'capture/paramount.js' },
    // Prime Video plays over the page it was started from (a show's or movie's /detail/ page) and
    // keeps that URL through autoplay: capture/primevideo.js marks the title in playback on <html>.
    // The same player is on amazon.com's video pages (/gp/video/…); the extension runs on those
    // only, never on Amazon's shop. Its subtitle files come from Prime Video's CDN (pv-cdn.net).
    { id: 'primevideo', name: 'Prime Video', hosts: ['primevideo.com'], sample: 'https://www.primevideo.com/region/na/detail/B0HJFFCZHL',
      patterns: ['https://*.primevideo.com/*', 'https://primevideo.com/*', `https://${AMAZON}${AMAZON_VIDEO}*`],
      owns: url => url.protocol === 'https:' && (domain(url.hostname, 'primevideo.com') || (url.hostname === AMAZON && url.pathname.startsWith(AMAZON_VIDEO))),
      resourceHosts: ['pv-cdn.net'],
      watch: () => !!playing(),
      key: () => playing(),
      captureAdapter: 'capture/primevideo.js' },
    // Bilibili plays a video on /video/<BV id>/, its parts on ?p=<n>; another video (a recommendation, the next part)
    // moves to its own address without a reload. Only www.bilibili.com. Its subtitles are Chinese (owner, 2026-12-16:
    // viewers from abroad watching Chinese videos), listed in the player's data (capture/bilibili.js).
    { id: 'bilibili', name: 'Bilibili', hosts: ['bilibili.com'], source: 'zh', sample: 'https://www.bilibili.com/video/BV1Sr7V6YEnG/',
      patterns: ['https://www.bilibili.com/*'],
      owns: url => url.protocol === 'https:' && url.hostname === 'www.bilibili.com',
      watch: url => BILIBILI.test(url.pathname),
      key: url => { const id = BILIBILI.exec(url.pathname)?.[1]; return id ? `${id}-${Math.max(1, Number.parseInt(url.searchParams.get('p'), 10) || 1)}` : url.pathname; },
      captureAdapter: 'capture/bilibili.js' },
    // iQIYI international (www.iq.com) plays an episode on /play/<slug>-<id>; another episode or title moves to its own
    // address without a reload. Chinese subtitles (and English, and others) listed in the player's data
    // (capture/iqiyi.js), measured 2026-12-25.
    { id: 'iqiyi', name: 'iQIYI', hosts: ['iq.com'], source: 'zh', sample: 'https://www.iq.com/play/sword-and-beloved-episode-1-ykch3405nk',
      patterns: ['https://www.iq.com/*'],
      owns: url => url.protocol === 'https:' && url.hostname === 'www.iq.com',
      watch: url => IQIYI.test(url.pathname),
      key: url => IQIYI.exec(url.pathname)?.[1] || url.pathname,
      captureAdapter: 'capture/iqiyi.js' },
    { id: 'demo', name: 'Video', development: true, adapter: false, sample: 'http://127.0.0.1:43127/demo',
      patterns: ['http://127.0.0.1/*'], owns: url => url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.pathname === '/demo' },
  ].map(service => Object.freeze({
    patterns: (service.hosts || []).flatMap(host => [`https://*.${host}/*`, `https://${host}/*`]),
    owns: url => url.protocol === 'https:' && (service.hosts || []).some(host => domain(url.hostname, host)),
    ...service,
  }));
  const parse = value => { try { return new URL(value); } catch { return null; } };
  const service = value => { const url = parse(value); return (url && services.find(s => s.owns(url))) || null; };
  const adapters = services.filter(service => service.adapter !== false).map(service => `players/${service.id}.js`);
  scope.SubtitleSites = Object.freeze({
    services,
    // Shown where the product says what it works on; the product name itself names no service.
    names: services.filter(service => !service.development).map(service => service.name),
    matches: services.flatMap(service => service.patterns),
    resourcePatterns: services.flatMap(service => (service.resourceHosts || []).map(host => `https://*.${host}/*`)),
    // The scripts of each world, in loading order; the manifest and the popup's re-injection use these.
    captureScripts: ['sites.js', ...services.flatMap(service => service.captureAdapter ? [service.captureAdapter] : []), 'capture.js'],
    pageScripts: ['sites.js', 'core.js', 'ttml.js', 'site.js', ...adapters, 'tracks.js', 'languages.js', 'builtin.js', 'session.js', 'overlay.js', 'probe.js', 'content.js'],
    service,
    // The language of the service's subtitles: 'en', or 'zh' on Bilibili.
    source: value => service(value)?.source || 'en',
    identify: value => service(value)?.id || null,
    watching(value) { const url = parse(value), found = service(value); return !!found && (!found.watch || found.watch(url)); },
    pageKey(value) { const url = parse(value), found = service(value); return url ? (found?.key ? found.key(url) : url.pathname) : ''; },
    // Is `value` a subtitle file the extension may fetch: for the service of `page`, or without
    // one, for any service.
    subtitleResource(value, page) {
      const url = parse(value), owners = page === undefined ? services : [service(page)].filter(Boolean);
      return !!url && url.protocol === 'https:' && !url.username && !url.password && (!url.port || url.port === '443') &&
        owners.some(owner => (owner.resourceHosts || []).some(host => domain(url.hostname, host))) && SUBTITLE_FILE.test(url.pathname);
    },
  });
})(globalThis);
