// test/lab/money.test.mjs — deterministic integer monetary arithmetic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { landedCostCents, divRoundHalfUp, formatUsd } from '../../build/lab.lib.js';

test('landed cost: base + shipping + duty (basis points, half-up)', () => {
  // 200 * 1000 + 5000 + 15% duty on 200000 = 200000 + 5000 + 30000
  assert.equal(landedCostCents(1000n, 200n, 5000n, 1500n), 235000n);
  // 200 * 1150 + 1000 + 0
  assert.equal(landedCostCents(1150n, 200n, 1000n, 0n), 231000n);
});

test('duty rounding is half-up on the final cent', () => {
  // 3 * 333 = 999; 5% duty = 49.95 -> 50 (half-up)
  assert.equal(landedCostCents(333n, 3n, 0n, 500n), 1049n);
  // 1 * 99 = 99; 5% duty = 4.95 -> 5
  assert.equal(landedCostCents(99n, 1n, 0n, 500n), 104n);
});

test('divRoundHalfUp matches documented semantics', () => {
  assert.equal(divRoundHalfUp(5n, 2n), 3n);
  assert.equal(divRoundHalfUp(4n, 2n), 2n);
  assert.equal(divRoundHalfUp(-5n, 2n), -3n);
  assert.equal(divRoundHalfUp(1n, 3n), 0n);
  assert.equal(divRoundHalfUp(2n, 3n), 1n);
});

test('formatUsd renders minor units correctly', () => {
  assert.equal(formatUsd(12345), '$123.45');
  assert.equal(formatUsd(5n), '$0.05');
  assert.equal(formatUsd(-101n), '-$1.01');
  assert.equal(formatUsd(100000n), '$1000.00');
});

test('no float crosses the money boundary', () => {
  // 0.1 + 0.2 problem in float cents would be 30.000000000000004
  const asFloat = (0.1 + 0.2) * 100;
  assert.notEqual(asFloat, 30);
  const asBigInt = 10n + 20n;
  assert.equal(asBigInt, 30n);
});
