// The translator registry, shared by the background worker, settings, the popup and tests.
// Every translator, grouped by how it is reached. Settings and the popup are built from these two
// lists, so a new translator is one entry here (plus its setup, if its kind needs a new one).
// `short` is the one name a translator has everywhere on screen; `name` is the longer one used in
// the list of translators and in the store texts.
export const KINDS = {
  browser: { name: 'In this browser', blurb: 'Free and private: Chrome translates on this computer.' },
  subscription: { name: 'With your ChatGPT plan', blurb: 'Sign in with a plan you already pay for.' },
  api: { name: 'With an API key', blurb: 'The provider bills you. Price of a 45-minute episode, by model.' },
};
// Each API provider's models, from its documentation (checked 2026-11-30): [id, name, effort levels, recommended level].
// 'none' means thinking off. The recommended level is what a new setup starts with:
// strong models translate as well at their lowest level; small ones were measured to lose quality, or the line a
// translation belongs to, with little or no thinking, so theirs is a middle one, GPT-6 Luna apart (measured good at low).
// `effort` is what a setup saved without a level uses, and has the plain cache identity (translation.js): never change it.
// A model not listed is entered by name ("Other model…") and sent without an effort.
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const QWEN38_EFFORTS = ['none', 'low', 'medium', 'xhigh'];
export const PROVIDERS = {
  builtin: { kind: 'browser', name: 'Browser translation', short: 'Chrome', blurb: 'No account needed.' },
  chatgpt: { kind: 'subscription', name: 'ChatGPT subscription', short: 'ChatGPT', blurb: 'Natural translation with your ChatGPT plan.', model: 'gpt-6-luna' },
  google: { kind: 'api', name: 'Google Cloud', short: 'Google Cloud', blurb: 'Machine translation.', baseUrl: 'https://translation.googleapis.com/language/translate/v2', guide: 'https://docs.cloud.google.com/translate/docs/setup' },
  openai: { kind: 'api', name: 'OpenAI API', short: 'OpenAI', company: 'OpenAI', blurb: 'Billed by OpenAI, separately from ChatGPT.', baseUrl: 'https://api.openai.com/v1', model: 'gpt-6-luna', guide: 'https://platform.openai.com/api-keys', effort: 'low', models: [
    ['gpt-6-luna', 'GPT-6 Luna', ['none', 'low', 'medium', 'high', 'xhigh', 'max'], 'low'], ['gpt-6.1-terra', 'GPT-6.1 Terra', ['none', 'low', 'medium', 'high', 'xhigh', 'max'], 'low'],
    ['gpt-6.2-sol', 'GPT-6.2 Sol', ['low', 'medium', 'high', 'xhigh', 'max'], 'low'], ['gpt-6.2-astra', 'GPT-6.2 Astra', ['low', 'medium', 'high', 'xhigh', 'max'], 'low']] },
  claude: { kind: 'api', name: 'Claude API', short: 'Claude', company: 'Anthropic', blurb: 'Billed by Anthropic.', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-haiku-5-5', guide: 'https://platform.claude.com/settings/keys', effort: 'low', models: [
    ['claude-haiku-5-5', 'Claude Haiku 5.5', CLAUDE_EFFORTS, 'medium'], ['claude-sonnet-5-6', 'Claude Sonnet 5.6', CLAUDE_EFFORTS, 'low'],
    ['claude-opus-5-6', 'Claude Opus 5.6', CLAUDE_EFFORTS, 'low'], ['claude-fable-5-2', 'Claude Fable 5.2', CLAUDE_EFFORTS, 'low'],
    // Still served; kept so that a viewer who chose one keeps it.
    ['claude-sonnet-5-5', 'Claude Sonnet 5.5', CLAUDE_EFFORTS, 'low'], ['claude-opus-5-5', 'Claude Opus 5.5', CLAUDE_EFFORTS, 'low']] },
  // The Gemini API with a key from Google AI Studio (not Google Cloud Translation). Its free tier may use what is
  // sent to improve Google's products, so the row says so. 2.5 Flash-Lite: thinking off; the others cannot turn it off.
  gemini: { kind: 'api', name: 'Google Gemini', short: 'Gemini', company: 'Google', blurb: 'Billed by Google. On its free tier, Google may use what you send.', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-3.1-flash-lite', guide: 'https://aistudio.google.com/apikey', effort: 'minimal', models: [
    ['gemini-2.5-flash-lite', 'Gemini 2.5 Flash-Lite', ['none'], 'none'], ['gemini-3.1-flash-lite', 'Gemini 3.1 Flash-Lite', ['minimal', 'low', 'medium', 'high'], 'medium'],
    ['gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite', ['minimal', 'low', 'medium', 'high'], 'medium'], ['gemini-3.8-flash', 'Gemini 3.8 Flash', ['low', 'medium', 'high'], 'medium'],
    ['gemini-helium', 'Gemini Helium', ['minimal', 'low', 'medium', 'high', 'xhigh'], 'low']] },
  deepseek: { kind: 'api', name: 'DeepSeek', short: 'DeepSeek', blurb: 'Billed by DeepSeek.', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', guide: 'https://platform.deepseek.com/api_keys', effort: 'none', models: [
    ['deepseek-flash', 'DeepSeek Flash', ['none', 'low', 'high', 'max'], 'high'], ['deepseek-v4-pro', 'DeepSeek V4 Pro', ['none', 'low', 'high', 'max'], 'none']] },
  // Model Studio serves each key from its own region; a workspace URL (Tokyo, Frankfurt) is entered as Other.
  qwen: { kind: 'api', name: 'Qwen', short: 'Qwen', company: 'Alibaba Cloud', blurb: 'Billed by Alibaba Cloud.', model: 'qwen3.8-flash', hosts: ['aliyuncs.com'], regions: [
    ['Singapore', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1'], ['US (Virginia)', 'https://dashscope-us.aliyuncs.com/compatible-mode/v1'],
    ['China (Beijing)', 'https://dashscope.aliyuncs.com/compatible-mode/v1'], ['Hong Kong', 'https://cn-hongkong.dashscope.aliyuncs.com/compatible-mode/v1']], guide: 'https://www.alibabacloud.com/help/en/model-studio/get-api-key', effort: 'none', models: [
    ['qwen3.8-flash', 'Qwen3.8 Flash', QWEN38_EFFORTS, 'medium'], ['qwen3.8-max', 'Qwen3.8 Max', QWEN38_EFFORTS, 'none'],
    ['qwen4-max', 'Qwen4 Max', ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'], 'none']] },
  // One key for many companies' models; levels from its public model list (checked 2026-12-25). Any other model of
  // its list is entered by name (Other model…).
  openrouter: { kind: 'api', name: 'OpenRouter', short: 'OpenRouter', blurb: 'One key for models from many companies. Billed by OpenRouter.', baseUrl: 'https://openrouter.ai/api/v1', model: 'deepseek/deepseek-v4.1-flash', guide: 'https://openrouter.ai/settings/keys', effort: 'none', models: [
    ['deepseek/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', ['none', 'low', 'high', 'max'], 'high'], ['mistralai/mistral-5-flash', 'Mistral 5 Flash', ['low', 'high', 'max'], 'high'],
    ['z-ai/glm-5.3-flash', 'GLM 5.3 Flash', ['low', 'high', 'max'], 'high'], ['openai/gpt-6-luna', 'GPT-6 Luna', ['none', 'low', 'medium', 'high', 'xhigh', 'max'], 'low'],
    ['anthropic/claude-haiku-5.5', 'Claude Haiku 5.5', ['none', ...CLAUDE_EFFORTS], 'medium'], ['google/gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite', ['minimal', 'low', 'medium', 'high'], 'medium'],
    ['qwen/qwen4-max', 'Qwen4 Max', ['none', 'low', 'high', 'xhigh'], 'none'], ['anthropic/claude-sonnet-5.6', 'Claude Sonnet 5.6', CLAUDE_EFFORTS, 'low']] },
  custom: { kind: 'api', name: 'Other or local server', short: 'Other or local server', row: 'OpenAI-compatible', blurb: 'Any OpenAI-compatible server, or a model on this computer.' },
};
// What translating a whole video again costs with a translator, in a sentence ('' when free).
export function billing(provider) {
  const p = PROVIDERS[provider];
  if (!p || provider === 'builtin' || provider === 'custom') return '';
  return p.kind === 'subscription' ? 'It uses your ChatGPT plan’s usage again.' : `${p.short} bills you for it again.`;
};
// What the listed models cost, in US dollars per million tokens: [input, cached input, output]
// (checked 2026-12-25: Anthropic's model table; Google's pricing page; for OpenAI, DeepSeek and Qwen
// price trackers that agreed). The cost shown is an estimate from the tokens each reply reports;
// the provider's own bill is what counts. Claude: a cache write is counted as plain input (it costs
// 1.25×). DeepSeek: its peak price (twice the off-peak one), so the estimate is at most. Qwen:
// Singapore list prices (other regions differ a little), cached input at the full input price where
// none is published. Google Cloud: per million characters, without its free 500,000 a month.
// Gemini: Google's pricing page; 3.8 Flash at its price from 2027-01-01 (half that until then). OpenRouter: its
// public model list, for the episode estimate only: each reply says what it really cost (costOf).
// A model not listed here ("Other model…", Other or local server) shows its tokens and no price.
export const PRICES_CHECKED = '2026-12-25';
const PRICES = {
  'google': { characters: 20 },
  'openai:gpt-6-luna': [0.10, 0.01, 0.50], 'openai:gpt-6.1-terra': [1, 0.05, 5], 'openai:gpt-6.2-sol': [2, 0.10, 10], 'openai:gpt-6.2-astra': [8, 0.40, 40],
  'claude:claude-haiku-5-5': [0.10, 0.01, 0.50], 'claude:claude-sonnet-5-6': [2, 0.10, 10], 'claude:claude-opus-5-6': [4, 0.20, 20], 'claude:claude-sonnet-5-5': [2, 0.10, 10], 'claude:claude-opus-5-5': [4, 0.20, 20], 'claude:claude-fable-5-2': [8, 0.20, 40],
  'gemini:gemini-2.5-flash-lite': [0.10, 0.01, 0.40], 'gemini:gemini-3.1-flash-lite': [0.25, 0.025, 1.50], 'gemini:gemini-3.5-flash-lite': [0.30, 0.03, 2.50], 'gemini:gemini-3.8-flash': [1.50, 0.15, 7.50], 'gemini:gemini-helium': [1.50, 0.075, 7.50],
  'openrouter:deepseek/deepseek-v4.1-flash': [0.05, 0.018, 0.24], 'openrouter:mistralai/mistral-5-flash': [0.084, 0.01, 0.24], 'openrouter:z-ai/glm-5.3-flash': [0.075, 0.015, 0.25], 'openrouter:openai/gpt-6-luna': [0.10, 0.01, 0.50],
  'openrouter:anthropic/claude-haiku-5.5': [0.10, 0.01, 0.50], 'openrouter:google/gemini-3.5-flash-lite': [0.30, 0.03, 2.50], 'openrouter:qwen/qwen4-max': [1.425, 0.071, 4.275], 'openrouter:anthropic/claude-sonnet-5.6': [2, 0.10, 10],
  'deepseek:deepseek-flash': [0.30, 0.006, 1.20], 'deepseek:deepseek-v4-pro': [1.32, 0.044, 3.96],
  'qwen:qwen3.8-flash': [0.15, 0.15, 0.47], 'qwen:qwen3.8-max': [2, 2, 6], 'qwen:qwen4-max': [1.5, 0.075, 4.5],
};
export const priced = (provider, model) => provider === 'google' || !!PRICES[`${provider}:${model}`];
// A reply's `usage` as plain counts: input (not cached), cached input and output tokens (thinking
// included), or characters for Google Cloud.
export function tokensOf(provider, u = {}) {
  // A count no reply could have (over a billion) is a broken reply: it must not spoil the month's total.
  const n = value => Number.isFinite(value) && value > 0 && value < 1e9 ? value : 0;
  if (provider === 'google') return { characters: n(u.characters) };
  if (provider === 'claude') return { input: n(u.input_tokens) + n(u.cache_creation_input_tokens), cached: n(u.cache_read_input_tokens), output: n(u.output_tokens) };
  if (provider === 'openai') { const cached = n(u.input_tokens_details?.cached_tokens); return { input: Math.max(0, n(u.input_tokens) - cached), cached, output: n(u.output_tokens) }; }
  // Gemini counts its thinking apart from the answer; both are billed as output.
  if (provider === 'gemini') { const cached = n(u.cachedContentTokenCount); return { input: Math.max(0, n(u.promptTokenCount) - cached), cached, output: n(u.candidatesTokenCount) + n(u.thoughtsTokenCount) }; }
  // Chat completions (DeepSeek, Qwen, other servers): prompt_tokens includes the cached part.
  const cached = n(u.prompt_cache_hit_tokens) || n(u.prompt_tokens_details?.cached_tokens);
  return { input: Math.max(0, n(u.prompt_tokens) - cached), cached, output: n(u.completion_tokens) };
}
// What one reply cost: its counts and `usd` (null when the model has no price here).
export function costOf(provider, model, usage) {
  const counts = tokensOf(provider, usage || {});
  if (provider === 'google') return { ...counts, usd: counts.characters * PRICES.google.characters / 1e6 };
  // OpenRouter says what it charged, also for a model with no price here.
  if (provider === 'openrouter' && Number.isFinite(usage?.cost) && usage.cost >= 0 && usage.cost < 1000) return { ...counts, usd: usage.cost };
  const price = PRICES[`${provider}:${model}`];
  return { ...counts, usd: price ? (counts.input * price[0] + counts.cached * price[1] + counts.output * price[2]) / 1e6 : null };
}
// Dollars as the viewer reads them: "<$0.01", "$0.04", "$12.30".
export const aboutMoney = usd => usd > 0 && usd < 0.005 ? money(usd) : `about ${money(usd)}`;
export const money = usd => usd > 0 && usd < 0.005 ? '<$0.01' : `$${(usd || 0).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
// About what a 45-minute episode costs with a model, shown where the model is chosen: a viewer picked a model
// 40 times the price of the default without knowing (2026-12-25). From real episodes run through session.js's
// batches: about 95,000 tokens in and 17,000 out, thinking not counted; 21,000 characters for Google Cloud. null: no price known.
const EPISODE = { input: 95000, output: 17000, characters: 21000 };
export function episodeCost(provider, model) {
  if (provider === 'google') return costOf('google', '', { characters: EPISODE.characters }).usd;
  const price = PRICES[`${provider}:${model}`];
  return Array.isArray(price) ? (EPISODE.input * price[0] + EPISODE.output * price[2]) / 1e6 : null;
}
export const modelInfo = (provider, model) => PROVIDERS[provider]?.models?.find(([id]) => id === model);
// The effort levels a model accepts, empty when it is not a listed model.
export const effortsOf = (provider, model) => modelInfo(provider, model)?.[2] || [];
export const recommendedEffort = (provider, model) => modelInfo(provider, model)?.[3] || '';
// The level used for a model: the one chosen when the model accepts it, else the recommended one, '' for a model
// that is not listed.
export function effortFor(provider, model, chosen = '') {
  return effortsOf(provider, model).includes(chosen) ? chosen : recommendedEffort(provider, model);
}
// A saved setup's level: one saved without a level keeps what it always used, whatever is recommended now.
export const savedEffort = (provider, profile = {}) => effortFor(provider, profile.model || PROVIDERS[provider].model, profile.effort || PROVIDERS[provider].effort);
// How long one request may take: thinking above the lowest levels needs more time.
export const patience = effort => ['medium', 'high', 'xhigh', 'max'].includes(effort) ? 100000 : 25000;
export const EFFORT_NAMES = { none: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };
// Labels for a list of levels: the first is the fastest, the last the slowest and costliest, and
// the provider's default for subtitles is marked.
export const effortLabels = (levels, recommended = 'low') => levels.map((level, i) => [level, (EFFORT_NAMES[level] || level)
  + (level === recommended ? ' · recommended' : i === 0 && levels.length > 1 ? ' · fastest' : i === levels.length - 1 && levels.length > 1 ? ' · slowest' : '')]);
// `target` has no fixed default: the background takes the browser's language (defaultTarget).
// Subtitle colors and backings a viewer can choose (Settings → Subtitles); overlay.js has their values.
// A line's color: one of these, or any other as #rrggbb.
export const isColor = value => typeof value === 'string' && (Object.hasOwn(COLOR_NAMES, value) || /^#[0-9a-f]{6}$/.test(value));
export const COLOR_NAMES = { white: 'White', yellow: 'Yellow', cyan: 'Cyan', green: 'Green', gray: 'Gray' };
export const BACKING_NAMES = { dark: 'Dark', light: 'Light', none: 'None' };
// The letters: their font, weight and edge (overlay.js draws each).
export const FONT_NAMES = { standard: 'Standard', wide: 'Wide', serif: 'Serif' };
export const WEIGHT_NAMES = { regular: 'Regular', semibold: 'Semibold', bold: 'Bold' };
export const EDGE_NAMES = { shadow: 'Soft shadow', outline: 'Outline', thick: 'Thick outline' };
export const DEFAULTS = { enabled: true, provider: 'builtin', concurrency: 4, display: 'both', blurTranslation: false, translationColor: 'white', originalColor: 'white', background: 'dark', fontFamily: 'standard', fontWeight: 'semibold', textEdge: 'shadow', fontSize: 40, subtitleOffset: 0, playbackRate: 1, pauseAfterLine: false, repeatLine: 1, exportTimestamps: false, exportTranslation: false,
  // Sites the extension leaves alone (Settings → Sites): Bilibili until the viewer turns it on (owner, 2026-12-16).
  offSites: ['bilibili', 'iqiyi'] };
// The sites turned off, for preferences saved before a site was added: one that starts off is off until the viewer
// turns it on. `sitesSeen` says which of those the saved choice already knew.
export function sitesOf(saved) {
  const seen = saved.sitesSeen || ['bilibili'], added = DEFAULTS.offSites.filter(id => !seen.includes(id));
  return { offSites: saved.offSites ? [...new Set([...saved.offSites, ...added])] : DEFAULTS.offSites, sitesSeen: DEFAULTS.offSites };
}
export function endpoint(provider, profile = {}) {
  const preset = PROVIDERS[provider]; if (!preset) throw new Error('Unknown translator');
  // A server on this computer may be written without http://.
  const address = String(profile.baseUrl || preset.baseUrl || '').trim().replace(/^(?=(?:localhost|127\.0\.0\.1)(?:[:/]|$))/i, 'http://');
  if (!address) throw new Error('Enter the server’s address first, for example http://localhost:11434/v1.');
  let url; try { url = new URL(address); } catch { throw new Error('This is not a complete address. It should start with https://'); }
  // CSP host sources cannot express IPv6 literals. Keep settings aligned with the policy
  // and ask for a supported address before requesting permission or sending credentials.
  if (url.protocol === 'http:' && url.hostname === '[::1]') throw new Error('Use http://localhost with the same port and path: Chrome cannot allow [::1] here.');
  const loopback = ['127.0.0.1', 'localhost'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !(provider === 'custom' && loopback && url.protocol === 'http:'))) throw new Error('Use an https:// address. Chrome allows http:// only for a server on this computer (localhost).');
  if (preset.baseUrl && url.origin !== new URL(preset.baseUrl).origin) throw new Error('For a different server, use Other or local server.');
  if (preset.hosts && !preset.hosts.some(host => url.hostname.endsWith('.' + host))) throw new Error(`Use the ${preset.short} address from your provider (…${preset.hosts[0]}).`);
  return url.href.replace(/\/$/, '');
}
// The DNR API is declared at installation. Only its specific login hosts need consent here.
// Dynamically granting the API itself can hang updateSessionRules (Chromium issue 551296620).
export const CHATGPT_PERMISSIONS = { origins: ['https://auth.openai.com/*', 'https://api.openai.com/*', 'http://127.0.0.1/*'] };
