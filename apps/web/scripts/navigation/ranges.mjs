import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import { setTimeout as pause } from 'node:timers/promises';
import { callOperation, operationById } from '@nix/api-client';
import { cliSession } from './pressure.mjs';
import { counters } from './journey.mjs';

// The grid window depends on the local day. Exercise the full range matrix
// through authenticated nixctl reads separately from browser paint timings.
export function ranges() {
  const digests = new Map();
  return async (_browser, target, fixture, mode, id, tail) => {
    const before = counters();
    const { client } = await cliSession(target);
    const { workspaceId, habits } = fixture;
    const batched = !target.baseline;
    const results = [];
    for (const count of [1, 10, 50, 100])
      for (const days of [7, 30, 366]) {
        const action = 'trackers-' + count + '-' + days;
        const ids = habits.slice(0, count);
        const to = '2026-12-14',
          from = new Date(Date.parse(to) - (days - 1) * 86400000).toISOString().slice(0, 10);
        const calls = [];
        const requests = channel('undici:request:create');
        const record = ({ request }) => {
          if (request.origin === target.origin) calls.push(performance.now());
        };
        const read = async (name, path, query) => {
          const meta = operationById(name);
          assert.equal(meta.method, 'GET');
          const data = await callOperation(
            client,
            name,
            { path, query },
            AbortSignal.timeout(30000),
          );
          responses.push(data);
          first ??= performance.now();
          return data;
        };
        const responses = [],
          values = [];
        let first;
        requests.subscribe(record);
        const started = performance.now();
        const size = Math.min(50, Math.floor(3660 / days));
        try {
          if (batched) {
            for (let offset = 0; offset < count; offset += size) {
              const batch = await read(
                'GetHabitTrackers',
                { workspaceId },
                { ids: ids.slice(offset, offset + size).join(','), from, to },
              );
              for (const row of batch.entries) values.push(row.tracker);
            }
          } else {
            let next = 0;
            async function worker() {
              while (next < count) {
                const i = next++;
                values[i] = await read('GetHabitTracker', { itemId: ids[i] }, { from, to });
              }
            }
            await Promise.all(Array.from({ length: Math.min(count, 6) }, worker));
          }
        } finally {
          requests.unsubscribe(record);
        }
        const ms = performance.now() - started;
        assert.equal(calls.length, batched ? Math.ceil(count / size) : count);
        assert.deepEqual(
          values.map((row) => row.habitId),
          ids,
        );
        assert.ok(values.every((row) => row.occurrences.length === days));
        const digest = createHash('sha256').update(JSON.stringify(values)).digest('hex');
        if (!digests.has(action)) digests.set(action, digest);
        assert.equal(digest, digests.get(action), action + ' changed tracker data');
        results.push({
          action,
          ms,
          first: first - started,
          complete: ms,
          starts: calls.map((at) => ({
            method: 'GET',
            path: batched ? '/api/v1/workspaces/{id}/habits' : '/api/v1/items/{id}/habit',
            offset: at - started,
          })),
          combined: batched ? calls.length : 0,
          bytes: responses.reduce((n, row) => n + Buffer.byteLength(JSON.stringify(row)), 0),
          digest,
        });
      }
    await pause(tail);
    const after = counters();
    return {
      mode,
      id,
      key: target.key,
      scenario: 'ranges',
      results,
      host: { cpu: 100 * (1 - (after.idle - before.idle) / (after.ticks - before.ticks)) },
    };
  };
}
