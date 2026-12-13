import './sites.js';
// Bounded network reads and deadlines: nothing from outside is buffered or awaited without a limit.
// Credentialed API responses must be bounded before buffering or parsing them.
export const PRIVATE_REQUEST = { credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer' };

// The body as text, stopped and cancelled as soon as it passes `limit` bytes.
export async function readText(response, limit, tooLarge) {
  if (Number(response.headers.get('content-length')) > limit) { await response.body?.cancel(); throw tooLarge(); }
  if (!response.body) return '';
  const reader = response.body.getReader(), decoder = new TextDecoder(), parts = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw tooLarge();
      parts.push(decoder.decode(value, { stream: true }));
    }
    parts.push(decoder.decode());
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  return parts.join('');
}

export async function readJSON(response, limit = 1_000_000) {
  const text = await readText(response, limit, () => new Error('The server returned too much data for this request.'));
  try { return JSON.parse(text || '{}'); }
  catch { throw new Error(`The server returned unreadable JSON (HTTP ${response.status}).`); }
}

// A bounded, credential-free fallback for subtitle CDNs without page CORS headers.
export async function readSubtitleResource(url, fetcher = fetch) {
  if (!globalThis.SubtitleSites.subtitleResource(url)) throw new Error('Unsupported subtitle URL');
  const response = await fetcher(url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`Subtitle download failed (${response.status})`);
  const text = await readText(response, 5_000_000, () => new Error('Subtitle file is too large'));
  if (!/^\s*(?:﻿)?(?:WEBVTT|#EXTM3U|<\?xml|<(?:\w+:)?tt[\s>]|\d+\s*\r?\n\d[\d:.]*\s*-->)/.test(text)) throw new Error('Response is not a subtitle or playlist');
  return { text, mime: response.headers.get('content-type') || '' };
}

// Bound UI/browser operations even if a browser API never settles.
export function withDeadline(promise, milliseconds, message, signal) {
  return new Promise((resolve, reject) => {
    let finished = false;
    const finish = (fn, value) => { if (finished) return; finished = true; clearTimeout(timer); signal?.removeEventListener('abort', abort); fn(value); };
    const abort = () => finish(reject, signal.reason || new Error('Sign-in cancelled.'));
    const timer = setTimeout(() => finish(reject, new Error(message)), milliseconds);
    signal?.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(value => finish(resolve, value), error => finish(reject, error));
    if (signal?.aborted) abort();
  });
}
