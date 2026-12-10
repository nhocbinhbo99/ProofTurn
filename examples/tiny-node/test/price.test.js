import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyDiscount } from '../src/price.js';

test('no discount keeps the price', () => {
  assert.equal(applyDiscount(1000, 0), 1000);
});

test('10% off', () => {
  assert.equal(applyDiscount(1999, 10), 1799);
});

test('rejects invalid percent', () => {
  assert.throws(() => applyDiscount(100, 101), RangeError);
});
