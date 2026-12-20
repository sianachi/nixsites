import fs from 'node:fs';
import assert from 'node:assert/strict';
import os from 'node:os';
import { setTimeout as pause } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { journey, counters } from './journey.mjs';
import { diagnostics, difference } from './telemetry.mjs';

export async function capacity() {
  let prev = counters();
  for (let step = 0; step < 600; step++) {
    await pause(600);
    const next = counters();
    const busy = 100 * (1 - (next.idle - prev.idle) / (next.ticks - prev.ticks));
    if (busy < 45) return;
    if (step % 30 === 0) console.log('Waiting on host load', Math.round(busy));
    prev = next;
  }
  throw Error('No quiet CPU window');
}

export const orders = [
  [0, 1, 2],
  [2, 1, 0],
  [1, 2, 0],
  [0, 2, 1],
  [2, 0, 1],
  [1, 0, 2],
];
export async function compare(browser, fixture, label, targets, rounds, opts) {
  assert.match(label, /^[a-z0-9-]{1,60}$/);
  const warm = Number(opts.smoke),
    tail = Number(opts.tail);
  assert.ok(
    Number.isInteger(rounds) &&
      rounds >= 1 &&
      Number.isInteger(warm) &&
      warm >= 0 &&
      Number.isFinite(tail) &&
      tail >= 0,
  );
  const output = label + '.jsonl';
  assert.ok(!fs.existsSync(output), 'Choose a new run label');
  const info = (key, name) =>
    fs.existsSync(key + '/' + name) ? fs.readFileSync(key + '/' + name, 'utf8').trim() : undefined;
  const metadata = {
    label,
    scenario: opts.scenario ?? 'journey',
    rounds,
    warm,
    tail,
    browser: browser.version(),
    os: os.release(),
    cpu: os.cpus()[0].model,
    cores: os.cpus().length,
    ram: os.totalmem(),
    node: process.version,
    seed: createHash('sha256').update(JSON.stringify(fixture)).digest('hex'),
    builds: targets.map(({ key, baseline }) => ({
      key,
      baseline,
      apiBuild: info(key, 'api-build'),
      webBuild: info(key, 'web-build'),
      sdk: info(key, 'sdk'),
      postgres: info(key, 'pg'),
      contract: info(key, 'contract.sha256')?.split(' ')[0],
      lockfile: info(key, 'packages.sha256')?.split(' ')[0],
      commit: fs.readFileSync(key + '/commit', 'utf8').trim(),
      diff: fs.existsSync(key + '/diff.sha256')
        ? fs.readFileSync(key + '/diff.sha256', 'utf8').trim()
        : null,
    })),
  };
  fs.writeFileSync(label + '.json', JSON.stringify(metadata, null, 2));
  assert.ok(targets.every((t) => /^nav_[a-z0-9_]+$/.test(t.db)));
  assert.equal(new Set(targets.map((t) => t.db)).size, targets.length);
  const run =
    opts.scenario === 'ranges'
      ? (await import('./ranges.mjs')).ranges()
      : opts.scenario
        ? (await import('./focus.mjs')).focused(opts.scenario)
        : journey;
  const db = await diagnostics(targets[0].db);
  try {
    for (let round = -warm; round < rounds; round++) {
      const order =
        targets.length === 2 ? (round % 2 ? [1, 0] : [0, 1]) : orders[Math.abs(round) % 6];
      const mode = opts.traceCpu ? 'profile' : round < 0 ? 'warm' : 'sample';
      while (fs.existsSync('pause-' + label)) await pause(2000);
      await capacity();
      // The CLI range test consumes the short-lived session token directly. Renew
      // every arm together between rounds. A refusal inside a sample still fails it.
      if (opts.scenario === 'ranges' && targets.some((t) => t.expiresAt < Date.now() + 120000)) {
        const fresh = await Promise.all(targets.map((t) => opts.login(browser, t.key)));
        for (const [index, next] of fresh.entries()) {
          const old = targets[index];
          assert.equal(next.subject, old.subject);
          assert.equal(next.db, old.db);
          assert.deepEqual(next.settings, old.settings);
          assert.ok(next.expiresAt > Date.now() + 120000);
          targets[index] = next;
        }
        console.log('Renewed CLI sessions before round', round);
        await capacity();
      }
      for (const i of order) {
        const target = targets[i];
        const key = target.key;
        const start = await db.sample(target);
        const pool = [];
        const interval = setInterval(
          () => void db.pool(target).then((snapshot) => pool.push(snapshot)),
          350,
        );
        try {
          const row = await run(browser, target, fixture, mode, round, tail);
          const finish = await db.sample(target);
          const max = (name) => Math.max(0, ...pool.map((p) => p[name]));
          row.metrics = {
            ...difference(start, finish),
            connected: max('connected'),
            occupied: max('occupied'),
            waiting: max('waiting'),
          };
          row.arm = i;
          row.order = order;
          fs.appendFileSync(output, JSON.stringify(row) + '\n');
          console.log(
            new Date().toISOString().slice(11, 19),
            round,
            key,
            'host',
            row.host.cpu,
            'requests',
            row.results.map((s) => s.starts?.length || 0).join(','),
            opts.scenario ? 'total ms' : 'click ms',
            Math.round(row.results.slice(opts.scenario ? 0 : 1).reduce((s, v) => s + v.ms, 0)),
            'db',
            row.metrics.calls,
          );
        } catch (e) {
          fs.appendFileSync(
            output,
            JSON.stringify({ key, arm: i, order, id: round, mode, error: e.name }) + '\n',
          );
          throw e;
        } finally {
          clearInterval(interval);
        }
        await pause(320);
      }
    }
  } finally {
    await db.close();
  }
}
