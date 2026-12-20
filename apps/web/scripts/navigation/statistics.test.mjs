import { test } from 'node:test';
import assert from 'node:assert/strict';
import { effect, pairs, percentile } from './statistics.mjs';

test('records paired gains and uses inclusive interpolation for noisy tails', () => {
  assert.equal(percentile([30, 10, 20], 0.95), 29);
  const result = effect([100, 200, 300], [90, 100, 290], 1000);
  assert.equal(result.gain, 10);
  assert.equal(result.control.p50, 200);
  assert.equal(result.candidate.p50, 100);
  assert.equal(result.gainPct, 10);
  assert.deepEqual(result.interval, [10, 100]);
  assert.equal(effect([0, 1], [0, 0], 5).gainPct, null);
});

test('joins by block independent of execution order, rejects failed or partial pairs', () => {
  const a = { arm: 0, mode: 'sample', id: 1 };
  const b = { arm: 1, mode: 'sample', id: 1 };
  assert.deepEqual(pairs([b, { ...b, mode: 'warm' }, a], 0, 1), [[a, b]]);
  assert.throws(() => pairs([a], 0, 1), /Incomplete/);
  assert.throws(() => pairs([a, b, b], 0, 1), /Duplicate/);
  assert.throws(() => pairs([a, { ...b, error: 'timeout' }], 0, 1), /Failed/);
});
