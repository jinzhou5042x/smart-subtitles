import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import '../extension/sites.js';

// Shapes measured on Prime Video on 2026-12-14 (capture/primevideo.js): the player opens over a
// show's /detail/ page and keeps its URL; the page fetches each title's playback data (also for
// titles not playing: the next episode, the trailer); ads are inserted into the title's <video>,
// each break fetched from getVideoAds under the playback's ad session; the show's trailer has a
// <video> of its own in the player. Ids, sessions and paths are made up.
const read = file => readFile(new URL('../extension/' + file, import.meta.url), 'utf8');
const origin = 'https://www.primevideo.com', page = `${origin}/region/na/detail/B0SHOW0001`;
const cdn = 'https://cf-timedtext.aux.pv-cdn.net/a1b2/c3d4';
const E1 = 'amzn1.dv.gti.e1e1e1e1-0000-0000-0000-000000000001', E2 = 'amzn1.dv.gti.e2e2e2e2-0000-0000-0000-000000000002', TRAILER = 'amzn1.dv.gti.7a7a7a7a-0000-0000-0000-000000000003';
const prsURL = id => `https://atv-ps.primevideo.com/playback/prs/GetVodPlaybackResources?deviceID=x&deviceTypeID=y&gascEnabled=true&marketplaceID=z&uxLocale=en_US&firmware=1&titleId=${encodeURIComponent(id)}&nerid=n`;
const adsURL = (session, marker) => `https://atv-ps.primevideo.com/cdp/getVideoAds?deviceID=x&deviceTypeID=y&marketplaceID=z&version=1&adDeliverySessionId=${session}&adMarkerId=${marker}&failover=false`;
const sub = (name, language, type, file) => ({ displayName: name, format: 'TTMLv2', languageCode: language, subtype: 'Dialog', type, url: `${cdn}/${file}.ttml2`, trackGroupId: 't' });
function playback(ms, session, subtitles) {
  return { timedTextUrls: { result: { subtitleUrls: subtitles, forcedNarrativeUrls: [sub('English', 'en-us', 'ForcedNarrative', 'forced')] } },
    transitionTimecodes: {}, vodXrayMetadata: {},
    vodPlaylistedPlaybackUrls: { result: { playbackUrls: { fullTitleDurationMs: ms,
      intraTitlePlaylist: [{ type: 'Remote', resolutionConstraints: { maxMsInAdvance: 54000 } }, { type: 'Card', startMs: 0, endMs: 6006 }, { type: 'Main', startMs: 0, endMs: 883090 }, { type: 'Remote' }, { type: 'Main', startMs: 883090, endMs: ms }],
      pauseBehavior: { action: 'getAds', url: `https://atv-ps.primevideo.com/cdp/getVideoAds?adDeliverySessionId=${session}&adMarkerId=pause` } } } } };
}
const english = file => [sub('English [CC]', 'en-us', 'Sdh', `${file}-sdh`), sub('English', 'en-us', 'Subtitle', file), sub('Español', 'es-419', 'Subtitle', `${file}-es`)];
const pod = (marker, ...lengths) => ({ description: { adMarkerId: String(marker) }, playlist: lengths.map(d => ({ description: { duration: d, contentType: 'Ad' } })) });
const ttml = text => `<?xml version="1.0" encoding="UTF-8"?><tt xmlns="http://www.w3.org/ns/ttml" xml:lang="en-US"><body><div><p begin="00:00:04.046" end="00:00:06.298">${text}</p></div></body></tt>`;
const files = { e1: ttml('You float like a butterfly.'), 'e1-sdh': ttml('[crowd cheering] You float like a butterfly.'), e2: ttml('Sting like a bee.'), trailer: ttml('Coming soon.'), 'e1-es': ttml('Flotas.') };

function element(duration, paused = true) {
  return { duration, paused, currentTime: 0, seeking: false, dataset: {}, getBoundingClientRect: () => ({ width: 1600, height: 900, top: 0, bottom: 900 }) };
}
// at: the page's address; refuse: the CDN refuses the page's own request for subtitle files (CORS).
async function captureFixture({ at = page, refuse = false } = {}) {
  const origin = new URL(at).origin, listeners = new Map(), messages = [], requests = [], timers = [], dataset = {};
  let now = 1000, open = false;
  const videos = [], replies = new Map();
  const window = {
    addEventListener(name, fn) { const list = listeners.get(name) || []; list.push(fn); listeners.set(name, list); },
    postMessage(data) { messages.push(data); for (const fn of listeners.get('message') || []) fn({ source: window, origin, data }); },
    async fetch(value) {
      const url = String(value); requests.push(url);
      const file = /\/([\w-]+)\.ttml2$/.exec(new URL(url).pathname)?.[1];
      if (file && refuse) throw new TypeError('Failed to fetch');
      const body = file ? files[file] ?? '' : replies.get(url) ?? '';
      const result = new Response(body, { status: body ? 200 : 404, headers: { 'content-type': file ? 'application/ttml+xml' : 'application/json' } });
      Object.defineProperty(result, 'url', { value: url }); return result;
    },
  };
  const container = { getBoundingClientRect: () => open ? { width: 1600, height: 900 } : { width: 0, height: 0 } };
  const document = { documentElement: { dataset },
    querySelector: s => s === '.atvwebplayersdk-player-container' ? container : null,
    querySelectorAll: s => s === '.atvwebplayersdk-video-surface video' ? videos : s === 'video[data-quill-subtitles-video]' ? videos.filter(v => v.dataset.quillSubtitlesVideo !== undefined) : [] };
  class XHR { open() {} addEventListener() {} }
  const context = vm.createContext({ window, fetch: window.fetch, location: new URL(at), document, XMLHttpRequest: XHR, URL, Response, Intl, TextDecoder, AbortController, crypto: globalThis.crypto,
    performance: { now: () => now, getEntriesByType: () => [], setResourceTimingBufferSize() {} }, setTimeout, clearTimeout, setInterval: fn => timers.push(fn), clearInterval() {} });
  context.globalThis = context;
  for (const file of ['sites.js', 'capture/primevideo.js', 'capture.js']) vm.runInContext(await read(file), context);
  for (const fn of listeners.get('message') || []) fn({ source: window, origin, data: { type: 'quill-subtitles-active', enabled: true } });
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };
  const check = async () => { for (const fn of timers) fn(); await settle(); };
  const answer = async (url, data) => { replies.set(url, JSON.stringify(data)); await window.fetch(url); await settle(); };
  return { dataset, messages, requests, videos, settle, check, answer, post: data => window.postMessage(data), setOpen: v => { open = v; }, tick: s => { now += s * 1000; },
    captured: () => messages.filter(m => m.type === 'quill-subtitles-captured'),
    timeline: () => messages.findLast(m => m.type === 'quill-subtitles-primevideo-timeline' && m.page === dataset.quillSubtitlesTitle),
    marked: () => videos.filter(v => v.dataset.quillSubtitlesVideo !== undefined) };
}
const plain = value => JSON.parse(JSON.stringify(value));

test('Prime Video pages: a title is in playback only while the player names it on <html>', () => {
  const S = globalThis.SubtitleSites;
  assert.equal(S.identify(page), 'primevideo'); assert.equal(S.identify('https://www.primevideo.com.evil.test/'), null);
  // amazon.com: its video pages only, never the shop.
  for (const url of ['https://www.amazon.com/gp/video/detail/B0SHOW0001', 'https://www.amazon.com/gp/video/storefront/']) assert.equal(S.identify(url), 'primevideo', url);
  for (const url of ['https://www.amazon.com/', 'https://www.amazon.com/dp/B0SHOW0001', 'https://www.amazon.com/gp/cart/view.html', 'http://www.amazon.com/gp/video/detail/B0SHOW0001', 'https://www.amazon.com.evil.test/gp/video/', 'https://evil.test/www.amazon.com/gp/video/'])
    assert.equal(S.identify(url), null, url);
  assert.ok(S.matches.includes('https://www.amazon.com/gp/video/*')); assert.equal(S.matches.some(m => /amazon\.com\/\*$/.test(m)), false, 'never all of amazon.com');
  // The subtitle files may be fetched by the extension when the page is refused, nothing else there.
  assert.equal(S.subtitleResource(`${cdn}/e1.ttml2`, 'https://www.amazon.com/gp/video/detail/B0SHOW0001'), true);
  assert.equal(S.subtitleResource('https://atv-ps.pv-cdn.net/playback/data.json', page), false);
  assert.equal(S.subtitleResource(`${cdn}/e1.ttml2`, 'https://www.amazon.com/dp/B0SHOW0001'), false);
  const saved = globalThis.document; globalThis.document = { documentElement: { dataset: {} } };
  try {
    assert.equal(S.watching(page), false); assert.equal(S.pageKey(page), '');
    globalThis.document.documentElement.dataset.quillSubtitlesTitle = E1;
    assert.equal(S.watching(page), true); assert.equal(S.pageKey(page), E1);
  } finally { globalThis.document = saved; }
});

test('Prime Video capture: prefetched titles are not playback; the title whose length with its pre-roll is the playing element\'s is, with its English dialogue file', async () => {
  const f = await captureFixture();
  // The detail page prefetches episode 1, the trailer and episode 2 with the player closed.
  await f.answer(prsURL(E1), playback(3676006, 'S1', english('e1')));
  await f.answer(prsURL(TRAILER), playback(148672, 'ST', [sub('English', 'en-us', 'Subtitle', 'trailer')]));
  await f.answer(prsURL(E2), playback(2728006, 'S2', english('e2')));
  const trailer = element(148.672, false); f.videos.push(trailer);
  await f.check();
  assert.equal(f.dataset.quillSubtitlesTitle, undefined, 'the trailer playing on the page, player closed');
  // Play: the player opens; a new playback of episode 1 and its pre-roll (8 + 16 s).
  f.setOpen(true); trailer.paused = true;
  await f.answer(prsURL(E1), playback(3676006, 'S5', english('e1')));
  await f.answer(adsURL('S5', 0), pod(0, '00:00:08.008', '00:00:16.016'));
  const episode = element(3700.03, false); f.videos.push(episode);
  await f.check();
  assert.equal(f.dataset.quillSubtitlesTitle, E1);
  assert.deepEqual(f.marked(), [episode], 'the episode\'s element, not the trailer\'s');
  const t = f.timeline();
  assert.deepEqual(plain(t.periods).map(p => [+p.start.toFixed(3), +p.end.toFixed(3), p.offset]), [[24.024, 3700.03, 0]]);
  assert.deepEqual(plain(t.ads).map(a => [a.start, +a.end.toFixed(3)]), [[0, 24.024]]);
  assert.equal(t.duration, 3676.006);
  const tracks = f.captured().filter(m => m.page === E1);
  assert.equal(tracks.length, 1);
  assert.match(tracks[0].text, /butterfly/); assert.doesNotMatch(tracks[0].text, /crowd/, 'dialogue, not the SDH file');
  assert.equal(tracks[0].duration, 3676.006); assert.equal(tracks[0].language, 'en-us');
  for (const other of ['e1-sdh', 'e1-es', 'forced', 'e2', 'trailer']) assert.equal(f.requests.some(u => u.endsWith(`/${other}.ttml2`)), false, other);
  // The player closes: no title, no marked element.
  f.setOpen(false); await f.check();
  assert.equal(f.dataset.quillSubtitlesTitle, undefined); assert.equal(f.marked().length, 0);
});

test('Prime Video capture: a mid-roll inserted into the element moves the rest of the title, in either order of reply and insertion', async () => {
  const f = await captureFixture();
  f.setOpen(true);
  await f.answer(prsURL(E1), playback(3676006, 'S1', english('e1')));
  await f.answer(adsURL('S1', 0), pod(0));
  const episode = element(3676.006, false); f.videos.push(episode);
  await f.check();
  assert.equal(f.dataset.quillSubtitlesTitle, E1, 'no pre-roll: the element is the title');
  assert.deepEqual(plain(f.timeline().periods), [{ start: 0, end: 3676.006, offset: 0 }]);
  // The break at 883.090 s: its reply first, the element grows a moment later.
  await f.answer(adsURL('S1', 883090), pod(883090, '00:00:32.032', '00:00:32.032', '00:00:32.032', '00:00:33.033'));
  await f.check();
  assert.equal(f.dataset.quillSubtitlesTitle, E1, 'kept while the element has not grown yet');
  episode.duration = 3805.135; await f.check();
  assert.equal(f.dataset.quillSubtitlesTitle, E1);
  assert.deepEqual(plain(f.timeline().periods).map(p => [+p.start.toFixed(3), +p.end.toFixed(3), p.offset]), [[0, 883.09, 0], [1012.219, 3805.135, 883.09]]);
  assert.deepEqual(plain(f.timeline().ads).map(a => [a.start, +a.end.toFixed(3)]), [[883.09, 1012.219]]);
  // The next break: the element grows first, its reply comes later.
  episode.duration = 3805.135 + 64.064; await f.check();
  assert.equal(f.dataset.quillSubtitlesTitle, E1, 'kept while the reply is on its way');
  await f.answer(adsURL('S1', 1924047), pod(1924047, '00:00:32.032', '00:00:32.032')); await f.check();
  assert.equal(f.timeline().periods.length, 3); assert.equal(+f.timeline().mediaDuration.toFixed(3), 3869.199);
  // A break with no ads changes nothing.
  await f.answer(adsURL('S1', 2700000), pod(2700000)); await f.check();
  assert.equal(f.timeline().periods.length, 3);
  // The page prefetches the same title again (a new session): the playing one still matches.
  await f.answer(prsURL(E1), playback(3676006, 'S7', english('e1'))); await f.check();
  assert.equal(f.dataset.quillSubtitlesTitle, E1); assert.equal(f.timeline().periods.length, 3);
});

test('Prime Video capture: autoplay moves the same element to the next episode', async () => {
  const f = await captureFixture();
  f.setOpen(true);
  await f.answer(prsURL(E1), playback(3676006, 'S1', english('e1')));
  const episode = element(3676.006, false); f.videos.push(episode);
  await f.check();
  assert.equal(f.dataset.quillSubtitlesTitle, E1);
  // Autoplay: the next title's data and pre-roll, then the element's new duration.
  await f.answer(prsURL(E2), playback(2728006, 'S2', english('e2')));
  await f.answer(adsURL('S2', 0), pod(0, '00:00:08.008', '00:00:32.032'));
  await f.check();
  assert.equal(f.dataset.quillSubtitlesTitle, E1, 'not before the element changes');
  episode.duration = 2768.046; await f.check();
  assert.equal(f.dataset.quillSubtitlesTitle, E2);
  assert.equal(f.captured().filter(m => m.page === E2).length, 1);
  assert.deepEqual(plain(f.timeline().periods).map(p => [+p.start.toFixed(3), p.offset]), [[40.04, 0]]);
});

test('Prime Video capture: the trailer played in the player is a title too', async () => {
  const f = await captureFixture();
  f.setOpen(true);
  await f.answer(prsURL(TRAILER), playback(148672, 'ST', [sub('English', 'en-us', 'Subtitle', 'trailer')]));
  f.videos.push(element(148.672, false)); await f.check();
  assert.equal(f.dataset.quillSubtitlesTitle, TRAILER);
  assert.match(f.captured()[0].text, /Coming soon/);
});

test('Prime Video capture: a title without English subtitles is reported, and one already playing when the script arrived is named by its length', async () => {
  const f = await captureFixture();
  f.setOpen(true);
  await f.answer(prsURL(E1), playback(3676006, 'S1', [sub('Español', 'es-419', 'Subtitle', 'e1-es')]));
  f.videos.push(element(3676.006, false)); await f.check();
  assert.equal(f.dataset.quillSubtitlesTitle, E1);
  assert.ok(f.messages.some(m => m.type === 'quill-subtitles-track-state' && m.state === 'noEnglish' && m.page === E1));
  assert.equal(f.captured().length, 0);
  const g = await captureFixture();
  g.setOpen(true); const playing = element(2752.03, false); g.videos.push(playing);
  await g.check(); g.tick(5); await g.check();
  assert.equal(g.dataset.quillSubtitlesTitle, undefined, 'not at once (its data may be on its way)');
  g.tick(4); await g.check();
  assert.equal(g.dataset.quillSubtitlesTitle, 'unknown-2752'); assert.deepEqual(g.marked(), [playing]);
  // Played again: its data is seen and it is the title.
  await g.answer(prsURL(E2), playback(2728006, 'S2', english('e2'))); await g.answer(adsURL('S2', 0), pod(0, '00:00:08.008', '00:00:16.016')); await g.check();
  assert.equal(g.dataset.quillSubtitlesTitle, E2);
});

test('Prime Video player: title time between the inserted breaks, ads hidden, the ad label only without a timeline, seeks never leave the part', async () => {
  const listeners = [], posted = [], dataset = {};
  const video = { ...element(3805.135, false), currentTime: 100, dataset: { quillSubtitlesVideo: '' } };
  let badge = null;
  const container = { getBoundingClientRect: () => ({ width: 1600, height: 900 }) };
  const window = { addEventListener: (name, fn) => listeners.push(fn), postMessage: data => posted.push(data) };
  const document = { body: {}, fullscreenElement: null, documentElement: { dataset },
    querySelector: s => s === '.atvwebplayersdk-player-container' ? container : s === '.atvwebplayersdk-ad-timer-remaining-time' ? badge : null,
    querySelectorAll: s => s === '.atvwebplayersdk-video-surface video[data-quill-subtitles-video]' && video.dataset.quillSubtitlesVideo !== undefined ? [video] : [] };
  const context = vm.createContext({ window, location: new URL(page), URL, document, getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) });
  context.globalThis = context;
  vm.runInContext('globalThis.SubtitleCore = { mediaDuration: () => 0 };', context);
  for (const file of ['sites.js', 'site.js', 'players/primevideo.js']) vm.runInContext(await read(file), context);
  const site = context.SubtitleSite, deliver = data => { for (const fn of listeners) fn({ source: window, origin, data }); };
  dataset.quillSubtitlesTitle = E1;
  assert.equal(site.isWatchPage(), true); assert.equal(site.contentVideo(), video);
  // No timeline yet: the player's own ad label is the only sign of an ad.
  badge = {}; assert.equal(site.adBreak(), true); badge = null; assert.equal(site.adBreak(), false);
  deliver({ type: 'quill-subtitles-primevideo-timeline', page: E1, duration: 3676.006, mediaDuration: 3805.135,
    periods: [{ start: 0, end: 883.09, offset: 0 }, { start: 1012.219, end: 3805.135, offset: 883.09 }], ads: [{ start: 883.09, end: 1012.219 }] });
  assert.equal(site.subtitleTime(video), 100);
  video.currentTime = 900; assert.equal(site.adBreak(), true); assert.ok(Number.isNaN(site.subtitleTime(video)));
  // The label stays ~6 s after the break: the timeline decides.
  video.currentTime = 1015; badge = {};
  assert.equal(site.adBreak(), false); assert.ok(Math.abs(site.subtitleTime(video) - (883.09 + 1015 - 1012.219)) < 1e-9);
  badge = null;
  // Shadowing seeks: inside the part only.
  site.seek(video, 890, 0); assert.ok(Math.abs(video.currentTime - (1012.219 + 890 - 883.09)) < 1e-9);
  const before = video.currentTime; site.seek(video, 870, 0); assert.equal(video.currentTime, before, 'not back over the break');
  // Another title: the old timeline is not used.
  dataset.quillSubtitlesTitle = E2; assert.ok(Number.isNaN(site.subtitleTime(video)));
  delete dataset.quillSubtitlesTitle; assert.equal(site.isWatchPage(), false);
});

test('Prime Video capture, stress (200 seeded runs): random breaks, replies before or after the element grows, prefetches in between: the title stays and its timeline ends equal to the element', async () => {
  let seed = 20261214; const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const stamp = s => { const ms = Math.round(s * 1000); return `00:${String(Math.floor(ms / 60000)).padStart(2, '0')}:${(ms % 60000 / 1000).toFixed(3).padStart(6, '0')}`; };
  for (let run = 0; run < 200; run++) {
    const f = await captureFixture(); f.setOpen(true);
    const ms = 1800000 + Math.floor(random() * 1800000), session = `R${run}`;
    await f.answer(prsURL(E1), playback(ms, session, english('e1')));
    const lengths = Array.from({ length: Math.floor(random() * 3) }, () => [15.015, 30.03, 32.032][Math.floor(random() * 3)]);
    if (lengths.length) await f.answer(adsURL(session, 0), pod(0, ...lengths.map(stamp)));
    const episode = element(ms / 1000 + lengths.reduce((a, b) => a + b, 0), false); f.videos.push(episode);
    await f.check();
    assert.equal(f.dataset.quillSubtitlesTitle, E1, `run ${run} start`);
    for (let n = 1; n <= 4; n++) {
      const marker = Math.round(ms * n / 5), ads = Array.from({ length: Math.floor(random() * 4) }, () => [15.015, 30.03, 32.032][Math.floor(random() * 3)]);
      const total = ads.reduce((a, b) => a + b, 0), replyFirst = random() < 0.5;
      if (random() < 0.3) await f.answer(prsURL(E2), playback(ms + 1000, `P${run}${n}`, english('e2')));
      if (random() < 0.2) await f.answer(prsURL(E1), playback(ms, `Q${run}${n}`, english('e1')));
      f.tick(30 + random() * 400);
      if (replyFirst) { await f.answer(adsURL(session, marker), pod(marker, ...ads.map(stamp))); await f.check(); assert.equal(f.dataset.quillSubtitlesTitle, E1, `run ${run} break ${n} reply first`); }
      episode.duration += total; await f.check();
      assert.equal(f.dataset.quillSubtitlesTitle, E1, `run ${run} break ${n} grown`);
      if (!replyFirst) { f.tick(random() * 5); await f.answer(adsURL(session, marker), pod(marker, ...ads.map(stamp))); await f.check(); }
      assert.equal(f.dataset.quillSubtitlesTitle, E1, `run ${run} break ${n}`);
      assert.ok(Math.abs(f.timeline().mediaDuration - episode.duration) < 1e-6, `run ${run} break ${n}: ${f.timeline().mediaDuration} vs ${episode.duration}`);
    }
    // Clock continuity: every part's title time runs on from the last one's.
    const periods = f.timeline().periods;
    for (let i = 1; i < periods.length; i++) assert.ok(Math.abs(periods[i - 1].offset + periods[i - 1].end - periods[i - 1].start - periods[i].offset) < 1e-6, `run ${run} part ${i}`);
    assert.equal(f.captured().filter(m => m.page === E1).length, 1, `run ${run}: one track`);
  }
});

test('Prime Video capture on amazon.com video pages: the same player, and a subtitle file the CDN refuses to the page is read by the extension', async () => {
  const f = await captureFixture({ at: 'https://www.amazon.com/gp/video/detail/B0SHOW0001', refuse: true });
  f.setOpen(true);
  await f.answer(prsURL(E1).replace('atv-ps.primevideo.com', 'atv-ps.amazon.com'), playback(3676006, 'S1', english('e1')));
  f.videos.push(element(3676.006, false)); await f.check();
  assert.equal(f.dataset.quillSubtitlesTitle, E1);
  const asked = f.messages.find(m => m.type === 'quill-subtitles-resource-request');
  assert.ok(asked, 'asked the extension for the file'); assert.equal(asked.url, `${cdn}/e1.ttml2`); assert.equal(asked.page, E1);
  f.post({ type: 'quill-subtitles-resource-result', id: asked.id, page: E1, text: files.e1, mime: 'application/ttml+xml' }); await f.settle();
  const [track] = f.captured();
  assert.equal(track?.page, E1); assert.match(track.text, /butterfly/);
});
