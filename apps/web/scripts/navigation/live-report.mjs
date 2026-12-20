// Summarize each tab count independently. The unit of resampling is a complete window.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { effect, percentile } from './statistics.mjs';

const [mode, file, previous, candidate] = process.argv.slice(2);
assert.ok(mode === 'idle' || mode === 'delivery');
assert.ok(previous && candidate && previous !== candidate);
const all = fs
  .readFileSync(file, 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line));
assert.ok(!all.some((sample) => sample.error), 'Investigate the failed window before reporting.');
const windows = {};
const med = (values) => percentile(values, 0.5);
for (const count of [1, 5, 20]) {
  const subset = all.filter((sample) => sample.count === count);
  const select = (key) => {
    const group = subset.filter((sample) => sample.key === key).sort((a, b) => a.id - b.id);
    assert.deepEqual(
      group.map((row) => row.id),
      [0, 1, 2, 3, 4],
    );
    for (const row of group) {
      assert.ok(row.poolProbe.samples > 0 && row.poolProbe.pendingAvailable);
      if (mode === 'idle') {
        assert.equal(row.seconds, 300);
        assert.equal(row.samples.length, 300);
        assert.equal(row.errors + row.httpErrors.length + row.closed, 0);
        if (row.shared) {
          assert.equal(row.feeds[1], count);
          assert.equal(row.waiting[1], 0);
        }
      } else {
        assert.equal(row.comments.length, count);
        assert.equal(row.inbox.length, Math.min(count, 19));
        assert.equal(row.burst.length, count);
        assert.ok(row.reconnect >= 0);
        assert.equal(row.pageErrors, 0);
      }
    }
    return group;
  };
  const a = select(previous);
  const b = select(candidate);
  const score = (pick) => effect(a.map(pick), b.map(pick));
  const worst = (read) => ({
    control: Math.max(...a.map(read)),
    candidate: Math.max(...b.map(read)),
  });
  const summary = {
    sql: score((r) => r.change.calls),
    sqlMs: score((r) => r.change.sql),
    apiCpuMs: score((r) => r.change.apiCpuMs),
    apiRssMiB: score((r) => r.change.apiRssMiB),
    collabRssMiB: score((r) => r.change.collabRssMiB),
    peakUsed: worst((r) => r.poolProbe.usedPeak),
    pendingPeak: worst((r) => r.poolProbe.pendingPeak),
    waits: score((r) => r.poolProbe.waits),
    timeouts: score((r) => r.poolProbe.timeouts),
    aborted: score((r) => r.aborted),
  };
  if (mode === 'idle') {
    Object.assign(summary, {
      perTabPerMinute: {
        starts: score((r) => r.perTabPerMinute.starts),
        sql: score((r) => r.perTabPerMinute.sql),
      },
      feeds: score((r) => r.feeds[1]),
      maxFeeds: worst((r) => r.feeds[3]),
      idleTransactions: score((r) => r.waiting[1]),
      maxIdleTransactions: worst((r) => r.waiting[3]),
      fractionWithIdleTransaction: score(
        (r) => r.samples.filter((s) => s.waiting > 0).length / r.samples.length,
      ),
      occupiedConnections: score((r) => r.occupied[1]),
      feedRestarts: score((r) =>
        Object.entries(r.counts)
          .filter(([path]) => /\/(watch|changes\/stream)$/.test(path))
          .reduce((total, [, n]) => total + n, 0),
      ),
    });
  } else {
    const limits = (field) => {
      const interval = (end) => {
        const events = (r) => r[field].map((e) => e[end]);
        return {
          median: score((r) => med(events(r))),
          p95: score((r) => percentile(events(r), 0.95)),
          allEventsP95: {
            control: percentile(a.flatMap(events), 0.95),
            candidate: percentile(b.flatMap(events), 0.95),
          },
        };
      };
      return { lower: interval('lower'), upper: interval('upper') };
    };
    Object.assign(summary, {
      comments: limits('comments'),
      inbox: limits('inbox'),
      burstComplete: score((r) => Math.max(...r.burst)),
      mentionIncludesScheduler: score((r) => Math.max(...r.mentionDelay)),
      reconnect: score((r) => r.reconnect),
      starts: score((r) => r.starts),
      connections: score((r) => r.connections),
      finalFeeds: score((r) => r.finalFeeds.reduce((sum, n) => sum + n, 0)),
      maxFeedsPerTabAtEnd: worst((r) => Math.max(...r.finalFeeds)),
      httpErrors: worst((r) => r.errors.length),
    });
  }
  windows[count] = summary;
}
console.log(JSON.stringify({ mode, previous, candidate, windows }, null, 2));
