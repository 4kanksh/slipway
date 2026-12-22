import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { it } from 'node:test';

// health.ts reads the configuration when it loads, so test values are set first.
Object.assign(process.env, { DATABASE_URL: 'x', REDIS_URL: 'x', ENCRYPTION_KEY: 'x' });
const { request, waitUntilHealthy } = await import('../src/health.js');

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

it('introduces itself as localhost, and reports errors and timeouts', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/slow') return;
    res.statusCode = req.headers.host?.startsWith('localhost:') ? 200 : 400;
    if (req.url === '/broken') res.statusCode = 500;
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    assert.deepEqual(await request('127.0.0.1', port, '/', 1000), { ok: true, detail: 'HTTP 200' });
    assert.deepEqual(await request('127.0.0.1', port, '/broken', 1000), { ok: false, detail: 'HTTP 500' });
    assert.deepEqual(await request('127.0.0.1', port, '/slow', 100), { ok: false, detail: 'timed out' });
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
