import assert from 'node:assert/strict';

const round = (n) => Math.round(n * 100) / 100;
export function percentile(values, fraction) {
  assert.ok(values.length > 0 && values.every(Number.isFinite));
  const sorted = values.slice().sort((a, b) => a - b);
  const position = (sorted.length - 1) * fraction;
  const i = Math.floor(position);
  return sorted[i] + (position - i) * (sorted[Math.ceil(position)] - sorted[i]);
}
const median = (values) => percentile(values, 0.5);
function summary(values) {
  const mid = median(values);
  return {
    p50: round(mid),
    p95: round(percentile(values, 0.95)),
    min: round(Math.min(...values)),
    max: round(Math.max(...values)),
    mad: round(median(values.map((x) => Math.abs(x - mid)))),
  };
}
// Draw whole pairs so that slow machine windows occur on both sides of a comparison.
export function effect(a, b, iterations = 10000) {
  assert.equal(a.length, b.length);
  const delta = a.map((v, i) => v - b[i]);
  let state = 20261220;
  const draw = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return Math.floor((state / 4294967296) * a.length);
  };
  const samples = Array.from({ length: iterations }, () => median(delta.map(() => delta[draw()])));
  return {
    n: a.length,
    control: summary(a),
    candidate: summary(b),
    gain: round(median(delta)),
    gainPct: a.some((v) => v === 0) ? null : round(median(delta.map((v, i) => (100 * v) / a[i]))),
    interval: [round(percentile(samples, 0.025)), round(percentile(samples, 0.975))],
  };
}
export function pairs(rows, control, candidate) {
  const indexed = new Map();
  for (const row of rows.filter((r) => r.mode === 'sample')) {
    assert.ok(!row.error, 'Failed run ' + row.key + ' ' + row.id);
    const pair = indexed.get(row.id) ?? new Map();
    assert.ok(!pair.has(row.arm), 'Duplicate arm in round ' + row.id);
    pair.set(row.arm, row);
    indexed.set(row.id, pair);
  }
  return Array.from(indexed.values(), (pair) => {
    assert.ok(pair.has(control) && pair.has(candidate), 'Incomplete comparison');
    return [pair.get(control), pair.get(candidate)];
  });
}
