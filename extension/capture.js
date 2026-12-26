(() => {
  if (!globalThis.SubtitleSites.identify(location.href)) return;
  // MAIN-world hooks survive an extension reload. Reuse their replay buffer.
  if (globalThis.__quillSubtitlesCaptureInstalled) return;
  globalThis.__quillSubtitlesCaptureInstalled = true;
  // The title on screen, as the registry names it (the path, unless the service says otherwise).
  const here = () => globalThis.SubtitleSites.pageKey(location.href);
  const buffer = [], requested = new Set();
  const discovered = new Map(), manifestCopies = new Map(), failures = new Map();
  function remember(map, key, value) {
    map.set(key, value);
    if (map.size > 64) map.delete(map.keys().next().value);
  }
  const downloads = new Set(); let stopped = false, active = false;
  function stop() { stopped = true; captureAdapter?.stop?.(); for (const controller of downloads) controller.abort(); downloads.clear(); }
  window.addEventListener('pagehide', stop);
  const fetchOriginal = window.fetch, openOriginal = XMLHttpRequest.prototype.open;
  const requests = new WeakMap();
  const fresh = page => ({ page, metadata: 0, manifests: 0, found: 0, pending: 0, received: 0 });
  let progress = fresh(here());
  function report(page, changes = {}) {
    if (page !== here()) return;
    if (progress.page !== page) progress = fresh(page);
    for (const [key, amount] of Object.entries(changes)) progress[key] += amount;
    emit({ type: 'quill-subtitles-progress', ...progress });
  }
  // What the service's registry entry adds to the general rules below.
  const hints = globalThis.SubtitleSites.service(location.href)?.capture || {};
  const captureAdapter = globalThis.SubtitleCaptureAdapters?.[globalThis.SubtitleSites.identify(location.href)];
  const subtitleURL = url => /\.(webvtt|vtt|ttml|dfxp|srt|smi)(?:[?#]|$)/i.test(url) || /(?:caption|subtitle)[^?#]*\.xml/i.test(url) || !!hints.subtitle?.test(url);
  const subtitleType = mime => /text\/vtt|application\/(?:ttml|dfxp)\+xml/i.test(mime);
  const metadataURL = url => (/(?:playback|playlist|manifest|asset|\/media\/|\/scenarios\/)/i.test(url) || !!hints.metadata?.test(url)) &&!/\.(mp4|m4s|ts|mpd|m3u8)(?:[?#]|$)/i.test(url);
  // Stream manifests: HLS (subtitles as EXT-X-MEDIA TYPE=SUBTITLES playlists of WebVTT segments) and DASH.
  const hlsURL = url => /\.m3u8(?:[?#]|$)/i.test(url), dashURL = url => /\.mpd(?:[?#]|$)/i.test(url);
  const hlsType = mime => /mpegurl/i.test(mime), dashType = mime => /dash\+xml/i.test(mime);
  // Keys under which playback metadata lists subtitle files whose URLs do not end in a subtitle extension.
  const subtitleKey = key => /caption|subtitle|transcript|timedtext|texttrack/i.test(key);
  // What a response the player received is to us: a subtitle file, a stream manifest, playback metadata, or nothing.
  const responseKind = (url, mime) => subtitleURL(url) || subtitleType(mime) ? 'subtitle'
    : hlsURL(url) || hlsType(mime) || dashURL(url) || dashType(mime) ? 'manifest'
    : metadataURL(url) && /json/i.test(mime) ? 'metadata' : '';
  const otherFile = url =>/\.(woff2?|ttf|otf|png|jpe?g|gif|webp|svg|css|js|json|mp4|m4s|m4a|ts|aac|mp3)(?:[?#]|$)/i.test(url);
  function emit(data) { if (!stopped && data.page === here()) window.postMessage(data, location.origin); }
  // `declared`: the player's own data named this file as a subtitle track.
  function publish(url, text, page, language = '', duration = 0, timeOrigin = 0, declared = false, label = '') {
    if (typeof text !== 'string' || text.length > 5_000_000 || page !== here()) return false;
    const normalized = captureAdapter ? captureAdapter.normalize(url, text, page) : null;
    if (captureAdapter && !normalized) return false;
    if (normalized) ({ text, language, duration, declared } = normalized);
    let name = label; if (!name) try { name = new URL(url, location.href).pathname.split('/').at(-1); } catch { name = 'captions'; }
    const data = { type: 'quill-subtitles-captured', page, name: normalized?.name || name, text, language, duration, timeOrigin, declared, automatic: normalized?.automatic === true };
    buffer.push(data); if (buffer.length > 12) buffer.shift(); emit(data);
    report(page, { received: 1 });
    return true;
  }
  function remote(url) {
    let parsed; try { parsed = new URL(url, location.href); } catch { return null; }
    const localDemo = location.hostname === '127.0.0.1' && parsed.origin === location.origin;
    if (!localDemo && (parsed.protocol !== 'https:' || /^(localhost$|127\.|0\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.|\[|169\.254\.)/i.test(parsed.hostname))) return null;
    return parsed;
  }
  const resourceRequests = new Map();
  function extensionResource(url, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted || stopped || resourceRequests.size >= 12) return reject(new Error('Subtitle request cancelled or busy'));
      const id = crypto.randomUUID(), page = here();
      const finish = (error, data) => { clearTimeout(timer); resourceRequests.delete(id); signal?.removeEventListener('abort', abort); error ? reject(error) : resolve(new Response(data.text, { headers: { 'content-type': data.mime || 'text/plain' } })); };
      const abort = () => finish(new Error('Subtitle request cancelled'));
      const timer = setTimeout(() => finish(new Error('Subtitle request timed out')), 18000);
      resourceRequests.set(id, { page, finish }); signal?.addEventListener('abort', abort, { once: true });
      window.postMessage({ type: 'quill-subtitles-resource-request', id, page, url }, location.origin);
    });
  }
  async function get(url, signal) {
    const parsed = remote(url); if (!parsed) throw new Error('Unsupported subtitle URL');
    try { return await Reflect.apply(fetchOriginal, window, [parsed.href, { credentials: 'same-origin', signal }]); }
    catch (error) {
      if (signal?.aborted || !globalThis.SubtitleSites.subtitleResource(parsed.href, location.href)) throw error;
      return extensionResource(parsed.href, signal);
    }
  }
  // `listed`: the URL was named as a subtitle file by playback metadata or a manifest.
  async function fetchSubtitle(url, page, language, listed = false, declared = listed) {
    const parsed = remote(url); if (!parsed) return;
    if (!listed && !subtitleURL(parsed.href)) return;
    if (captureAdapter?.allowFetch?.(parsed.href) === false) return;
    const key = page + '|' + parsed.href;
    remember(discovered, key, { url: parsed.href, page, language, listed, declared });
    if (stopped || requested.has(key) || Date.now() < (failures.get(key)?.after || 0)) return; requested.add(key);
    report(page, { found: 1, pending: 1 });
    const controller = new AbortController(); downloads.add(controller);
    try {
      const response = await get(parsed.href, controller.signal);
      if (!response.ok) throw new Error('Could not read the subtitle file');
      const text = await response.text();
      // A listed URL may also be an HLS playlist of subtitle segments.
      if (/^#EXTM3U/.test(text)) await segments(parsed.href, text, page, language, controller.signal, declared);
      else if (!publish(parsed.href, text, page, language, 0, 0, declared)) throw new Error('No usable subtitle content');
      failures.delete(key);
    } catch {
      // Cancelled by a stop (the content side stops and resumes as a new page starts): not a failure, so
      // the resume asks again at once instead of after the 2 s backoff (a Shorts swipe lost 2.4 s here).
      if (controller.signal.aborted) {
        requested.delete(key);
        if (!stopped && page === here()) setTimeout(() => void fetchSubtitle(url, page, language, listed, declared), 0);
        return;
      }
      const count = (failures.get(key)?.count || 0) + 1;
      remember(failures, key, { count, after: Date.now() + Math.min(60000, 2000 * 2 ** Math.min(count - 1, 5)) });
      requested.delete(key); emit({ type: 'quill-subtitles-capture-error', page, error: 'The complete subtitle file cannot be read right now' }); }
    finally { downloads.delete(controller); report(page, { pending: -1 }); }
  }
  // An HLS subtitle playlist lists WebVTT segments; they are downloaded in order and joined into one
  // WebVTT file (cues repeated across segment boundaries are kept once). Each segment's
  // X-TIMESTAMP-MAP (MPEGTS/90000 - LOCAL) is taken relative to the first segment's: the player
  // starts the video at that first offset, so a constant map (the usual case) leaves cue times as
  // written and a map that changes mid-stream (a discontinuity) shifts the later cues by the difference.
  const clock = t => t.split(':').reduce((n, part) => n * 60 + Number(part), 0);
  const stamp = t => { const ms = Math.max(0, Math.round(t * 1000)), pad = (n, w = 2) => String(n).padStart(w, '0'); return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(ms % 1000, 3)}`; };
  function timestampMap(text) {
    const map = /X-TIMESTAMP-MAP=([^\n]*)/.exec(text)?.[1]; if (!map) return 0;
    return Number(/MPEGTS:(\d+)/.exec(map)?.[1] || 0) / 90000 - clock(/LOCAL:([\d:.]+)/.exec(map)?.[1] || '0');
  }
  async function segments(url, list, page, language, signal, declared) {
    // A live/sliding window is not a complete episode; never cache it as one.
    if (!/#EXT-X-ENDLIST/.test(list)) throw new Error('Live subtitle playlists are not supported');
    if (/#EXT-X-KEY:(?![^\n]*METHOD=NONE)/.test(list)) throw new Error('Encrypted subtitles are not supported');
    const urls = list.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#')).map(l => new URL(l, url).href);
    const duration = [...list.matchAll(/^#EXTINF:([\d.]+)/gm)].reduce((sum, match) => sum + Number(match[1]), 0);
    const { text, first } = await joinSegments(urls, signal, true);
    publish(url, text, page, language, duration, first, declared);
  }
  // Downloads WebVTT segments in order and joins them into one file. `mapped`: apply each segment's
  // X-TIMESTAMP-MAP (HLS); DASH segments already carry the period's own times.
  async function joinSegments(urls, signal, mapped) {
    if (!urls.length || urls.length > 5000 || urls.some(u => !subtitleURL(u))) throw new Error('Unexpected subtitle playlist');
    const texts = new Array(urls.length); let next = 0, bytes = 0;
    await Promise.all(Array.from({ length: Math.min(6, urls.length) }, async () => {
      while (next < urls.length) {
        const i = next++, response = await get(urls[i], signal);
        if (!response.ok) throw new Error('Could not read a subtitle segment');
        texts[i] = await response.text();
        bytes += texts[i].length;
        if (bytes > 5_000_000) throw new Error('Subtitle playlist is too large');
      }
    }));
    const seen = new Set(), cues = [], first = mapped ? timestampMap(texts[0]) : 0;
    for (const text of texts) {
      const shift = mapped ? timestampMap(text) - first : 0;
      // A bare CR is a line break too (Apple TV writes "difference\rWhen").
      for (const block of text.replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
        const lines = block.split('\n'), at = lines.findIndex(l => l.includes('-->'));
        if (at < 0) continue; // WEBVTT header, X-TIMESTAMP-MAP, STYLE, REGION and NOTE blocks
        let cue = lines.slice(at).join('\n').trim();
        if (Math.abs(shift) > 0.0005) cue = cue.replace(/^([\d:.]+)(\s+-->\s+)([\d:.]+)/, (_, a, arrow, b) => stamp(clock(a) + shift) + arrow + stamp(clock(b) + shift));
        if (!seen.has(cue)) { seen.add(cue); cues.push(cue); }
      }
    }
    if (!cues.length) throw new Error('The subtitle segments are not WebVTT');
    return { text: `WEBVTT\n\n${cues.join('\n\n')}\n`, first };
  }
  // A DASH subtitle track listed as WebVTT segments (SegmentTemplate), across every period of the
  // manifest: with server-inserted ads the episode is cut into periods, and the same track goes on
  // in each one. Bookkept like fetchSubtitle: once per page and track, retried with backoff.
  // `init`: the track is WebVTT in fragmented MP4 (wvtt), with this initialization segment.
  const segmentLists = new Map();
  async function fetchSegments(key, urls, page, language, duration, label, init = '') {
    remember(segmentLists, key, { key, urls, page, language, duration, label, init });
    if (stopped || requested.has(key) || Date.now() < (failures.get(key)?.after || 0)) return; requested.add(key);
    report(page, { found: 1, pending: 1 });
    const controller = new AbortController(); downloads.add(controller);
    try {
      const { text } = init ? await joinFragments(init, urls, controller.signal) : await joinSegments(urls, controller.signal, false);
      if (!publish(key.slice(key.indexOf('|') + 1), text, page, language, duration, 0, true, label)) throw new Error('No usable subtitle content');
      failures.delete(key);
    } catch {
      // Cancelled by a stop (the content side stops and resumes as a new page starts): not a failure, so
      // the resume asks again at once instead of after the 2 s backoff (a Shorts swipe lost 2.4 s here).
      if (controller.signal.aborted) {
        requested.delete(key);
        // (It called fetchSubtitle with names this function does not have: a cancelled track threw instead.)
        if (!stopped && page === here()) setTimeout(() => void fetchSegments(key, urls, page, language, duration, label, init), 0);
        return;
      }
      const count = (failures.get(key)?.count || 0) + 1;
      remember(failures, key, { count, after: Date.now() + Math.min(60000, 2000 * 2 ** Math.min(count - 1, 5)) });
      requested.delete(key); emit({ type: 'quill-subtitles-capture-error', page, error: 'The complete subtitle file cannot be read right now' });
    } finally { downloads.delete(controller); report(page, { pending: -1 }); }
  }
  // WebVTT carried in fragmented MP4 (ISO/IEC 14496-30; DASH codecs="wvtt"). Each fragment's
  // samples are timed by tfdt and trun on the track's timescale (mdhd in the init segment); a
  // sample holds cues (vttc: settings in sttg, text in payl) or nothing (vtte). A cue that lasts
  // across fragments is written again in each one; the copies are joined into one cue.
  function* boxes(view, start, end) {
    for (let at = start; at + 8 <= end;) {
      let size = view.getUint32(at), header = 8;
      const type = String.fromCharCode(view.getUint8(at + 4), view.getUint8(at + 5), view.getUint8(at + 6), view.getUint8(at + 7));
      if (size === 1) { size = Number(view.getBigUint64(at + 8)); header = 16; } else if (size === 0) size = end - at;
      if (size < header || at + size > end) return;
      yield { type, at, start: at + header, end: at + size };
      at += size;
    }
  }
  const child = (view, box, type) => { for (const b of boxes(view, box.start, box.end)) if (b.type === type) return b; return null; };
  function mp4Timescale(buffer) {
    const view = new DataView(buffer); let box = { start: 0, end: view.byteLength };
    for (const type of ['moov', 'trak', 'mdia', 'mdhd']) { box = child(view, box, type); if (!box) return 0; }
    return view.getUint8(box.start) === 1 ? view.getUint32(box.start + 20) : view.getUint32(box.start + 12);
  }
  function wvttCues(buffer, timescale) {
    const view = new DataView(buffer), utf8 = new TextDecoder(), cues = [];
    let mdat = null;
    for (const box of boxes(view, 0, view.byteLength)) if (box.type === 'mdat') { mdat = box; break; }
    for (const moof of boxes(view, 0, view.byteLength)) {
      if (moof.type !== 'moof') continue;
      for (const traf of boxes(view, moof.start, moof.end)) {
        if (traf.type !== 'traf') continue;
        const tfhd = child(view, traf, 'tfhd'), tfdt = child(view, traf, 'tfdt'), trun = child(view, traf, 'trun');
        if (!tfhd || !trun) continue;
        const hf = view.getUint32(tfhd.start) & 0xffffff; let h = tfhd.start + 8, base = moof.at, defaultDuration = 0, defaultSize = 0;
        if (hf & 0x1) { base = Number(view.getBigUint64(h)); h += 8; }
        if (hf & 0x2) h += 4;
        if (hf & 0x8) { defaultDuration = view.getUint32(h); h += 4; }
        if (hf & 0x10) { defaultSize = view.getUint32(h); h += 4; }
        let time = tfdt ? (view.getUint8(tfdt.start) === 1 ? Number(view.getBigUint64(tfdt.start + 4)) : view.getUint32(tfdt.start + 4)) : 0;
        const rf = view.getUint32(trun.start) & 0xffffff, count = view.getUint32(trun.start + 4); let r = trun.start + 8;
        let data = rf & 0x1 ? base + view.getInt32(r) : mdat ? mdat.start : -1; if (rf & 0x1) r += 4;
        if (rf & 0x4) r += 4;
        if (data < 0) continue;
        // No sample has bytes (no sizes in trun, no default in tfhd): nothing to read, however many samples it counts (up to 2^32).
        if (!(rf & 0x200) && !defaultSize) continue;
        for (let i = 0; i < count && r <= trun.end; i++) {
          let duration = defaultDuration, size = defaultSize;
          if (rf & 0x100) { duration = view.getUint32(r); r += 4; }
          if (rf & 0x200) { size = view.getUint32(r); r += 4; }
          if (rf & 0x400) r += 4;
          if (rf & 0x800) r += 4;
          if (data + size > view.byteLength) break;
          for (const vttc of boxes(view, data, data + size)) {
            if (vttc.type !== 'vttc') continue;
            const read = type => { const b = child(view, vttc, type); return b ? utf8.decode(new Uint8Array(buffer, b.start, b.end - b.start)) : ''; };
            const text = read('payl').trim();
            if (text) cues.push({ start: time / timescale, end: (time + duration) / timescale, settings: read('sttg').trim(), text });
          }
          time += duration; data += size;
        }
      }
    }
    return cues;
  }
  async function joinFragments(init, urls, signal) {
    if (!urls.length || urls.length > 5000) throw new Error('Unexpected subtitle playlist');
    const first = await get(init, signal); if (!first.ok) throw new Error('Could not read the subtitle track');
    const timescale = mp4Timescale(await first.arrayBuffer()); if (!(timescale > 0)) throw new Error('The subtitle track is not WebVTT in MP4');
    const parts = new Array(urls.length); let next = 0, bytes = 0;
    await Promise.all(Array.from({ length: Math.min(6, urls.length) }, async () => {
      while (next < urls.length) {
        const i = next++, response = await get(urls[i], signal);
        if (!response.ok) throw new Error('Could not read a subtitle segment');
        const buffer = await response.arrayBuffer(); bytes += buffer.byteLength;
        if (bytes > 5_000_000) throw new Error('Subtitle playlist is too large');
        parts[i] = wvttCues(buffer, timescale);
      }
    }));
    const cues = [];
    for (const cue of parts.flat().sort((a, b) => a.start - b.start)) {
      const same = cues.findLast(c => c.text === cue.text && c.settings === cue.settings && Math.abs(c.end - cue.start) < 0.002);
      if (same) same.end = Math.max(same.end, cue.end); else cues.push(cue);
    }
    if (!cues.length) throw new Error('The subtitle segments are not WebVTT');
    return { text: `WEBVTT\n\n${cues.map(c => `${stamp(c.start)} --> ${stamp(c.end)}${c.settings ? ' ' + c.settings : ''}\n${c.text}`).join('\n\n')}\n` };
  }
  // ISO 8601 durations as DASH writes them (PT1H2M3.5S), in seconds.
  const isoSeconds = value => { const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/.exec(value || ''); return m ? (+(m[1] || 0)) * 86400 + (+(m[2] || 0)) * 3600 + (+(m[3] || 0)) * 60 + (+(m[4] || 0)) : 0; };
  const own = (node, tag) => [...node.children].filter(child => child.localName === tag);
  // The segment URLs of one SegmentTemplate ($Number$, $Time$, $RepresentationID$, $Bandwidth$).
  function templateURLs(template, representation, base, periodSeconds) {
    const media = template.getAttribute('media'); if (!media) return [];
    const timescale = Number(template.getAttribute('timescale')) || 1, start = Number(template.getAttribute('startNumber') ?? 1);
    const fill = (number, time) => media.replace(/\$(Number|Time|RepresentationID|Bandwidth)(?:%0(\d+)d)?\$/g, (_, name, width) => {
      const value = String(name === 'Number' ? number : name === 'Time' ? time : name === 'Bandwidth' ? representation.getAttribute('bandwidth') : representation.getAttribute('id'));
      return width ? value.padStart(Number(width), '0') : value;
    }).replace(/\$\$/g, '$');
    const urls = [], timeline = own(template, 'SegmentTimeline')[0];
    if (timeline) {
      let time = 0, number = start;
      for (const s of own(timeline, 'S')) {
        if (s.hasAttribute('t')) time = Number(s.getAttribute('t'));
        const d = Number(s.getAttribute('d')); let r = Number(s.getAttribute('r') || 0);
        if (!(d > 0)) break;
        if (r < 0) r = Math.max(0, Math.ceil((periodSeconds * timescale - time) / d) - 1);
        for (let i = 0; i <= r && urls.length < 5000; i++) { urls.push(new URL(fill(number++, time), base).href); time += d; }
      }
    } else {
      const d = Number(template.getAttribute('duration'));
      const count = d > 0 && periodSeconds > 0 ? Math.ceil(periodSeconds * timescale / d) : 0;
      for (let i = 0; i < Math.min(count, 5000); i++) urls.push(new URL(fill(start + i, i * d), base).href);
    }
    return urls;
  }
  function segmentedTracks(xml, url, page) {
    const mpd = xml.documentElement, tracks = new Map();
    const baseOf = (node, parent) => { const b = own(node, 'BaseURL')[0]?.textContent.trim(); return b ? new URL(b, parent).href : parent; };
    const root = baseOf(mpd, url), total = isoSeconds(mpd.getAttribute('mediaPresentationDuration'));
    // A period's length: its duration, else up to the next period's start or the stream's end (periodsOf).
    const timed = periodsOf.periods(mpd), periods = timed.length ? timed : own(mpd, 'Period').map(node => ({ node, length: NaN }));
    for (const { node: period, length } of periods) {
      const periodBase = baseOf(period, root), periodSeconds = Number.isFinite(length) && length > 0 ? length : 0;
      for (const set of own(period, 'AdaptationSet')) {
        const mime = set.getAttribute('mimeType') || own(set, 'Representation')[0]?.getAttribute('mimeType') || '';
        const codecs = set.getAttribute('codecs') || own(set, 'Representation')[0]?.getAttribute('codecs') || '';
        const fragmented = /application\/mp4/i.test(mime) && /^wvtt$/i.test(codecs);
        if (!/text\/vtt/i.test(mime) && !fragmented) continue;
        const language = set.getAttribute('lang') || '';
        // English (or unlabelled) full subtitles only; forced narratives cover foreign-language parts only.
        if (language && !/^(?:en|eng)(?:[-_]|$)/i.test(language)) continue;
        if (own(set, 'Role').some(role => /forced/i.test(role.getAttribute('value') || ''))) continue;
        const setBase = baseOf(set, periodBase);
        for (const representation of own(set, 'Representation')) {
          const template = own(representation, 'SegmentTemplate')[0] || own(set, 'SegmentTemplate')[0];
          if (!template || (!fragmented && !/\.(?:web)?vtt(?:[?#]|$)/i.test(template.getAttribute('media') || ''))) continue;
          if (fragmented && !template.getAttribute('initialization')) continue;
          // One track per segment address pattern: the parts of a title share it across periods,
          // while another video in the same stream (a preview, an ad) has its own.
          const base = baseOf(representation, setBase);
          const key = `${page}|${new URL(template.getAttribute('media'), base).href.replace(/[?#].*$/, '')}#${language || 'text'}`;
          const track = tracks.get(key) || { urls: [], language, label: own(set, 'Label')[0]?.textContent.trim() || '', init: '' };
          if (fragmented) track.init ||= new URL(template.getAttribute('initialization').replace(/\$(RepresentationID|Bandwidth)\$/g, (_, name) => representation.getAttribute(name === 'Bandwidth' ? 'bandwidth' : 'id') || ''), base).href;
          for (const u of templateURLs(template, representation, base, periodSeconds)) if (!track.urls.includes(u)) track.urls.push(u);
          tracks.set(key, track);
        }
      }
    }
    // An adapter that knows which track is the title's (wantsTrack) keeps the others from being read.
    for (const [key, track] of tracks) {
      const address = key.slice(key.indexOf('|') + 1).replace(/#[^#]*$/, '');
      if (track.urls.length && captureAdapter?.wantsTrack?.(address, page) !== false) void fetchSegments(key, track.urls, page, track.language, total, track.label, track.init);
    }
  }
  const attributes = line => Object.fromEntries([...line.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)].map(m => [m[1], m[2].replace(/^"|"$/g, '')]));
  const manifestsSeen = new Set();
  function hls(text, url, page) {
    if (!text.includes('#EXT-X-MEDIA')) return; // a media playlist, not the main one
    report(page, { manifests: 1 });
    if (captureAdapter?.playlist?.(text, url, page, captureAPI) === true) return; // the adapter reads it itself
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith('#EXT-X-MEDIA:')) continue;
      const a = attributes(line.slice(13));
      // Forced tracks only cover foreign-language parts; they are not the episode's subtitles.
      if (a.TYPE === 'SUBTITLES' && a.URI && a.FORCED !== 'YES' && (!a.LANGUAGE || /^(?:en|eng)(?:[-_]|$)/i.test(a.LANGUAGE))) void fetchSubtitle(new URL(a.URI, url).href, page, a.LANGUAGE || '', true);
    }
  }
  function dash(text, url, page) {
    const xml = new DOMParser().parseFromString(text, 'application/xml');
    if (xml.querySelector('parsererror')) return;
    // The service's adapter reads what it needs from the manifest (its ad periods, say) and may
    // claim it: a manifest that is not the episode's is then left alone.
    if (captureAdapter?.manifest?.(xml, url, page, captureAPI) === true) return;
    report(page, { manifests: 1 });
    segmentedTracks(xml, url, page);
    const base = new URL(xml.getElementsByTagName('BaseURL')[0]?.parentElement?.localName === 'MPD' ? xml.getElementsByTagName('BaseURL')[0].textContent.trim() : '', url).href;
    for (const set of xml.getElementsByTagName('AdaptationSet')) {
      const mime = set.getAttribute('mimeType') || set.getElementsByTagName('Representation')[0]?.getAttribute('mimeType') || '';
      if (set.getAttribute('contentType') !== 'text' && !/text\/vtt|ttml/i.test(mime)) continue;
      const file = [...set.getElementsByTagName('BaseURL')].at(-1)?.textContent.trim();
      if (file) void fetchSubtitle(new URL(file, base).href, page, set.getAttribute('lang') || '', true);
    }
  }
  // Reads a manifest the player loads in a worker (only its URL appears in the playback metadata).
  async function manifest(url, page) {
    const parsed = remote(url); if (!parsed || manifestsSeen.has(page + '|' + parsed.href)) return;
    manifestsSeen.add(page + '|' + parsed.href);
    try { const response = await get(parsed.href); if (response.ok) inspect(parsed.href, await response.text(), page, response.headers.get('content-type') || ''); } catch { /* the player reports its own errors */ }
  }
  function inspect(url, text, page, mime) {
    if (typeof text !== 'string' || text.length > 5_000_000) return;
    // Keep small master manifests so Retry can rediscover tracks without a page reload.
    if (text.length <= 250000) remember(manifestCopies, page + '|' + url, { url, text, page, mime });
    try {
      if (hlsURL(url) || hlsType(mime) || /^#EXTM3U/.test(text)) hls(text, url, page);
      else if (dashURL(url) || dashType(mime)) dash(text, url, page);
    } catch { /* never interfere with playback */ }
  }
  // A key counts as a language only if the browser knows it as one (so not url, src, type...).
  const languageNames = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });
  const languageCode = key => { try { return /^[a-z]{2,3}(?:[-_][a-z]{2,4})?$/i.test(key) && !/^(id|url|src|uri)$/i.test(key) && !!languageNames.of(key.replace('_', '-')); } catch { return false; } };
  // Only inspect playback metadata already returned to the player, and only follow explicit subtitle URLs.
  function metadata(data, page) {
    report(page, { metadata: 1 });
    if (captureAdapter?.metadata?.(data, page, captureAPI)) return;
    let count = 0;
    function visit(value, language = '', depth = 0, key = '') {
      if (++count > 40000 || depth > 16 || value === null) return;
      if (typeof value === 'string') {
        if (!/^(https?:|\/)/i.test(value)) return;
        if (subtitleURL(value) || (subtitleKey(key) && !otherFile(value))) void fetchSubtitle(value, page, language, subtitleKey(key));
        else if (hlsURL(value) || dashURL(value)) void manifest(value, page);
        return;
      }
      if (typeof value !== 'object') return;
      const lang = typeof value.language === 'string' ? value.language : typeof value.lang === 'string' ? value.lang : typeof value.locale === 'string' ? value.locale : language;
      // Subtitle links are also listed by language code, e.g. { "en": url, "es": url }.
      // Below a subtitle key every link keeps it, e.g. { transcripts: { webvtt: { en: url } } }.
      for (const [name, item] of Object.entries(value)) visit(item, !Array.isArray(value) && languageCode(name) ? name : lang, depth + 1, Array.isArray(value) || languageCode(name) || subtitleKey(key) ? key : name);
    }
    visit(data);
  }
  // Every finished request, for an adapter that recognises its player's own files by address
  // (adapter.response(url, page, api, body)), so it does not wait for the next scan. body() gives the
  // response's text (a promise); call it at once, inside response(), or not at all.
  const seen = (url, at, body) => { try { captureAdapter?.response?.(url, at, captureAPI, body); } catch { /* never in the player's way */ } };
  window.fetch = function (...args) {
    const page = here(), result = Reflect.apply(fetchOriginal, this, args);
    result.then(response => {
      if (!response.ok || Number(response.headers.get('content-length') || 0) > 5_000_000) return;
      seen(response.url, page, () => response.clone().text());
      const mime = response.headers.get('content-type') || '', kind = responseKind(response.url, mime);
      if (kind === 'subtitle') response.clone().text().then(text => publish(response.url, text, page)).catch(() => {});
      else if (kind === 'manifest') response.clone().text().then(text => inspect(response.url, text, page, mime)).catch(() => {});
      else if (kind === 'metadata') response.clone().json().then(data => metadata(data, page)).catch(() => {});
    }).catch(() => {}); return result;
  };
  XMLHttpRequest.prototype.open = function (...args) {
    requests.set(this, { url: String(args[1]), page: here() });
    this.addEventListener('load', () => {
      const request = requests.get(this); if (!request || this.status < 200 || this.status >= 300) return;
      const url = this.responseURL || request.url, mime = this.getResponseHeader('content-type') || '', kind = responseKind(url, mime);
      const xhr = this;
      seen(url, request.page, async () => (typeof xhr.response === 'string' ? xhr.response : xhr.responseType === 'json' ? JSON.stringify(xhr.response) : xhr.responseType === 'arraybuffer' ? new TextDecoder().decode(xhr.response) : xhr.responseText));
      try {
        if (kind === 'subtitle') {
          if (!this.responseType || this.responseType === 'text') publish(url, this.responseText, request.page);
          else if (this.responseType === 'json') publish(url, JSON.stringify(this.response), request.page);
          else if (this.responseType === 'arraybuffer' && this.response.byteLength < 5_000_000) publish(url, new TextDecoder().decode(this.response), request.page);
          else if (this.responseType === 'blob' && this.response?.size <= 5_000_000) this.response.text().then(text => publish(url, text, request.page)).catch(() => {});
        } else if (kind === 'manifest') {
          if (!this.responseType || this.responseType === 'text') inspect(url, this.responseText, request.page, mime);
        } else if (kind === 'metadata') {
          if (this.responseType === 'json') metadata(this.response, request.page);
          else if (!this.responseType || this.responseType === 'text') metadata(JSON.parse(this.responseText), request.page);
        }
      } catch { /* Non-subtitle payloads must never interfere with playback. */ }
    }, { once: true });
    return Reflect.apply(openOriginal, this, args);
  };
  // A <track src> can be loaded directly without touching its enabled/disabled mode.
  function scanTracks() {
    try { captureAdapter?.scan?.(captureAPI); } catch { /* player startup or navigation */ }
    for (const t of document.querySelectorAll('video track[src]')) void fetchSubtitle(t.src, here(), t.srclang || '', false, true);
  }
  // What the service adapters (capture/*.js) share, through captureAPI:
  // - navigatedAt(): when history navigation last changed the page key (a title's manifest is
  //   requested after it);
  // - lastResource(pattern, since): the latest resource the page requested since then, to read a
  //   manifest again when this script arrived after the player's request (the popup injects it
  //   into a tab opened before the extension was loaded);
  // - timeline(page[, value]): where the title is on the <video>'s timeline (services that stitch
  //   ads or other videos into one stream), posted to players/<id>.js on its hello and every
  //   second while ours are on;
  // - dash: reading a manifest's periods;
  // and adapter.seek(time) receives the player adapter's seek requests for the page on screen.
  const service = globalThis.SubtitleSites.identify(location.href), timelines = new Map();
  let navigatedAt = 0;
  try { performance.setResourceTimingBufferSize?.(2000); } catch { /* not supported */ }
  for (const method of globalThis.history ? ['pushState', 'replaceState'] : []) {
    const original = history[method];
    history[method] = function (...args) {
      const before = here(), result = Reflect.apply(original, this, args);
      // A new page is looked at at once (a Shorts swipe changes the address after the video loads).
      if (here() !== before) { navigatedAt = performance.now(); setTimeout(() => { if (!stopped) scanTracks(); }, 0); }
      return result;
    };
  }
  window.addEventListener('popstate', () => { navigatedAt = performance.now(); setTimeout(() => { if (!stopped) scanTracks(); }, 0); });
  function postTimeline() {
    const page = here(), found = active && globalThis.SubtitleSites.watching(location.href) && timelines.get(page);
    if (found) window.postMessage({ type: `quill-subtitles-${service}-timeline`, page, periods: found.periods, ads: found.ads || [], duration: found.duration, mediaDuration: found.mediaDuration || 0 }, location.origin);
  }
  setInterval(postTimeline, 1000);
  const seconds = value => { const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/.exec(value || ''); return m ? (+(m[1] || 0)) * 86400 + (+(m[2] || 0)) * 3600 + (+(m[3] || 0)) * 60 + (+(m[4] || 0)) : NaN; };
  const periodsOf = {
    own: (node, tag) => [...node.children].filter(child => child.localName === tag),
    baseOf: (node, parent) => { const b = periodsOf.own(node, 'BaseURL')[0]?.textContent.trim(); return b ? new URL(b, parent).href : parent; },
    // Each period with its start and length on the stream's timeline (a missing start follows the
    // previous period; a missing duration runs to the next start or the stream's end).
    periods(mpd) {
      const periods = periodsOf.own(mpd, 'Period'), total = seconds(mpd.getAttribute('mediaPresentationDuration'));
      if (periods.length > 400) return [];
      let at = 0;
      return periods.map((node, i) => {
        const given = seconds(node.getAttribute('start')), start = Number.isFinite(given) ? given : at;
        const next = periods[i + 1] && seconds(periods[i + 1].getAttribute('start')), duration = seconds(node.getAttribute('duration'));
        const length = Number.isFinite(duration) ? duration : Number.isFinite(next) ? next - start : total - start;
        at = start + length;
        return { node, start, length };
      });
    },
  };
  const captureAPI = { here, fetchSubtitle, fetchSegments, manifest, dash: periodsOf, active: () => active, status: (state, detail) => emit({ type: 'quill-subtitles-track-state', page: here(), state, detail }),
    navigatedAt: () => navigatedAt,
    lastResource: (pattern, since = navigatedAt) => (performance.getEntriesByType?.('resource') || []).findLast(e => e.startTime >= since && pattern.test(e.name))?.name,
    timeline(page, value) {
      if (value === undefined) return timelines.get(page);
      timelines.delete(page); timelines.set(page, value); if (timelines.size > 12) timelines.delete(timelines.keys().next().value);
      postTimeline();
    } };
  function retryDiscovered() {
    for (const item of [...discovered.values()]) {
      if (item.page === here()) void fetchSubtitle(item.url, item.page, item.language, item.listed, item.declared);
    }
    for (const item of [...segmentLists.values()]) {
      if (item.page === here()) void fetchSegments(item.key, item.urls, item.page, item.language, item.duration, item.label, item.init);
    }
  }
  let lastReplay = 0;
  window.addEventListener('message', e => {
    if (e.source !== window || e.origin !== location.origin) return;
    const message = e.data;
    if (message?.type === 'quill-subtitles-active') {
      active = message.enabled === true; if (!active) captureAdapter?.stop?.();
      return;
    }
    if (message?.type === 'quill-subtitles-resource-result') {
      const pending = resourceRequests.get(message.id);
      if (pending && pending.page === message.page && message.page === here() && (message.error || (typeof message.text === 'string' && message.text.length <= 5_000_000))) pending.finish(message.error ? new Error(message.error) : null, message);
      return;
    }
    if (message?.type === `quill-subtitles-${service}-hello`) { postTimeline(); return; }
    if (message?.type === `quill-subtitles-${service}-seek`) {
      if (message.page === here() && Number.isFinite(message.time) && message.time >= 0) try { captureAdapter?.seek?.(message.time); } catch { /* the player reports its own errors */ }
      return;
    }
    if (message?.type === 'quill-subtitles-stop') { stop(); return; }
    if (message?.type === 'quill-subtitles-resume') { stopped = false; for (const data of buffer) emit(data); retryDiscovered(); scanTracks(); return; }
    if (message?.type !== 'quill-subtitles-replay' || Date.now() - lastReplay < 1000) return;
    lastReplay = Date.now();
    if (message.retry) {
      stopped = false; failures.clear();
      captureAdapter?.retry?.();
      for (const item of [...manifestCopies.values()]) if (item.page === here()) inspect(item.url, item.text, item.page, item.mime);
      retryDiscovered();
    }
    for (const data of buffer) emit(data); scanTracks(); report(here());
  });
  setInterval(() => { if (!stopped) { scanTracks(); retryDiscovered(); } }, 2000);
  scanTracks();
  for (const event of ['yt-navigate-finish', 'yt-player-updated', 'yt-page-data-updated']) {
    if (captureAdapter) window.addEventListener(event, () => { if (!stopped) scanTracks(); });
  }
  // A new video in the page (a Shorts swipe, the next episode) is looked at at once, not at the next scan.
  if (captureAdapter) window.addEventListener('loadedmetadata', event => { if (!stopped && event.target instanceof HTMLMediaElement) scanTracks(); }, true);
})();
