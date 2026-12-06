import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toCents, formatCents, sum } from '../src/money.js';
import { loadConfig, parsePort } from '../src/config.js';

test('reads amounts the way statements print them', () => {
  assert.equal(toCents('$1,234.50'), 123450);
  assert.equal(toCents('(12.00)'), -1200);
  assert.equal(toCents(0.1), 10);
});

test('formats cents', () => {
  assert.equal(formatCents(123450), '$1,234.50');
  assert.equal(formatCents(-5), '-$0.05');
});

test('sums without drift', () => {
  assert.equal(sum([0.1, 0.2, '0.30']), 60);
});

test('a missing config file gives the defaults', () => {
  assert.deepEqual(loadConfig('/no/such/file.json', { port: 1 }), { port: 1 });
});

test('ports', () => {
  assert.equal(parsePort('8080'), 8080);
  assert.equal(parsePort('x', 3000), 3000);
});
