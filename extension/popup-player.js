import './sites.js';

// Content scripts also run in frames. The popup belongs to the main player page,
// so unrelated child-frame responses must not win the diagnostics request.
// The isolated-world scripts in the manifest's order; both come from the registry in sites.js.
export const PAGE_SCRIPTS = globalThis.SubtitleSites.pageScripts;
const reconnecting = new Map();
const attempted = new Map();
const failures = new Map();
const connectionIssue = detail => ({ connectionIssue: true, tone: 'error', status: 'Not connected to this page', detail });
export async function playerMessage(tabs, message, tab, scripting) {
  if (!tab) [tab] = await tabs.query({ active: true, currentWindow: true });
  if (!tab) return null;
  try { return await tabs.sendMessage(tab.id, message, { frameId: 0 }); }
  catch {
    if (message.type !== 'diagnostics' || tab.status === 'loading' || !globalThis.SubtitleSites.identify(tab.url)) return null;
    if (typeof scripting?.executeScript !== 'function') return connectionIssue('Reload this extension in chrome://extensions to finish applying the update.');
    // Coalesce popup polls and avoid reinjecting repeatedly when access is denied.
    const key = `${tab.id}|${tab.url}`;
    if (!reconnecting.has(key)) {
      if (Date.now() - (attempted.get(key) || 0) < 10000) return failures.get(key) || null;
      attempted.set(key, Date.now());
      reconnecting.set(key, (async () => {
        const target = { tabId: tab.id, frameIds: [0] };
        await scripting.executeScript({ target, world: 'MAIN', files: globalThis.SubtitleSites.captureScripts });
        await scripting.executeScript({ target, world: 'ISOLATED', files: [...PAGE_SCRIPTS] });
        return tabs.sendMessage(tab.id, message, { frameId: 0 });
      })());
    }
    try { const result = await reconnecting.get(key); failures.delete(key); return result; }
    catch (error) {
      // Preserve the actual failure locally; never label all failures as denied site access.
      console.warn('Subtitle connection recovery failed:', error);
      const state = connectionIssue('Reload the page to connect Quill Subtitles.');
      failures.set(key, state); return state;
    }
    finally { reconnecting.delete(key); }
  }
}

// What the popup's card shows for the active tab: the page's own report when there is one.
// Where it works: the sites with English subtitles only (owner, 2026-12-16: the card does not name Bilibili).
const worksWith = () => {
  const S = globalThis.SubtitleSites, names = S.services.filter(s => !s.development && (s.source || 'en') === 'en').map(s => s.name);
  return `Works with English subtitles on ${new Intl.ListFormat('en', { type: 'conjunction' }).format(names)}.`;
};
// The service of the tab, when it is one turned off in Settings → Sites.
export function siteOff(tab, offSites = []) {
  const S = globalThis.SubtitleSites, id = S.identify(tab?.url);
  return id && offSites.includes(id) ? S.services.find(s => s.id === id) : null;
}
export function playerState(tab, info, enabled, offSites = []) {
  const off = siteOff(tab, offSites);
  // One click turns on both the switch and this site (owner, 2026-12-16: it took two).
  if (!enabled) return { tone: 'off', status: 'Bilingual subtitles are off', detail: '', action: 'turnOn', site: off?.id };
  if (off) return { tone: 'off', status: `Off on ${off.name}`, detail: 'Turned off for this site in Settings → Sites.', action: 'turnOnSite', site: off.id };
  if (info) return info;
  if (!globalThis.SubtitleSites.identify(tab?.url)) return { status: 'Open a video to start', detail: worksWith() };
  return { status: 'Connecting to the video…', detail: '' };
}
