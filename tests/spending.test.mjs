import test from 'node:test';
import assert from 'node:assert/strict';
import { PROVIDERS, tokensOf, costOf, money, priced, episodeCost } from '../extension/translators.js';

test('every listed API model has a price', () => {
  for (const [id, p] of Object.entries(PROVIDERS)) for (const [model] of p.models || []) assert.ok(priced(id, model), `${id} ${model}`);
  assert.ok(priced('google', '')); assert.ok(!priced('custom', 'llama')); assert.ok(!priced('claude', 'some-other-model'));
});

test('usage of each provider becomes plain counts, cached input apart', () => {
  assert.deepEqual(tokensOf('claude', { input_tokens: 900, cache_creation_input_tokens: 100, cache_read_input_tokens: 2000, output_tokens: 300 }), { input: 1000, cached: 2000, output: 300 });
  assert.deepEqual(tokensOf('openai', { input_tokens: 1500, input_tokens_details: { cached_tokens: 500 }, output_tokens: 200 }), { input: 1000, cached: 500, output: 200 });
  assert.deepEqual(tokensOf('deepseek', { prompt_tokens: 1000, prompt_cache_hit_tokens: 400, prompt_cache_miss_tokens: 600, completion_tokens: 50 }), { input: 600, cached: 400, output: 50 });
  assert.deepEqual(tokensOf('qwen', { prompt_tokens: 1000, prompt_tokens_details: { cached_tokens: 100 }, completion_tokens: 50 }), { input: 900, cached: 100, output: 50 });
  assert.deepEqual(tokensOf('gemini', { promptTokenCount: 1000, cachedContentTokenCount: 200, candidatesTokenCount: 50, thoughtsTokenCount: 30 }), { input: 800, cached: 200, output: 80 });
  assert.deepEqual(tokensOf('custom', {}), { input: 0, cached: 0, output: 0 });
  assert.deepEqual(tokensOf('claude', { input_tokens: 'x', output_tokens: -5 }), { input: 0, cached: 0, output: 0 });
});

test('a reply costs its tokens at the model price; an unknown model has no price', () => {
  const c = costOf('claude', 'claude-opus-5-5', { input_tokens: 1_000_000, cache_read_input_tokens: 1_000_000, output_tokens: 1_000_000 });
  assert.equal(c.usd.toFixed(2), '24.20');
  assert.equal(costOf('google', '', { characters: 1_000_000 }).usd, 20);
  assert.equal(costOf('openai', 'not-listed', { input_tokens: 10 }).usd, null);
  assert.equal(costOf('deepseek', 'deepseek-flash', null).usd, 0);
  assert.equal(costOf('openrouter', 'some/model', { prompt_tokens: 10, cost: 0.0123 }).usd, 0.0123, 'OpenRouter says what it charged');
  assert.equal(costOf('openrouter', 'some/model', { prompt_tokens: 10 }).usd, null);
});

test('the model list says about what an episode costs', () => {
  assert.equal(money(episodeCost('claude', 'claude-haiku-5-5')), '$0.02'); assert.equal(money(episodeCost('claude', 'claude-opus-5-6')), '$0.72');
  assert.equal(episodeCost('claude', 'some-other-model'), null); assert.equal(money(episodeCost('google', '')), '$0.42', 'Google Cloud is charged by the character');
  assert.equal(money(1284.5), '$1,284.50');
});

test('dollars read plainly', () => {
  assert.equal(money(0), '$0.00'); assert.equal(money(0.001), '<$0.01'); assert.equal(money(0.034), '$0.03'); assert.equal(money(12.3), '$12.30');
});

test('a billed reply whose lines are refused still carries its usage', async () => {
  const { translateRemote } = await import('../extension/translation.js');
  const request = { title: '', session: 's', epoch: 'e', context: [], cues: [{ id: 'a', start: 0, end: 1, text: 'Hello there.' }, { id: 'b', start: 1, end: 2, text: 'Fine.' }] };
  const usage = { input_tokens: 120, output_tokens: 40 };
  const body = { content: [{ type: 'text', text: '{"segments":[{"id":"a","text":"Hola."}]}' }], stop_reason: 'end_turn', usage };
  await assert.rejects(translateRemote({ provider: 'claude', target: 'es' }, { key: 'k', model: 'claude-haiku-5-5' }, request, undefined, async () => Response.json(body)),
    error => JSON.stringify(error.usage) === JSON.stringify(usage));
});

test('an empty credit balance (a plain 400 from Anthropic) says so instead of blaming the model', async () => {
  const { translateRemote } = await import('../extension/translation.js');
  const request = { title: '', session: 's', epoch: 'e', context: [], cues: [{ id: 'a', start: 0, end: 1, text: 'Hello there.' }] };
  const reply = message => async () => Response.json({ type: 'error', error: { type: 'invalid_request_error', message } }, { status: 400 });
  await assert.rejects(translateRemote({ provider: 'claude', target: 'es' }, { key: 'k', model: 'claude-haiku-5-5' }, request, undefined, reply('Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.')),
    e => /credit balance is too low/.test(e.message) && e.needsUser && e.diagnostic.hint === 'credit' && !/Plans & Billing/.test(JSON.stringify(e.diagnostic)));
  await assert.rejects(translateRemote({ provider: 'claude', target: 'es' }, { key: 'k', model: 'claude-x' }, request, undefined, reply('model: claude-x')),
    e => /model was refused/.test(e.message) && e.diagnostic.hint === 'model');
});
