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
