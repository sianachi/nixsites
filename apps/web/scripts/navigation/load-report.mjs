// Summarize fixed-work load windows separately from browser interaction latencies.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { effect, pairs, percentile } from './statistics.mjs';

const [file, a = '0', b = '1'] = process.argv.slice(2);
const samples = fs
  .readFileSync(file, 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line));
assert.ok(!samples.some((row) => row.error));
const output = { scenario: samples[0].scenario, windows: {} };
for (const count of [...new Set(samples.map((row) => row.count))]) {
  const windows = pairs(
    samples.filter((row) => row.count === count),
    Number(a),
    Number(b),
  );
  assert.ok(windows.length > 0);
  const summary = (index) => {
    const rows = windows.map((pair) => pair[index]);
    const http = rows.flatMap((row) => row.http);
    const actions = rows.flatMap((row) => row.actions);
    const probes = rows.map((row) => row.poolProbe).filter((value) => value?.pendingAvailable);
    assert.equal(actions.length, rows.length * count * rows[0].iterations);
    const dist = (values) => ({
      p50: percentile(values, 0.5),
      p95: percentile(values, 0.95),
      min: Math.min(...values),
      max: Math.max(...values),
    });
    return {
      build: rows[0].key,
      errors: rows.reduce((sum, row) => sum + row.errors, 0),
      operations: actions.length,
      requests: http.length,
      perOperation: http.length / actions.length,
      apiMs: dist(http),
      actionMs: dist(actions),
      poolProbe: probes.length
        ? {
            windows: probes.length,
            pendingPeak: Math.max(...probes.map((probe) => probe.pendingPeak)),
            usedPeak: Math.max(...probes.map((probe) => probe.usedPeak)),
            timeouts: probes.reduce((total, probe) => total + probe.timeouts, 0),
            waits: probes.some((probe) => probe.waits === null)
              ? null
              : probes.reduce((total, probe) => total + probe.waits, 0),
          }
        : null,
      peakClients: Math.max(...rows.map((r) => r.peak)),
      peakOccupied: Math.max(...rows.map((r) => r.occupied)),
      peakIdleTransactions: Math.max(...rows.map((r) => r.idleTransactions)),
    };
  };
  const measured = {};
  for (const field of [
    'perSecond',
    'p50',
    'p95',
    'connected',
    'occupied',
    'calls',
    'rows',
    'sql',
    'apiCpuMs',
    'apiRssMiB',
    'collabCpuMs',
    'collabRssMiB',
  ]) {
    measured[field] = effect(
      windows.map((pair) => pair[0][field]),
      windows.map((pair) => pair[1][field]),
    );
  }
  output.windows[count] = { control: summary(0), candidate: summary(1), measured };
}
console.log(JSON.stringify(output, null, 2));
