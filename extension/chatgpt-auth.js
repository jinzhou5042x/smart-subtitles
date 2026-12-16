// Official Sign in with ChatGPT / Responses flow. Credentials live only in this worker's memory.
import { createLocalJWKSet, jwtVerify } from 'jose';
import { instructionsFor, subtitlePrompt, parseModelSegments } from './translation.js';
import { PROVIDERS } from './translators.js';
import { PRIVATE_REQUEST, readJSON } from './network.js';

export const AUTH_ORIGIN = 'https://auth.openai.com';
export const API_ORIGIN = 'https://api.openai.com';
export const CALLBACK = 'http://127.0.0.1:1455/auth/callback';
const DEFAULT_MODEL = PROVIDERS.chatgpt.model;
export const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
const RESOURCE = `${API_ORIGIN}/v1`, TOKEN_URL = `${AUTH_ORIGIN}/api/accounts/oauth/token`;
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
const TERMINAL_REFRESH = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused']);
const encode = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = () => encode(crypto.getRandomValues(new Uint8Array(32)));
const fail = (message, code = '', status = 0) => Object.assign(new Error(message), { code, status, needsUser: true });
// A failure that may pass by itself (network, timeout, server error): the page tries the batch again.
const transient = (message, code = '', status = 0) => Object.assign(new Error(message), { code, status, needsUser: false });
const safeCode = value => typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,100}$/.test(value) ? value : '';
const safeText = value => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300) : '';
const planState = value => ['granted', 'denied'].includes(value) ? value : '';
// Did the sign-in grant translation with the ChatGPT plan.
const hasPlan = token => !!token?.scopes.includes(PLAN_SCOPE);
const FORM = { 'Content-Type': 'application/x-www-form-urlencoded' };
// Reasoning effort: what a model lists (supported_reasoning_levels), or for a GPT-6 model that lists
// nothing, the levels every GPT-6 model accepts. Subtitles default to the fastest, low.
const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const DEFAULT_EFFORT = 'low';
function effortsOf(model) {
  const listed = Array.isArray(model.supported_reasoning_levels) ? model.supported_reasoning_levels.map(level => typeof level === 'string' ? level : level?.effort).filter(level => EFFORTS.includes(level)) : [];
  return listed.length ? [...new Set(listed)] : /^gpt-6/.test(model.slug) ? ['low', 'medium', 'high'] : [];
}
const effortFor = (model, wanted) => !model?.efforts.length ? '' : model.efforts.includes(wanted) ? wanted : model.efforts.includes(DEFAULT_EFFORT) ? DEFAULT_EFFORT : model.efforts[0];

function apiError(status, data, fallback) {
  const code = safeCode(data?.error?.code || data?.error);
  const messages = {
    subscription_sharing_user_not_eligible: 'OpenAI does not allow ChatGPT plan usage for the account or workspace this connection belongs to. Work workspaces (ChatGPT Business, Enterprise, Edu) may not let apps use their plan, and their admins have no setting for it. In Settings, sign in with your personal ChatGPT account instead, or choose another translator.',
    subscription_sharing_usage_limit_exceeded: 'ChatGPT usage limit reached. Manage your usage on chatgpt.com, or choose another translator.',
    subscription_sharing_usage_unavailable: 'ChatGPT usage could not be checked. Try again later.',
    subscription_sharing_route_not_supported: 'OpenAI has not enabled this request route for this connection.',
    subscription_sharing_unsupported_capability: 'This model or request is not supported by your ChatGPT plan connection.',
    chatpass_v2_scope_not_authorized: 'OpenAI has not authorized this connection to use your ChatGPT plan. In Settings, choose Continue with ChatGPT and allow plan usage again.',
    chatpass_v2_invalid_authorization_context: 'OpenAI did not accept this ChatGPT authorization. Sign in again.',
  };
  // Only what the viewer can change waits for them: their account, plan, quota or request.
  const needsUser = (!!messages[code] && code !== 'subscription_sharing_usage_unavailable') || [400, 401, 403, 404, 429].includes(status);
  return (needsUser ? fail : transient)(messages[code] || fallback, code, status);
}

export class ChatGPTClient {
  #tokens = new Map(); #pending = null; #refreshes = new Map(); #keys = null; #discovery = null;
  constructor({ metadata = {}, fetcher = fetch, now = Date.now } = {}) {
    // Native browser fetch requires Window/WorkerGlobalScope as its receiver.
    // Calling an unbound fetch as this.fetcher throws before sending a request.
    this.fetcher = fetcher.bind(globalThis); this.now = now;
    this.hostId = metadata.hostId || `urn:uuid:${crypto.randomUUID()}`;
    this.active = metadata.active || '';
    this.accounts = new Map((metadata.accounts || []).map(a => [a.id, { id: a.id, subject: a.subject || '', email: a.email || '', model: a.model || DEFAULT_MODEL, effort: EFFORTS.includes(a.effort) ? a.effort : DEFAULT_EFFORT, welcomed: !!a.welcomed, plan: planState(a.plan) }]));
  }
  metadata() { return { hostId: this.hostId, active: this.active, accounts: [...this.accounts.values()] }; }
  status() {
    return { active: this.active, pending: !!this.#pending, login: this.#pending ? { phase: this.#pending.exchanging ? 'verifying' : 'waiting', tabId: this.#pending.tabId } : null, accounts: [...this.accounts.values()].map(a => {
      const token = this.#tokens.get(a.id), models = token?.models || [];
      const connected = !!token, sharing = hasPlan(token);
      return { ...a, connected, sharing, models, ready: sharing && models.some(m => m.slug === a.model) };
    }) };
  }
  async json(url, options = {}) {
    const signal = options.signal || AbortSignal.timeout(15000);
    const stage = url.endsWith('/oauth/token') ? 'Exchange sign-in credentials' : url.endsWith('/jwks.json') ? 'Verify OpenAI identity' : url.endsWith('/models') ? 'Load ChatGPT models' : 'Connect to OpenAI';
    let response;
    try { response = await this.fetcher(url, { ...options, ...PRIVATE_REQUEST, signal }); }
    catch (e) {
      if (signal.aborted && signal.reason?.name !== 'TimeoutError') throw e;
      const host = new URL(url).hostname;
      throw transient(`${stage}: ${signal.aborted ? 'request timed out' : 'Chrome could not complete the request'} to ${host}. Try connecting again. If it keeps failing, check this extension’s site access and your network connection.`, signal.aborted ? 'openai_timeout' : 'openai_network_error');
    }
    const data = await readJSON(response);
    if (!response.ok) throw apiError(response.status, data, 'OpenAI request failed');
    return data;
  }
  postForm(url, params, signal) { return this.json(url, { method: 'POST', headers: FORM, body: new URLSearchParams(params), signal }); }
  async checkConnection() {
    this.#keys = createLocalJWKSet(await this.json(`${AUTH_ORIGIN}/.well-known/jwks.json`, { signal: AbortSignal.timeout(10000) }));
    return { reachable: true };
  }
  async verify(idToken, clientId, nonce) {
    // Refresh once when keys rotate; never use a key URL from an unverified JWT.
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!this.#keys) this.#keys = createLocalJWKSet(await this.json(`${AUTH_ORIGIN}/.well-known/jwks.json`));
      try {
        const { payload } = await jwtVerify(idToken, this.#keys, { issuer: AUTH_ORIGIN, audience: clientId, algorithms: ['RS256', 'ES256'], requiredClaims: ['sub', 'exp', 'iat'], clockTolerance: 5, currentDate: new Date(this.now()) });
        if (typeof payload.sub !== 'string' || !payload.sub || (nonce !== undefined && payload.nonce !== nonce)) throw new Error('Invalid identity');
        return { subject: payload.sub, email: typeof payload.email === 'string' ? payload.email.slice(0, 320) : '' };
      } catch (e) {
        if (attempt === 0 && e.code === 'ERR_JWKS_NO_MATCHING_KEY') { this.#keys = null; continue; }
        throw fail('Could not verify the OpenAI sign-in. Start sign-in again.');
      }
    }
  }
  async begin({ tabId, accountId = '', enablePlan = false }) {
    this.cancel();
    const account = accountId ? this.accounts.get(accountId) : null;
    if (accountId && !account) throw fail('Choose a saved ChatGPT account or add a new one.');
    const attempt = { tabId, accountId, state: random(), nonce: random(), verifier: random(), expires: this.now() + 10 * 60000, controller: new AbortController() };
    this.#pending = attempt;
    const challenge = encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(attempt.verifier))));
    if (this.#pending !== attempt) throw fail('Sign-in cancelled.');
    const query = new URLSearchParams({ client_id: accountId || 'dynamic_agent_client', ext_agent_host_id: this.hostId, response_type: 'code', redirect_uri: CALLBACK, scope: SCOPES, resource: RESOURCE, state: attempt.state, nonce: attempt.nonce, code_challenge_method: 'S256', code_challenge: challenge });
    if (!account) query.set('agent_name_hint', 'Quill Subtitles');
    if (account?.email) query.set('login_hint', account.email);
    // Do not put an ID token into a browser URL/history. OpenAI supports login_hint alone.
    // A returning sign-in silently reuses the previous grant. Ask again whenever that grant was not
    // known to include plan usage, e.g. it was declined or made in another workspace.
    if (enablePlan || (account && account.plan !== 'granted')) query.set('prompt', 'consent');
    return { url: `${AUTH_ORIGIN}/api/accounts/authorize?${query}`, tabId };
  }
  cancel(tabId) {
    if (this.#pending && (tabId === undefined || this.#pending.tabId === tabId)) { this.#pending.controller.abort(); this.#pending = null; return true; }
    return false;
  }
  async finish({ tabId, code, state, clientId, error, errorDescription }) {
    const attempt = this.#pending;
    if (!attempt || attempt.tabId !== tabId || attempt.state !== state || attempt.expires < this.now() || attempt.exchanging) throw fail('This sign-in is expired or does not match. Start sign-in again.');
    if (error) {
      this.cancel();
      const detail = safeText(errorDescription), code = safeCode(error);
      // A work workspace that does not let apps use its plan: the reason in words, not OpenAI's text.
      if (/delegated_access_policy/.test(code + detail)) throw fail('Your work workspace does not let apps use its ChatGPT plan. Sign in with a personal ChatGPT account, or choose another translator.', code);
      if (detail) throw fail(`OpenAI did not complete sign-in: ${detail}`, code);
      throw fail(error === 'access_denied' ? 'ChatGPT sign-in was cancelled. You can continue with another translator.' : 'OpenAI could not complete sign-in. Try again.', code);
    }
    const id = clientId || attempt.accountId;
    if (!id || id === 'dynamic_agent_client' || !/^[a-zA-Z0-9_-]{1,200}$/.test(id) || (attempt.accountId && id !== attempt.accountId)) throw fail('OpenAI returned an unexpected account registration.');
    if (typeof code !== 'string' || !code || code.length > 12000) throw fail('OpenAI did not return a valid authorization code.');
    attempt.exchanging = true;
    // Retain the issued ID even if a one-time authorization code expires during exchange.
    const previous = this.accounts.get(id);
    if (!previous) this.accounts.set(id, { id, subject: '', email: '', model: DEFAULT_MODEL, effort: DEFAULT_EFFORT, welcomed: false });
    try {
      const data = await this.postForm(TOKEN_URL, { grant_type: 'authorization_code', client_id: id, code, code_verifier: attempt.verifier, redirect_uri: CALLBACK, resource: RESOURCE }, AbortSignal.any([attempt.controller.signal, AbortSignal.timeout(20000)]));
      const identity = await this.verify(data.id_token, id, attempt.nonce);
      if (previous?.subject && previous.subject !== identity.subject) throw fail('Sign-in returned a different ChatGPT account. Add it as a new account instead.');
      attempt.controller.signal.throwIfAborted();
      const token = this.tokenSet(data);
      this.accounts.set(id, { ...this.accounts.get(id), ...identity, plan: hasPlan(token) ? 'granted' : 'denied' });
      this.#tokens.set(id, token); this.active = id;
      if (hasPlan(token)) await this.models(id);
      return this.status();
    } finally { if (this.#pending === attempt) this.#pending = null; }
  }
  tokenSet(data, previous) {
    if (typeof data.access_token !== 'string' || !data.access_token || data.access_token.length > 32000 || !Number.isFinite(data.expires_in) || data.expires_in <= 0 || data.expires_in > 86400) throw fail('OpenAI returned incomplete credentials. Sign in again.');
    if ((data.token_type !== undefined && (typeof data.token_type !== 'string' || data.token_type.toLowerCase() !== 'bearer')) || /[\r\n]/.test(data.access_token) || (data.refresh_token !== undefined && (typeof data.refresh_token !== 'string' || !data.refresh_token || data.refresh_token.length > 32000 || /[\r\n]/.test(data.refresh_token)))) throw fail('OpenAI returned invalid credentials. Sign in again.');
    return { access: data.access_token, refresh: typeof data.refresh_token === 'string' ? data.refresh_token : previous?.refresh, idToken: data.id_token || previous?.idToken, scopes: typeof data.scope === 'string' ? data.scope.split(/\s+/) : previous?.scopes || [], expires: this.now() + data.expires_in * 1000, models: previous?.models || [] };
  }
  async access(id) {
    const token = this.#tokens.get(id);
    if (!token) throw fail('Sign in to ChatGPT in Settings. Sign-in lasts until Chrome closes.');
    if (token.expires > this.now() + 60000) return token;
    if (!token.refresh) { this.#tokens.delete(id); throw fail('Your ChatGPT session expired. Sign in again.'); }
    if (!this.#refreshes.has(id)) {
      const refreshing = (async () => {
        try {
          const data = await this.postForm(TOKEN_URL, { grant_type: 'refresh_token', client_id: id, refresh_token: token.refresh, resource: RESOURCE });
          if (data.id_token) {
            const identity = await this.verify(data.id_token, id);
            if (identity.subject !== this.accounts.get(id)?.subject) throw fail('OpenAI returned a different account during renewal. Sign in again.');
          }
          if (this.#tokens.get(id) !== token) throw transient('The ChatGPT connection changed. Retry when ready.');
          const next = this.tokenSet(data, token); this.#tokens.set(id, next); return next;
        } catch (e) { if (TERMINAL_REFRESH.has(e.code) && this.#tokens.get(id) === token) this.#tokens.delete(id); throw e; }
        finally { this.#refreshes.delete(id); }
      })();
      this.#refreshes.set(id, refreshing);
    }
    return this.#refreshes.get(id);
  }
  async models(id = this.active) {
    const token = await this.access(id);
    if (!hasPlan(token)) throw fail('Allow ChatGPT plan usage in Settings first.');
    const data = await this.json(`${RESOURCE}/models`, { headers: { Authorization: `Bearer ${token.access}` } }).catch(e => { throw this.denied(id, e); });
    if (this.#tokens.get(id) !== token) throw fail('The ChatGPT connection changed.');
    if (!Array.isArray(data.models)) throw fail('OpenAI did not return the ChatGPT model list.');
    token.models = data.models.filter(m => m.visibility === 'list' && typeof m.slug === 'string').map(m => ({ slug: m.slug, name: String(m.display_name || m.slug), efforts: effortsOf(m) }));
    return token.models;
  }
  use({ accountId = this.active, model, effort }) {
    const account = this.accounts.get(accountId), token = this.#tokens.get(accountId);
    if (!account || !hasPlan(token)) throw fail('Sign in and allow ChatGPT plan usage first.');
    const chosen = model || account.model, listed = token.models.find(m => m.slug === chosen);
    if (!listed) throw fail('Choose an available model for this ChatGPT account.');
    // A model that lacks the chosen effort keeps the closest default rather than failing a request.
    account.model = chosen; account.effort = effortFor(listed, listed.efforts.includes(effort) ? effort : account.effort) || account.effort; this.active = accountId; return this.status();
  }
  // OpenAI refused the plan grant: the next sign-in for this registration must ask for consent again.
  denied(id, error) {
    const account = this.accounts.get(id);
    if (account && ['chatpass_v2_scope_not_authorized', 'subscription_sharing_user_not_eligible'].includes(error.code)) account.plan = 'denied';
    return error;
  }
  welcome() { const account = this.accounts.get(this.active); if (account) account.welcomed = true; }
  async signOut(id = this.active) {
    this.cancel();
    const token = this.#tokens.get(id); this.#tokens.delete(id);
    let revoked = !token?.refresh;
    if (token?.refresh) {
      try {
        if (!this.#discovery) this.#discovery = await this.json(`${AUTH_ORIGIN}/.well-known/openid-configuration`);
        const url = new URL(this.#discovery.revocation_endpoint);
        if (url.origin !== AUTH_ORIGIN || url.username || url.password) throw new Error('Invalid revocation endpoint');
        for (let n = 0; n < 2; n++) {
          try { await this.postForm(url.href, { token: token.refresh, token_type_hint: 'refresh_token', client_id: id }, AbortSignal.timeout(8000)); revoked = true; break; }
          catch { if (n === 0) await new Promise(resolve => setTimeout(resolve, 500)); }
        }
      } catch {}
    }
    return { revoked, message: revoked ? 'Signed out of Quill Subtitles.' : 'Signed out here. OpenAI did not confirm it; you can also disconnect Quill Subtitles on chatgpt.com in your usage settings.' };
  }
  async translate({ request, target }, signal) {
    const id = this.active, account = this.accounts.get(id), token = await this.access(id);
    signal?.throwIfAborted();
    if (!hasPlan(token)) throw fail('Allow ChatGPT plan usage in Settings first.');
    const listed = token.models.find(m => m.slug === account.model);
    if (!listed) throw fail('The default model is not available to this account. Choose a model in Settings.');
    const effort = effortFor(listed, account.effort);
    let response;
    try {
      response = await this.fetcher(`${RESOURCE}/responses`, { ...PRIVATE_REQUEST, method: 'POST', signal, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token.access}` }, body: JSON.stringify({ model: account.model, instructions: instructionsFor(request.source), input: [{ role: 'user', content: subtitlePrompt(request, target) }], store: false, stream: true, ...(effort ? { reasoning: { effort } } : {}) }) });
    } catch (e) { if (signal?.aborted) throw e; throw transient('Could not reach OpenAI. Retry when your connection is ready.'); }
    if (!response.ok) { let data; try { data = await readJSON(response); } catch {} throw this.denied(id, apiError(response.status, data, 'ChatGPT translation failed')); }
    return readResponsesStream(response, request.cues, signal, target, request.source);
  }
}

export async function readResponsesStream(response, cues, signal, target = '', source = 'en') {
  if (!response.body) throw transient('OpenAI returned no response stream.');
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = '', text = '', total = 0, usage, completed = false;
  const event = block => {
    const payload = block.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    if (!payload || payload === '[DONE]') return;
    let data; try { data = JSON.parse(payload); } catch { throw transient('OpenAI returned an unreadable response stream.'); }
    if (['response.failed', 'error'].includes(data.type)) throw apiError(200, data.response || data, 'ChatGPT translation failed');
    if (data.type === 'response.incomplete') throw transient('ChatGPT did not finish this part.');
    if (data.type === 'response.output_text.delta') text += data.delta || '';
    if (data.type === 'response.completed') {
      const full = data.response?.output?.flatMap(o => o.content || []).filter(c => c.type === 'output_text').map(c => c.text).join('');
      if (full) text = full;
      usage = data.response?.usage || {}; completed = true;
    }
  };
  try {
    while (true) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength; if (total > 2_000_000) throw transient('ChatGPT returned more text than expected.');
      buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n');
      let boundary;
      while ((boundary = buffer.indexOf('\n\n')) !== -1) { const block = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2); event(block); }
    }
    buffer += decoder.decode(); if (buffer.trim()) event(buffer);
    if (!completed) throw transient('ChatGPT’s reply was interrupted.');
    return { segments: parseModelSegments(text, cues, target, source), usage };
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
