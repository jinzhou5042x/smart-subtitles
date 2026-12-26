import test from 'node:test';
import assert from 'node:assert/strict';
import { pick, verdict } from '../extension/benchmark.js';
import results from '../extension/benchmark-results.js';
import { PROVIDERS } from '../extension/translators.js';

const m = (provider, model, score, usd) => ({ provider, model, score, usd });
test('the pick is the cheapest model within 3 points of the best', () => {
  const opus = m('claude', 'claude-opus-5-6', 92, 0.8), haiku = m('claude', 'claude-haiku-5-5', 89.5, 0.02), flash = m('deepseek', 'deepseek-flash', 88, 0.01);
  assert.equal(pick([opus, haiku, flash]), haiku);
  assert.deepEqual(verdict([opus, haiku, flash]), ['Claude Haiku 5.5', 'Within 3 points of Claude Opus 5.6, at 1/40 of the cost.']);
  assert.deepEqual(verdict([opus, flash])[0], 'Claude Opus 5.6');
});
test('published results name real models with real numbers', () => {
  for (const r of results?.models || []) { assert.ok(PROVIDERS[r.provider]); assert.ok(r.score >= 0 && r.score <= 100 && r.usd > 0, `${r.provider} ${r.model}`); }
});
