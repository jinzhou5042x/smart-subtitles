import './sites.js';
import { readText } from './network.js';

// A bounded, credential-free fallback for subtitle CDNs without page CORS headers.
export async function readSubtitleResource(url, fetcher = fetch) {
  if (!globalThis.SubtitleSites.subtitleResource(url)) throw new Error('Unsupported subtitle URL');
  const response = await fetcher(url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`Subtitle download failed (${response.status})`);
  const text = await readText(response, 5_000_000, () => new Error('Subtitle file is too large'));
  if (!/^\s*(?:﻿)?(?:WEBVTT|#EXTM3U|<\?xml|<(?:\w+:)?tt[\s>]|\d+\s*\r?\n\d[\d:.]*\s*-->)/.test(text)) throw new Error('Response is not a subtitle or playlist');
  return { text, mime: response.headers.get('content-type') || '' };
}
