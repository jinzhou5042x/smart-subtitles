import test from 'node:test';
import assert from 'node:assert/strict';
import { endpoint, PROVIDERS, effortFor, savedEffort, recommendedEffort, patience, effortsOf, effortLabels } from '../extension/translators.js';
import { validateWindow, validateSegments, cacheKeys, translateRemote, parseModelSegments } from '../extension/translation.js';
const cues = [{ id: 'a', text: 'Hello\nthere & you.', start: 1, end: 3 }, { id: 'b', text: 'Fine.', start: 3, end: 4 }];
const request = { cues, session: 'video1', epoch: 'one', context: [], title: 'Test' };
test('custom endpoints require HTTPS except explicit loopback; presets cannot leak keys to another host', () => {
  assert.equal(endpoint('custom', { baseUrl: 'http://127.0.0.1:11434/v1' }), 'http://127.0.0.1:11434/v1');
  assert.equal(endpoint('custom', { baseUrl: 'http://localhost:11434/v1' }), 'http://localhost:11434/v1');
  assert.throws(() => endpoint('custom', { baseUrl: 'http://[::1]:11434/v1' }), /Use http:\/\/localhost with the same port and path/);
  for (const baseUrl of ['http://evil.example/v1', 'https://key@evil.example', 'https://api.example?key=secret']) assert.throws(() => endpoint('custom', { baseUrl }));
  assert.throws(() => endpoint('google', { baseUrl: 'https://evil.example' }));
});
test('cache identity includes source, timestamps, language, provider, model and endpoint, never keys', async () => {
  const s = { target: 'es', provider: 'custom' }, p = { model: 'one', baseUrl: 'http://localhost:11434/v1', key: 'secret' };
  const keys = await cacheKeys(request, s, p);
  assert.deepEqual(keys, await cacheKeys(request, s, { ...p, key: 'replacement' }));
  for (const changed of [{ ...p, model: 'two' }, { ...p, baseUrl: 'http://localhost:1234/v1' }]) assert.notDeepEqual(keys, await cacheKeys(request, s, changed));
  assert.notDeepEqual(keys, await cacheKeys(request, { ...s, target: 'zh-CN' }, p));
  assert.notDeepEqual(keys, await cacheKeys(request, { ...s, provider: 'openai' }, p));
  assert.notDeepEqual(keys, await cacheKeys({ ...request, sourceHash: 'a'.repeat(64) }, s, p));
  assert.notDeepEqual(keys, await cacheKeys(request, s, { ...p, effort: 'high' }));
  assert.deepEqual(keys, await cacheKeys({ ...request, session: 'new-signed-route', epoch: 'new', title: 'Changed title', cues: cues.map(c => ({ ...c, id: 'new-' + c.id })) }, s, p), 'temporary session and cue IDs cannot invalidate content-based cache');
});
test('Google uses direct API, counts Unicode characters and preserves cue timing', async () => {
  let sent;
  const result = await translateRemote({ provider: 'google', target: 'es' }, { key: 'test' }, request, undefined, async (url, options) => {
    sent = { url, ...options }; return Response.json({ data: { translations: [{ translatedText: 'Hola &amp; tú' }, { translatedText: 'Bien.' }] } });
  });
  assert.equal(sent.headers['X-Goog-Api-Key'], 'test'); assert.equal(sent.redirect, 'error');
  assert.equal(sent.credentials, 'omit'); assert.equal(sent.cache, 'no-store'); assert.equal(sent.referrerPolicy, 'no-referrer');
  assert.equal(JSON.parse(sent.body).q[0], 'Hello there & you.'); assert.equal(result.segments[0].text, 'Hola & tú'); assert.equal(result.segments[0].start, 1);
});
test('cloud adapters parse provider output with exact IDs and reject missing or shuffled cues', async () => {
  for (const provider of ['custom', 'openai', 'claude']) {
    const text = JSON.stringify({ segments: cues.map(c => ({ id: c.id, text: 'translated' })) });
    const body = provider === 'claude' ? { content: [{ type: 'text', text }] } : provider === 'openai' ? { output: [{ content: [{ type: 'output_text', text }] }] } : { choices: [{ message: { content: text } }] };
    const result = await translateRemote({ provider, target: 'es' }, { key: 'test', model: 'model', ...(provider === 'custom' ? { baseUrl: 'http://localhost:1234/v1' } : {}) }, request, undefined, async () => Response.json(body));
    assert.deepEqual(result.segments.map(s => s.sourceIds[0]), ['a', 'b']);
  }
  assert.throws(() => validateSegments([{ sourceIds: ['b'], text: 'B' }, { sourceIds: ['a'], text: 'A' }], cues));
  assert.throws(() => validateWindow({ ...request, cues: Array(17).fill(cues[0]) }));
});
test('API error messages do not expose provider responses or credentials', async () => {
  await assert.rejects(translateRemote({ provider: 'google', target: 'es' }, { key: 'secret-key' }, request, undefined, async () => new Response('secret-key', { status: 401 })), error => !error.message.includes('secret-key') && error.needsUser);
});
test('model diagnostics distinguish a missing array, missing lines and extra lines without recording reply text', () => {
  const cases = [
    [{ translations: ['private-response'] }, { reason: 'missing_segments_array', received: null }],
    [{ segments: [{ id: 'a', text: 'private-response' }] }, { reason: 'count_mismatch', received: 1, missing: 1 }],
    [{ segments: [...cues.map(c => ({ id: c.id, text: 'private-response' })), { id: 'other', text: 'private-response' }] }, { reason: 'count_mismatch', received: 3, unexpected: 1 }],
  ];
  for (const [body, expected] of cases) {
    assert.throws(() => parseModelSegments(JSON.stringify(body), cues), error => {
      assert.equal(error.code, 'subtitle_response_invalid'); assert.equal(error.diagnostic.expected, 2);
      for (const [key, value] of Object.entries(expected)) assert.equal(error.diagnostic[key], value);
      assert.doesNotMatch(JSON.stringify(error.diagnostic) + error.message, /private-response|Hello|Fine/); return true;
    });
  }
});
test('validated context retains bounded accepted translations and drops unrelated fields', () => {
 const r = validateWindow({ ...request, context: [{ ...cues[0], translation: '译文', credential: 'never-send' }, { ...cues[1], translation: 'x'.repeat(7000) }] });
 assert.equal(r.context[0].translation, '译文'); assert.equal(r.context[1].translation.length, 6000);
 assert.equal(r.context[0].credential, undefined);
});
const reply = { segments: cues.map(c => ({ id: c.id, text: 'translated' })) };
const ok = provider => provider === 'gemini' ? { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'thinking', thought: true }, { text: JSON.stringify(reply) }] } }] } : provider === 'claude' ? { content: [{ type: 'text', text: JSON.stringify(reply) }], stop_reason: 'end_turn' }
  : provider === 'openai' ? { status: 'completed', output: [{ type: 'reasoning', summary: [] }, { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(reply) }] }] }
  : { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(reply) } }] };
const profileFor = provider => ({ key: 'k', ...(provider === 'qwen' ? { baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1' } : {}) });
async function sent(provider, extra = {}) { let body; await translateRemote({ provider, target: 'es' }, { ...profileFor(provider), ...extra }, request, undefined, async (url, o) => { body = { url, ...JSON.parse(o.body), headers: o.headers }; return Response.json(ok(provider)); }); return body; }
test('each provider gets its documented request: JSON output, no default thinking, current models', async () => {
  const openai = await sent('openai');
  assert.equal(openai.url, 'https://api.openai.com/v1/responses'); assert.equal(openai.text.format.type, 'json_schema'); assert.equal(openai.text.format.strict, true); assert.equal(openai.reasoning.effort, 'low'); assert.equal(openai.store, false);
  const claude = await sent('claude');
  assert.equal(claude.model, 'claude-haiku-5-5'); assert.equal(claude.output_config.effort, 'low'); assert.equal(claude.output_config.format.type, 'json_schema');
  assert.equal(claude.headers['anthropic-version'], '2023-06-01'); assert.ok(claude.max_tokens >= 16000);
  assert.deepEqual(claude.system.map(s => [s.type, s.cache_control?.type]), [['text', 'ephemeral']], 'the instructions are marked for the prompt cache'); assert.match(claude.system[0].text, /JSON/);
  const deepseek = await sent('deepseek');
  assert.equal(deepseek.url, 'https://api.deepseek.com/chat/completions'); assert.deepEqual(deepseek.thinking, { type: 'disabled' }); assert.equal(deepseek.response_format.type, 'json_object');
  const qwen = await sent('qwen');
  assert.equal(qwen.model, 'qwen3.8-flash'); assert.equal(qwen.enable_thinking, false); assert.equal(qwen.response_format.type, 'json_object');
  assert.match(JSON.stringify(qwen.messages), /JSON/, 'JSON mode requires the word JSON in the prompt');
  assert.throws(() => endpoint('qwen', { baseUrl: 'https://evil.example/compatible-mode/v1' }));
});
test('each API provider lists its models with the effort levels they accept; the chosen effort reaches the request', async () => {
  for (const id of ['openai', 'claude', 'gemini', 'deepseek', 'qwen', 'openrouter']) {
    const preset = PROVIDERS[id];
    assert.ok(preset.models.some(([model]) => model === preset.model), `${id}: the default model is listed`);
    for (const [model, , levels, recommended] of preset.models) { assert.ok(levels.includes(recommended), `${id} ${model}: a recommended level it accepts`); assert.equal(effortFor(id, model), recommended); }
  }
  assert.equal(effortFor('openai', 'gpt-6.2-sol', 'none'), 'low', 'a level the model rejects falls back to the recommended one');
  // Small models get more thinking than strong ones; a setup saved without a level keeps what it used.
  assert.deepEqual([recommendedEffort('claude', 'claude-haiku-5-5'), recommendedEffort('claude', 'claude-opus-5-6'), recommendedEffort('deepseek', 'deepseek-flash')], ['medium', 'low', 'high']);
  assert.deepEqual([savedEffort('claude', { model: 'claude-haiku-5-5' }), savedEffort('deepseek', {}), savedEffort('claude', { model: 'claude-haiku-5-5', effort: 'medium' }), savedEffort('custom', { model: 'llama' })], ['low', 'none', 'medium', '']);
  assert.deepEqual(['', 'none', 'low', 'medium', 'max'].map(patience), [25000, 25000, 25000, 100000, 100000], 'thinking gets time to finish');
  assert.equal(effortFor('openai', 'gpt-6-luna', 'high'), 'high');
  assert.equal(effortFor('claude', 'claude-next-model', 'high'), '', 'a model entered by name gets no effort');
  assert.deepEqual(effortsOf('google', ''), []); assert.deepEqual(effortsOf('custom', 'llama'), []);
  assert.deepEqual(effortLabels(['low', 'medium', 'max']).map(([, label]) => label), ['Low · recommended', 'Medium', 'Max · slowest']);

  assert.equal((await sent('claude', { model: 'claude-opus-5-5', effort: 'xhigh' })).output_config.effort, 'xhigh');
  assert.equal((await sent('claude', { model: 'claude-next-model' })).output_config, undefined, 'an unknown family gets neither effort nor schema');
  assert.equal((await sent('openai', { model: 'gpt-6-luna', effort: 'none' })).reasoning.effort, 'none');
  const deep = await sent('deepseek', { model: 'deepseek-v4-pro', effort: 'high' });
  assert.deepEqual(deep.thinking, { type: 'enabled' }); assert.equal(deep.reasoning_effort, 'high'); assert.equal(deep.max_tokens, undefined, 'room for reasoning');
  const deepOff = await sent('deepseek', { effort: 'none' });
  assert.deepEqual(deepOff.thinking, { type: 'disabled' }); assert.equal(deepOff.reasoning_effort, undefined); assert.equal(deepOff.max_tokens, 8192);
  const qwen = await sent('qwen', { model: 'qwen4-max', effort: 'medium' });
  assert.equal(qwen.enable_thinking, true); assert.equal(qwen.reasoning_effort, 'medium'); assert.equal(qwen.response_format.type, 'json_object');
});
test('Gemini: its own API, a JSON schema, and thinking by level (3 and later) or budget (2.5)', async () => {
  const body = await sent('gemini');
  assert.equal(body.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent'); assert.equal(body.headers['X-Goog-Api-Key'], 'k'); assert.ok(!body.url.includes('key='));
  assert.equal(body.generationConfig.responseMimeType, 'application/json'); assert.deepEqual(body.generationConfig.responseJsonSchema.required, ['segments']); assert.deepEqual(body.generationConfig.thinkingConfig, { thinkingLevel: 'MINIMAL' });
  assert.match(body.systemInstruction.parts[0].text, /subtitle/);
  assert.deepEqual((await sent('gemini', { model: 'gemini-2.5-flash-lite' })).generationConfig.thinkingConfig, { thinkingBudget: 0 });
  assert.deepEqual((await sent('gemini', { model: 'gemini-3.8-flash' })).generationConfig.thinkingConfig, { thinkingLevel: 'MEDIUM' });
  const named = await sent('gemini', { model: 'models/gemini-next' }); assert.match(named.url, /\/models\/gemini-next:generateContent$/); assert.equal(named.generationConfig.thinkingConfig, undefined);
});
test('OpenRouter: chat completions with a JSON schema, thinking off where the model allows it', async () => {
  const body = await sent('openrouter');
  assert.equal(body.url, 'https://openrouter.ai/api/v1/chat/completions'); assert.equal(body.headers.Authorization, 'Bearer k'); assert.equal(body.model, 'deepseek/deepseek-v4.1-flash');
  assert.deepEqual(body.reasoning, { effort: 'none' }); assert.equal(body.response_format.json_schema.strict, true);
  assert.deepEqual((await sent('openrouter', { model: 'mistralai/mistral-5-flash' })).reasoning, { effort: 'high' }, 'a model that always thinks');
  assert.equal((await sent('openrouter', { model: 'some/other' })).reasoning, undefined);
  const answer = body => translateRemote({ provider: 'openrouter', target: 'es' }, profileFor('openrouter'), request, undefined, async () => Response.json(body)).then(r => r, e => e);
  const busy = await answer({ error: { code: 503, message: 'x' }, usage: { cost: 0.01 } }); assert.equal(busy.code, 'rate_limited'); assert.equal(busy.usage.cost, 0.01);
  assert.equal((await answer({ choices: [{ finish_reason: 'error', error: { code: 502 }, message: { content: '' } }] })).needsUser, false);
});
test('an answer in parts (Mistral, thinking) is read without its thinking', async () => {
  const parts = [{ type: 'thinking', thinking: [{ type: 'text', text: 'hm' }] }, { type: 'text', text: JSON.stringify(reply) }];
  const r = await translateRemote({ provider: 'custom', target: 'es' }, { baseUrl: 'https://api.mistral.ai/v1', model: 'mistral-5-nano', key: 'k' }, request, undefined, async () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: parts } }] }));
  assert.equal(r.segments.length, request.cues.length);
});
test('Claude 5.6: low effort by default, no thinking switch, and a schema failure is asked again in smaller parts', async () => {
  for (const model of ['claude-opus-5-6', 'claude-sonnet-5-6']) {
    const body = await sent('claude', { model });
    assert.equal(body.model, model); assert.equal(body.output_config.effort, 'low'); assert.equal(body.output_config.format.type, 'json_schema'); assert.equal(body.thinking, undefined);
  }
  const failed = { content: [{ type: 'text', text: '{"segments":[' }], stop_reason: 'schema_enforcement_failed', usage: { output_tokens: 9 } };
  await assert.rejects(translateRemote({ provider: 'claude', target: 'es' }, { key: 'k', model: 'claude-opus-5-6' }, request, undefined, async () => Response.json(failed)),
    e => e.code === 'subtitle_response_invalid' && e.diagnostic.reason === 'schema_enforcement_failed' && e.usage.output_tokens === 9);
});
test('choosing the provider default effort keeps the saved translations; another effort keeps its own', async () => {
  const s = { target: 'es', provider: 'claude' }, before = await cacheKeys(request, s, { model: 'claude-haiku-5-5' });
  assert.deepEqual(before, await cacheKeys(request, s, { model: 'claude-haiku-5-5', effort: 'low' }));
  assert.notDeepEqual(before, await cacheKeys(request, s, { model: 'claude-haiku-5-5', effort: 'high' }));
  const ds = { target: 'es', provider: 'deepseek' };
  assert.deepEqual(await cacheKeys(request, ds, { model: 'deepseek-flash' }), await cacheKeys(request, ds, { model: 'deepseek-flash', effort: 'none' }));
});
async function failed(provider, status, body, headers = {}) {
  return translateRemote({ provider, target: 'es' }, profileFor(provider), request, undefined, async () => Response.json(body, { status, headers })).then(() => null, e => e);
}
test('errors say whether the viewer must act (key, billing, quota) or a retry will do (rate limit, overload)', async () => {
  for (const [provider, status, body, headers, needsUser, words] of [
    ['openai', 429, { error: { type: 'insufficient_quota', code: 'credit_balance_exhausted' } }, {}, true, /credit/],
    ['openai', 429, { error: { code: 'slow_down' } }, {}, false, /rate limit/],
    ['claude', 402, { type: 'error', error: { type: 'billing_error' } }, {}, true, /balance|billing/],
    ['claude', 429, { error: { type: 'rate_limit_error' } }, { 'retry-after': '5' }, false, /rate limit/],
    ['claude', 429, { error: { type: 'rate_limit_error' } }, {}, true, /spending limit/],
    ['claude', 529, { error: { type: 'overloaded_error' } }, {}, false, /busy/],
    ['deepseek', 402, { error: { message: 'Insufficient Balance' } }, {}, true, /balance/],
    ['qwen', 400, { code: 'Arrearage' }, {}, true, /overdue/],
    ['qwen', 401, { code: 'InvalidApiKey' }, {}, true, /region/],
    ['google', 403, { error: { errors: [{ reason: 'userRateLimitExceeded' }] } }, {}, false, /rate limit/],
    ['google', 403, { error: { errors: [{ reason: 'dailyLimitExceeded' }] } }, {}, true, /daily quota/],
    ['google', 403, { error: { details: [{ reason: 'SERVICE_DISABLED' }] } }, {}, true, /not enabled/],
    ['google', 400, { error: { details: [{ reason: 'API_KEY_INVALID' }] } }, {}, true, /key/],
    ['gemini', 400, { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.', details: [{ reason: 'API_KEY_INVALID' }] } }, {}, true, /key was not accepted/],
    ['gemini', 400, [{ error: { code: 400, message: 'Please pass a valid API key.' } }], {}, true, /key was not accepted/],
    ['gemini', 400, { error: { status: 'FAILED_PRECONDITION', message: 'User location is not supported for the API use.' } }, {}, true, /where you are/],
    ['gemini', 429, { error: { status: 'RESOURCE_EXHAUSTED', details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }, { retryDelay: '34s' }] } }, {}, true, /today/],
    ['gemini', 429, { error: { status: 'RESOURCE_EXHAUSTED', details: [{ violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier' }] }, { retryDelay: '34s' }] } }, {}, false, /rate limit/],
    ['openrouter', 402, { error: { code: 402, message: 'Insufficient credits' } }, {}, true, /credit/],
    ['openrouter', 402, { error: { code: 402, message: 'credits held by requests in flight, insufficient credits', metadata: { limit_source: 'openrouter_in_flight_budget' } } }, {}, false, /busy/],
    ['openrouter', 403, { error: { code: 403 } }, {}, true, /blocked/],
  ]) {
    const error = await failed(provider, status, body, headers);
    assert.equal(error.needsUser, needsUser, `${provider} ${status} ${JSON.stringify(body)}`); assert.match(error.message, words);
  }
});
test('Gemini says in the body how long to wait', async () => {
  const error = await failed('gemini', 429, { error: { details: [{ retryDelay: '34.2s' }] } }, {});
  assert.equal(error.code, 'rate_limited'); assert.equal(error.diagnostic.retryAfter, 35);
});
test('cut-off, refused and empty replies are retried rather than shown', async () => {
  for (const [provider, body] of [['openai', { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }], ['openai', { status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }] }],
    ['gemini', { candidates: [{ finishReason: 'MAX_TOKENS' }] }], ['gemini', { promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } }], ['gemini', { candidates: [{ finishReason: 'SAFETY' }] }],
    ['claude', { content: [], stop_reason: 'max_tokens' }], ['deepseek', { choices: [{ finish_reason: 'stop', message: { content: '' } }] }], ['qwen', { choices: [{ finish_reason: 'length', message: { content: '{"seg' } }] }]]) {
    const error = await translateRemote({ provider, target: 'es' }, profileFor(provider), request, undefined, async () => Response.json(body)).then(() => null, e => e);
    assert.ok(error && error.needsUser === false, `${provider} ${JSON.stringify(body)}`);
  }
});
test('a line returned in English is rejected as untranslated before anything is saved', () => {
  const lines = [{ id: 'a', text: 'dollars, which are things like stocks,', start: 0, end: 1 }, { id: 'b', text: 'OK.', start: 1, end: 2 }];
  const reply = JSON.stringify({ segments: [{ id: 'a', text: 'Dollars, which are things like stocks' }, { id: 'b', text: 'OK.' }] });
  assert.throws(() => parseModelSegments(reply, lines, 'zh-CN'), e => e.diagnostic.reason === 'untranslated' && e.diagnostic.copied === 1 && !JSON.stringify(e.diagnostic).includes('stocks'));
  assert.equal(parseModelSegments(reply, lines, 'en').length, 2, 'not for an English target');
  assert.equal(parseModelSegments(JSON.stringify({ segments: [{ id: 'a', text: '美元，比如股票，' }, { id: 'b', text: 'OK.' }] }), lines, 'zh-CN').length, 2, 'a short line may stay as it is');
  // Alone in its request (after the batch was halved down to it), the English is kept: a lyric or a
  // name, not a reason to stop the episode.
  assert.equal(parseModelSegments(JSON.stringify({ segments: [{ id: 'a', text: 'dollars, which are things like stocks,' }] }), lines.slice(0, 1), 'zh-CN')[0].text, 'dollars, which are things like stocks,');
});

test('lyrics left in English are not taken for an untranslated line', async () => {
  const { parseModelSegments } = await import('../extension/translation.js');
  const lines = [{ id: 'a', text: '♪ I will follow you into the dark ♪' }, { id: 'b', text: 'Where are you going tonight?' }];
  const reply = JSON.stringify({ segments: [{ id: 'a', text: '♪ I will follow you into the dark ♪' }, { id: 'b', text: '¿Adónde vas esta noche?' }] });
  assert.equal(parseModelSegments(reply, lines, 'es').length, 2);
});


test('a line of only names stays as written without counting as untranslated; the prompt says which names stay', async () => {
  const { parseModelSegments, instructionsFor } = await import('../extension/translation.js');
  const lines = [{ id: 'a', text: 'Instagram, TikTok, YouTube, Snapchat.' }, { id: 'b', text: 'Where are you going tonight?' }, { id: 'c', text: 'Ask Dr. Patel and Jace Chen tomorrow.' }];
  const reply = JSON.stringify({ segments: [{ id: 'a', text: 'Instagram, TikTok, YouTube, Snapchat.' }, { id: 'b', text: '你今晚要去哪儿？' }, { id: 'c', text: '明天问问 Patel 医生和 Jace Chen。' }] });
  assert.equal(parseModelSegments(reply, lines, 'zh-CN').length, 3);
  // A sentence with ordinary words copied is still caught.
  const copied = JSON.stringify({ segments: [{ id: 'a', text: 'Instagram, TikTok, YouTube, Snapchat.' }, { id: 'b', text: 'Where are you going tonight?' }, { id: 'c', text: '明天问问 Patel 医生。' }] });
  assert.throws(() => parseModelSegments(copied, lines, 'zh-CN'), e => e.diagnostic.copied === 1);
  for (const rule of ['into Spanish', 'people, brands', 'apps', 'usernames', 'acronyms', 'countries, well-known places', 'very famous people', 'Nothing else stays in English', '10 miles (16 km)']) assert.ok(instructionsFor('en', 'es').includes(rule), rule);
  assert.match(instructionsFor('en', 'ja'), /Leave as written: brands.*people in katakana/s);
});
test('the prompt tells the lines before the cues from the ones after', async () => {
  const { subtitlePrompt } = await import('../extension/translation.js'), line = (id, start, more) => ({ id, start, end: start + 1, text: id, ...more });
  const sent = JSON.parse(subtitlePrompt({ title: 'T', cues: [line('c', 3), line('d', 4)], context: [line('a', 1, { translation: 'A' }), line('b', 2), line('e', 5), line('f', 6, { translation: 'F' })] }));
  assert.deepEqual(sent, { title: 'T', before: [{ text: 'a', translation: 'A' }, { text: 'b' }], cues: [{ id: 'c', text: 'c' }, { id: 'd', text: 'd' }], after: [{ text: 'e' }, { text: 'f', translation: 'F' }] });
});
// The owner fixed this wording as final (2026-12-26): change it, and these, only when the owner asks.
test('the translation prompt is the agreed one, word for word', async () => {
  const { instructionsFor, hash } = await import('../extension/translation.js');
  const agreed = { 'en>zh-CN': '0dd0c176576bd626', 'en>es': '90fbd57fda9daca8', 'en>ja': 'ae224e689cc773b0', 'zh>en': '95589eff6d83fb06', 'zh>ja': 'c274074c4bfc6a6c' };
  for (const [pair, expected] of Object.entries(agreed)) assert.equal((await hash(instructionsFor(...pair.split('>')))).slice(0, 16), expected, `${pair}: the wording changed`);
});
