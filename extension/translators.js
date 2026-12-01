// The translator registry, shared by the background worker, settings, the popup and tests.
// Every translator, grouped by how it is reached. Settings and the popup are built from these two
// lists, so a new translator is one entry here (plus its setup, if its kind needs a new one).
export const KINDS = {
  browser: { name: 'Browser', blurb: 'Built into the browser. Free, no account.' },
  subscription: { name: 'Subscription', blurb: 'Sign in with a plan you already pay for.' },
  api: { name: 'API key', blurb: 'Your own key, billed by the provider.' },
};
// Each API provider's models, from its documentation (checked 2026-11-30): [id, name, effort levels].
// `effort` is the provider's default level for subtitles; 'none' means thinking off. A model not
// listed is entered by name ("Other model…") and sent without an effort.
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const QWEN38_EFFORTS = ['none', 'low', 'medium', 'xhigh'];
export const PROVIDERS = {
  builtin: { kind: 'browser', name: 'Browser translation', short: 'Chrome', blurb: 'Free and private, on this computer.' },
  chatgpt: { kind: 'subscription', name: 'ChatGPT subscription', short: 'ChatGPT', blurb: 'Natural translation with your ChatGPT plan.', model: 'gpt-6-luna' },
  google: { kind: 'api', name: 'Google Cloud', short: 'Google Cloud', blurb: 'Fast machine translation.', baseUrl: 'https://translation.googleapis.com/language/translate/v2', guide: 'https://docs.cloud.google.com/translate/docs/setup' },
  openai: { kind: 'api', name: 'OpenAI API', short: 'OpenAI', blurb: 'Billed by OpenAI, separately from ChatGPT.', baseUrl: 'https://api.openai.com/v1', model: 'gpt-6-luna', guide: 'https://platform.openai.com/api-keys', effort: 'low', models: [
    ['gpt-6-luna', 'GPT-6 Luna', ['none', 'low', 'medium', 'high', 'xhigh', 'max']], ['gpt-6.1-terra', 'GPT-6.1 Terra', ['none', 'low', 'medium', 'high', 'xhigh', 'max']],
    ['gpt-6.2-sol', 'GPT-6.2 Sol', ['low', 'medium', 'high', 'xhigh', 'max']], ['gpt-6.2-astra', 'GPT-6.2 Astra', ['low', 'medium', 'high', 'xhigh', 'max']]] },
  claude: { kind: 'api', name: 'Claude API', short: 'Claude', blurb: 'Billed by Anthropic.', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-haiku-5-5', guide: 'https://platform.claude.com/settings/keys', effort: 'low', models: [
    ['claude-haiku-5-5', 'Claude Haiku 5.5', CLAUDE_EFFORTS], ['claude-sonnet-5-5', 'Claude Sonnet 5.5', CLAUDE_EFFORTS],
    ['claude-opus-5-5', 'Claude Opus 5.5', CLAUDE_EFFORTS], ['claude-fable-5-2', 'Claude Fable 5.2', CLAUDE_EFFORTS]] },
  // Thinking is off ('none') by default: faster and cheaper for subtitles.
  deepseek: { kind: 'api', name: 'DeepSeek', short: 'DeepSeek', blurb: 'Billed by DeepSeek.', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', guide: 'https://platform.deepseek.com/api_keys', effort: 'none', models: [
    ['deepseek-flash', 'DeepSeek Flash', ['none', 'low', 'high', 'max']], ['deepseek-v4-pro', 'DeepSeek V4 Pro', ['none', 'low', 'high', 'max']]] },
  // Model Studio serves each key from its own region; a workspace URL (Tokyo, Frankfurt) is entered as Other.
  qwen: { kind: 'api', name: 'Qwen', short: 'Qwen', blurb: 'Billed by Alibaba Cloud.', model: 'qwen3.8-flash', hosts: ['aliyuncs.com'], regions: [
    ['Singapore', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1'], ['US (Virginia)', 'https://dashscope-us.aliyuncs.com/compatible-mode/v1'],
    ['China (Beijing)', 'https://dashscope.aliyuncs.com/compatible-mode/v1'], ['Hong Kong', 'https://cn-hongkong.dashscope.aliyuncs.com/compatible-mode/v1']], guide: 'https://www.alibabacloud.com/help/en/model-studio/get-api-key', effort: 'none', models: [
    ['qwen3.8-flash', 'Qwen3.8 Flash', QWEN38_EFFORTS], ['qwen3.8-max', 'Qwen3.8 Max', QWEN38_EFFORTS],
    ['qwen4-max', 'Qwen4 Max', ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']]] },
  custom: { kind: 'api', name: 'Other / local model', short: 'Other / local', blurb: 'Any OpenAI-compatible server, or a model on this computer.' },
};
export const modelInfo = (provider, model) => PROVIDERS[provider]?.models?.find(([id]) => id === model);
// The effort levels a model accepts, empty when it is not a listed model.
export const effortsOf = (provider, model) => modelInfo(provider, model)?.[2] || [];
// The level used for a model: the saved one when the model accepts it, else the provider's default
// (or the nearest level the model has), '' for a model that is not listed.
export function effortFor(provider, model, saved = '') {
  const levels = effortsOf(provider, model); if (!levels.length) return '';
  if (levels.includes(saved)) return saved;
  const preferred = PROVIDERS[provider].effort;
  return levels.includes(preferred) ? preferred : levels[0];
}
export const EFFORT_NAMES = { none: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };
// Labels for a list of levels: the first is the fastest, the last the slowest.
export const effortLabels = levels => levels.map((level, i) => [level, (EFFORT_NAMES[level] || level) + (i === 0 && levels.length > 1 ? ' · fastest' : i === levels.length - 1 && levels.length > 1 ? ' · slowest' : '')]);
export const DEFAULTS = { enabled: true, target: 'zh-CN', provider: 'builtin', fontSize: 60, subtitleOffset: 0, playbackRate: 1, pauseAfterLine: false, repeatLine: 1, exportTimestamps: false, exportTranslation: false };
export function endpoint(provider, profile = {}) {
  const preset = PROVIDERS[provider]; if (!preset) throw new Error('Unknown translator');
  const url = new URL(profile.baseUrl || preset.baseUrl);
  // CSP host sources cannot express IPv6 literals. Keep settings aligned with the policy
  // and ask for a supported address before requesting permission or sending credentials.
  if (url.protocol === 'http:' && url.hostname === '[::1]') throw new Error('Use http://localhost with the same port and path for your local model; Chrome cannot allow an IPv6 literal in this connection policy.');
  const loopback = ['127.0.0.1', 'localhost'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !(provider === 'custom' && loopback && url.protocol === 'http:'))) throw new Error('Use HTTPS, or HTTP on localhost for your own model');
  if (preset.baseUrl && url.origin !== new URL(preset.baseUrl).origin) throw new Error('Use Other / local model for a different API server');
  if (preset.hosts && !preset.hosts.some(host => url.hostname.endsWith('.' + host))) throw new Error(`Use the ${preset.short} address from your provider (…${preset.hosts[0]})`);
  return url.href.replace(/\/$/, '');
}
