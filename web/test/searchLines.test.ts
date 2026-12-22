import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { LogLine } from '../src/api.ts';
import { searchLines } from '../src/searchLines.ts';

const lines = ['npm install', 'Error: cannot find module (x)', 'an error, then another ERROR'].map((line, i) => ({ id: i + 1, stream: 'build', line })) as LogLine[];

it('keeps every line when nothing is typed', () => {
  assert.equal(searchLines(lines, '  ').length, 3);
});

it('ignores case and marks each match', () => {
  const found = searchLines(lines, 'error');
  assert.deepEqual(found.map((m) => m.line.id), [2, 3]);
  assert.deepEqual(found[1]!.parts, ['an ', 'error', ', then another ', 'ERROR', '']);
});

it('treats symbols as plain text', () => {
  assert.deepEqual(searchLines(lines, '(x)').map((m) => m.line.id), [2]);
  assert.equal(searchLines(lines, '.*').length, 0);
});
