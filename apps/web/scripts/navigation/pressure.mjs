import assert from 'node:assert/strict';
import fs from 'node:fs';
import { channel } from 'node:diagnostics_channel';
import { setTimeout as pause } from 'node:timers/promises';
import { resolveSession } from '../../../cli/src/commands/shared.ts';
import { diagnostics, difference, poolSamples } from './telemetry.mjs';
import { capacity, orders } from './compare.mjs';
import { workload } from './workloads.mjs';
import { percentile } from './statistics.mjs';

export const cliSession = (target) =>
  resolveSession(undefined, {
    env: {
      NIX_API_URL: target.origin,
      NIX_SESSION_TOKEN: target.token,
    },
  });

const rounded = (n) => Math.round(100 * n) / 100;

function traffic(origin) {
  const calls = new Map();
  const subscribe = (name, fn) => {
    const event = channel('undici:request:' + name);
    event.subscribe(fn);
    return () => event.unsubscribe(fn);
  };
  const close = [
    subscribe('create', ({ request }) => {
      if (request.origin === origin) calls.set(request, { at: performance.now() });
    }),
    subscribe('headers', ({ request, response }) => {
      const row = calls.get(request);
      if (row) row.status = response.statusCode;
    }),
    subscribe('trailers', ({ request }) => {
      const row = calls.get(request);
      if (row) row.ms = rounded(performance.now() - row.at);
    }),
  ];
  return () => {
    for (const stop of close) stop();
    const data = [...calls.values()];
    assert.ok(
      data.length > 0 && data.every((x) => x.status === 200 && Number.isFinite(x.ms)),
      'Failed or missing HTTP measurement. Statuses: ' +
        JSON.stringify([...new Set(data.map((x) => x.status ?? 'pending'))]),
    );
    return data.map((x) => x.ms);
  };
}

// Each virtual user has its own authenticated Core session, client and in-memory
// cache. Recreate the clients between windows so the first iteration stays cold.
async function windowLoad(db, targets, fixture, scenario, count, iterations) {
  const target = targets[0];
  const tasks = await Promise.all(
    targets
      .slice(0, count)
      .map(async (actor) => workload(scenario, (await cliSession(actor)).client, fixture, actor)),
  );
  const from = Date.now();
  const sample = await db.sample(target);
  const pool = [];
  const samples = [];
  const timer = setInterval(() => {
    samples.push(
      db.pool(target).then((p) => {
        pool.push(p);
      }),
    );
  }, 35);
  const finish = traffic(target.origin);
  const actions = [];
  let expected,
    peak = 0,
    active = 0;
  const started = performance.now();
  let http;
  try {
    const results = await Promise.allSettled(
      tasks.map(async (run) => {
        for (let i = 0; i < iterations; i++) {
          if (i) await pause(100);
          const before = performance.now();
          peak = Math.max(peak, ++active);
          const answer = await run();
          active--;
          actions.push(rounded(performance.now() - before));
          expected ??= answer;
          assert.deepEqual(answer, expected);
        }
      }),
    );
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  } finally {
    clearInterval(timer);
    await Promise.all(samples);
    http = finish();
  }
  const elapsed = performance.now() - started;
  const max = (k) => Math.max(0, ...pool.map((p) => p[k]));
  return {
    key: target.key,
    count,
    iterations,
    peak,
    ms: rounded(elapsed),
    actions,
    http,
    errors: 0,
    perSecond: rounded((1000 * actions.length) / elapsed),
    p50: rounded(percentile(http, 0.5)),
    p95: rounded(percentile(http, 0.95)),
    connected: max('connected'),
    occupied: max('occupied'),
    idleTransactions: max('waiting'),
    ...difference(sample, await db.sample(target)),
    poolProbe: poolSamples(target, from, Date.now()),
  };
}

export async function pressure(browser, keys, login, label, fixture, scenario, smoke = false) {
  assert.match(label, /^[a-z0-9-]{1,60}$/);
  const output = label + '.jsonl';
  assert.ok(!fs.existsSync(output), 'Choose a new run label');
  const clients = keys.map(() => []);
  for (let i = 0; i < (smoke ? 1 : 20); i++) {
    const pair = await Promise.all(
      keys.map((key) => login(browser, key, scenario === 'day' ? i : 0)),
    );
    pair.forEach((actor, k) => clients[k].push(actor));
  }
  if (scenario === 'day') {
    for (const actors of clients) {
      assert.equal(new Set(actors.map((actor) => actor.subject)).size, actors.length);
      assert.equal(actors[0].fixture, 'dayseed');
    }
  }
  const db = await diagnostics(clients[0][0].db);
  assert.equal(new Set(clients.map((actors) => actors[0].db)).size, keys.length);
  try {
    let queries = 0;
    for (const count of smoke ? [1] : [1, 5, 20]) {
      for (let id = -1; id < (smoke ? 1 : 6); id++) {
        if (scenario === 'day') {
          // Every reader uses a distinct principal but shares the 120 queries/min loopback IP.
          if (queries + count * 2 > 110) {
            await pause(62000);
            queries = 0;
          }
          queries += count * 2;
        }
        await capacity();
        const order = keys.length === 2 ? (id % 2 ? [1, 0] : [0, 1]) : orders[Math.abs(id) % 6];
        for (const arm of order) {
          const entry = { scenario, count, arm, id, order, mode: id < 0 ? 'warm' : 'sample' };
          try {
            const row = await windowLoad(
              db,
              clients[arm],
              fixture,
              scenario,
              count,
              scenario === 'day' ? 1 : 3,
            );
            fs.appendFileSync(output, JSON.stringify({ ...entry, ...row }) + '\n');
            console.log(
              scenario,
              id,
              row.key,
              count,
              'clients',
              row.http.length,
              'requests',
              row.p50,
              row.p95,
              'ms',
            );
          } catch (cause) {
            fs.appendFileSync(
              output,
              JSON.stringify({ ...entry, error: cause.name, status: cause.status }) + '\n',
            );
            throw cause;
          }
          await pause(350);
        }
      }
    }
  } finally {
    await db.close();
  }
}
