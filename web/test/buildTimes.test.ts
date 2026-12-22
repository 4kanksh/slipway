import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { Deployment } from '../src/api.ts';
import { buildTimes } from '../src/buildTimes.ts';

const deployment = (id: string, build: number | null, total: number | null, status = 'retired') =>
  ({ id, status, commit_sha: `${id}-commit-sha`, build_ms: build, total_ms: total }) as Deployment;

it('orders from oldest to newest and splits the total', () => {
  // The API sends the newest deployment first.
  const result = buildTimes([deployment('new', 400, 3500, 'live'), deployment('old', 9000, 12000)]);
  assert.deepEqual(result.map((r) => [r.id, r.buildMs, r.otherMs]), [['old', 9000, 3000], ['new', 400, 3100]]);
});

it('leaves out failed and unfinished deployments', () => {
  const result = buildTimes([deployment('a', null, null, 'building'), deployment('b', 500, 900, 'failed'), deployment('c', 1, 2)]);
  assert.deepEqual(result.map((r) => r.id), ['c']);
});

it('keeps only the most recent ones', () => {
  const many = Array.from({ length: 20 }, (_, i) => deployment(`d${i}`, 1, 2));
  const result = buildTimes(many, 15);
  assert.equal(result.length, 15);
  assert.equal(result.at(-1)!.id, 'd0');
});
