// Loads capture.js in a sandbox (on a site without its own capture adapter) with its inner helpers
// exposed, so the parsers of untrusted manifests and segments can be fuzzed directly. The file under
// extension/ is not changed: the exports are added to the source text read here.
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import '../../extension/sites.js';
import { DOMParser } from './xml.mjs';

const read = file => readFile(new URL('../../extension/' + file, import.meta.url), 'utf8');
const INTERNALS = ['boxes', 'mp4Timescale', 'wvttCues', 'joinSegments', 'joinFragments', 'templateURLs', 'segmentedTracks', 'timestampMap', 'isoSeconds', 'attributes', 'hls', 'dash', 'inspect', 'metadata', 'periodsOf', 'stamp', 'clock'];

export async function captureInternals({ files = {}, page = 'https://www.hulu.com/watch/abc' } = {}) {
  const listeners = new Map(), messages = [], requests = [];
  const location = new URL(page), origin = location.origin;
  const window = {
    addEventListener(name, fn) { const list = listeners.get(name) || []; list.push(fn); listeners.set(name, list); },
    postMessage(data) { messages.push(data); for (const fn of listeners.get('message') || []) fn({ source: window, origin, data }); },
    async fetch(value) {
      const url = String(value); requests.push(url);
      const body = typeof files === 'function' ? files(url) : files[url];
      const result = new Response(body ?? '', { status: body != null ? 200 : 404 });
      Object.defineProperty(result, 'url', { value: url }); return result;
    },
  };
  class XHR { open() {} addEventListener() {} }
  const history = { pushState() {}, replaceState() {} };
  const context = vm.createContext({ window, location, history, SubtitleSites: globalThis.SubtitleSites, XMLHttpRequest: XHR, URL, Response, Intl, TextDecoder, AbortController, DOMParser, DataView, Uint8Array, crypto: globalThis.crypto,
    performance: { now: () => 1000, getEntriesByType: () => [], setResourceTimingBufferSize() {} }, setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {},
    document: { querySelector: () => null, querySelectorAll: () => [] }, HTMLMediaElement: class {} });
  vm.runInContext(await read('sites.js'), context);
  const source = (await read('capture.js')).replace(/\}\)\(\);\s*$/, `globalThis.__captureInternals = { ${INTERNALS.join(', ')} };\n})();`);
  if (!source.includes('__captureInternals')) throw new Error('capture.js no longer ends as expected');
  vm.runInContext(source, context, { filename: 'capture.js' });
  for (const fn of listeners.get('message') || []) fn({ source: window, origin, data: { type: 'smart-subtitles-active', enabled: true } });
  return { ...context.__captureInternals, window, messages, requests, context };
}
