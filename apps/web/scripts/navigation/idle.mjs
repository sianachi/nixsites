import fs from 'node:fs';
import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { capacity, orders } from './compare.mjs';
import { diagnostics, difference, poolSamples } from './telemetry.mjs';
import { getContext } from './journey.mjs';
import { percentile } from './statistics.mjs';

const feeds = (tab) =>
  [...tab.network.values()].filter(
    (row) =>
      !row.finished &&
      !row.aborted &&
      (row.path.endsWith('/watch') || row.path.endsWith('/changes/stream')),
  );
async function sample(browser, login, key, count, fixture, seconds) {
  const tabs = [];
  let db;
  try {
    const sessions = [];
    for (let i = 0; i < count; i++) {
      const target = await login(browser, key, i);
      sessions.push(target);
      const tab = await getContext(browser, target);
      tabs.push(tab);
      const { page } = tab;
      await page.goto(target.origin + '/w/' + fixture.Atlas.ws + '?item=' + fixture.Atlas.Brief, {
        waitUntil: 'domcontentloaded',
      });
      await page
        .locator('main [aria-label="Note body"]')
        .getByText('Atlas planning begins here.')
        .first()
        .waitFor();
      await page.getByText('Synced', { exact: true }).first().waitFor();
    }
    assert.equal(new Set(sessions.map((row) => row.token)).size, count);
    if (count > 1) assert.equal(new Set(sessions.map((row) => row.subject)).size, count);
    const target = sessions[0];
    db = await diagnostics(target.db);
    await pause(2000);
    const start = tabs.map((tab) => tab.network.size);
    const countersFrom = Date.now();
    const initial = await db.sample(target);
    const begin = performance.now();
    const samples = [];
    for (let i = 1; i <= seconds; i++) {
      await pause(Math.max(0, begin + 1000 * i - performance.now()));
      const snapshot = await db.pool(target);
      const active = tabs.map((tab) => feeds(tab).length);
      samples.push({
        ...snapshot,
        minFeeds: Math.min(...active),
        maxFeeds: Math.max(...active),
        feeds: active.reduce((a, b) => a + b, 0),
      });
    }
    const elapsed = performance.now() - begin;
    const change = difference(initial, await db.sample(target));
    const shared = !target.baseline;
    const requests = tabs.flatMap((tab, i) => [...tab.network.values()].slice(start[i]));
    const counts = {};
    for (const row of requests) counts[row.path] = (counts[row.path] ?? 0) + 1;
    const distribution = (key) =>
      [0, 0.5, 0.95, 1].map((p) =>
        percentile(
          samples.map((x) => x[key]),
          p,
        ),
      );
    const out = {
      key,
      shared,
      count,
      seconds,
      elapsed,
      initial,
      change,
      poolProbe: poolSamples(target, countersFrom, Date.now()),
      counts,
      samples,
      feeds: distribution('feeds'),
      occupied: distribution('occupied'),
      waiting: distribution('waiting'),
      perTabPerMinute: {
        starts: (requests.length * 60000) / (elapsed * count),
        sql: (change.calls * 60000) / (elapsed * count),
      },
      httpErrors: tabs.flatMap((tab) => tab.trouble.http.map((x) => x[0])),
      errors: tabs.reduce(
        (total, tab) =>
          total + ['external', 'errors', 'console'].reduce((n, k) => n + tab.trouble[k].length, 0),
        0,
      ),
      closed: tabs.filter((tab) => tab.page.isClosed()).length,
      aborted: requests.filter((row) => row.aborted).length,
    };
    return out;
  } finally {
    await Promise.allSettled(tabs.map((tab) => tab.ctx.close()));
    await db?.close();
  }
}

export async function idle(browser, login, keys, fixture, label, pilot = false, pilotTabs = 1) {
  assert.ok([1, 5, 20].includes(pilotTabs));
  assert.match(label, /^[a-z0-9-]{1,60}$/);
  const file = label + '.jsonl';
  assert.ok(!fs.existsSync(file));
  for (const count of pilot ? [pilotTabs] : [1, 5, 20]) {
    for (let id = 0; id < (pilot ? 1 : 5); id++) {
      const order = keys.length === 3 ? orders[id % 6] : keys.map((_, i) => i);
      if (id % 2 === 1 && keys.length === 2) order.reverse();
      for (const arm of order) {
        await capacity();
        const key = keys[arm];
        let result;
        try {
          result = await sample(browser, login, key, count, fixture, pilot ? 23 : 300);
        } catch (error) {
          fs.appendFileSync(
            file,
            JSON.stringify({ id, arm, order, key, count, error: error.name }) + '\n',
          );
          throw error;
        }
        fs.appendFileSync(file, JSON.stringify({ id, arm, order, ...result }) + '\n');
        console.log(
          id,
          key,
          count,
          'tabs',
          JSON.stringify(result.perTabPerMinute),
          'pool',
          result.occupied,
          'feeds',
          result.feeds,
        );
        assert.equal(result.errors + result.closed + result.httpErrors.length, 0);
        if (result.shared) {
          assert.equal(result.feeds[1], count);
          assert.equal(result.waiting[1], 0);
        } else {
          // Legacy long polls intermittently release their connection between renewals.
          assert.ok(result.feeds[1] > 0 && result.feeds[1] <= count * 2);
        }
        await pause(1500);
      }
    }
  }
}
