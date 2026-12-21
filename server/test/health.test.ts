import assert from 'node:assert/strict';
import { it } from 'node:test';

// health.ts reads the configuration when it loads, so test values are set first.
Object.assign(process.env, { DATABASE_URL: 'x', REDIS_URL: 'x', ENCRYPTION_KEY: 'x' });
const { waitUntilHealthy } = await import('../src/health.js');

const sequence = (...results: boolean[]) => async () => ({ ok: results.length > 1 ? results.shift()! : results[0]!, detail: 'test' });

it('needs several passes in a row', async () => {
  let calls = 0;
  const results = [true, false, true, true, true];
  const result = await waitUntilHealthy(async () => ({ ok: results[calls++]!, detail: '' }), 1000, 3, 1);
  assert.equal(result.ok, true);
  assert.equal(calls, 5);
});

it('stops at once when the app cannot recover', async () => {
  let calls = 0;
  const result = await waitUntilHealthy(async () => { calls++; return { ok: false, detail: 'crashing', fatal: true }; }, 5000, 3, 1);
  assert.deepEqual([result.ok, calls], [false, 1]);
});

it('gives up when the app never answers', async () => {
  assert.equal((await waitUntilHealthy(sequence(false), 30, 3, 5)).ok, false);
});
