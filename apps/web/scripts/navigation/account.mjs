import assert from 'node:assert/strict';
import fs from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { getContext } from './journey.mjs';
import { instrumentation } from './probe.mjs';
import { diagnostics, difference } from './telemetry.mjs';

function tally(network) {
  const counts = {};
  for (const entry of network) {
    const method = entry.method + ' ' + entry.path;
    counts[method] = (counts[method] ?? 0) + 1;
  }
  return counts;
}

// This supplementary ownership check also isolates watch cost over 60 seconds
// without including that interval in any reported click-to-ready latency.
export async function account(browser, target, fixture, extended) {
  const { Atlas: A, Orion: B } = fixture;
  const { ctx, page, network, trouble } = await getContext(browser, target);
  const db = await diagnostics(target.db);
  const report = { key: target.key };
  const pet = 'GET /api/v1/me/pets/settings';
  const inbox = 'GET /api/v1/me/notifications';
  const prefix = target.origin + '/w/' + A.ws + '?item=' + A.Landing;
  const read = () => Array.from(network.values());
  const button = (scope, name) => scope.getByRole('button', { name, exact: true }).first();
  const change = async (index) => {
    const direction = index % 2 === 0;
    const to = direction ? 'Acme Operations' : 'Acme Engineering';
    const from = direction ? 'Acme Engineering' : 'Acme Operations';
    const pref = direction ? 'Orion' : 'Atlas';
    const ws = direction ? B.ws : A.ws;
    const first = index === 0;
    // A clean browser has no recent destinations for the quick switcher yet.
    if (first)
      await page.getByRole('link', { name: 'Workspaces', exact: true }).click({ timeout: 5000 });
    else await button(page.getByRole('banner'), from).click({ timeout: 5000 });
    const choice = first
      ? page.getByRole('link', { name: to, exact: true })
      : button(page.getByRole('dialog', { name: 'Switch workspace' }), to);
    await choice.waitFor({ timeout: 5000 });
    await pause(170);
    await page.evaluate((spec) => window.navigationLab.arm(spec), {
      action: 'switch' + index,
      kind: 'workspace',
      name: to,
      value: pref,
      ws,
    });
    await choice.click({ timeout: 5000 });
    const ms = await page.evaluate(() => window.navigationLab.result(6000));
    await pause(310);
    return ms;
  };
  try {
    await page.addInitScript(instrumentation, 'Atlas overview');
    await page.goto(prefix);
    await page.evaluate(() => window.navigationLab.result(12000));
    await pause(550);
    report.initial = tally(read());
    const start = network.size;
    const began = performance.now();
    report.switches = [];
    for (let i = 0; i < 10; i++) report.switches.push(await change(i));
    report.elapsed = performance.now() - began;
    assert.ok(report.elapsed < 30000);
    report.traffic = tally(read().slice(start));
    report.open = read()
      .filter((r) => !r.finished && !r.aborted)
      .map((r) => r.path);
    if (!target.baseline) {
      assert.equal(report.initial[pet] ?? 0, 0);
      assert.equal(report.initial[inbox] ?? 0, 0);
      assert.equal(report.traffic[pet] ?? 0, 0);
      assert.equal(report.traffic[inbox] ?? 0, 0);
      assert.equal(report.traffic[inbox + '/watch'] ?? 0, 0);
      assert.equal(report.open.length, 1);
    }
    if (extended) {
      const note = page
        .locator('ul[aria-label="Items"]')
        .getByText('Atlas Brief', { exact: true })
        .first();
      await note.click();
      await page
        .locator('main [aria-label="Note body"]')
        .getByText('Atlas planning begins here.')
        .first()
        .waitFor({ timeout: 6000 });
      await pause(900);
      const from = network.size;
      const before = await db.sample(target);
      const samples = [];
      for (let second = 0; second < 60; second++) {
        await pause(1000);
        samples.push(await db.pool(target));
      }
      report.idle = {
        samples,
        starts: tally(read().slice(from)),
        metrics: difference(before, await db.sample(target)),
      };
      const resume = network.size;
      await change(10);
      report.afterExpiry = tally(read().slice(resume));
      if (!target.baseline) assert.equal(report.afterExpiry[pet], 1);
    }
    assert.deepEqual(trouble.http, []);
    assert.deepEqual(trouble.errors, []);
  } finally {
    await ctx.close();
    await db.close();
  }
  const split = await getContext(browser, target);
  try {
    await split.page.goto(prefix + '&item2=' + A.Brief + '&split=h');
    for (const marker of ['Atlas overview', 'Atlas planning']) {
      await split.page
        .locator('main [aria-label="Note body"]')
        .getByText(marker + ' begins here.')
        .first()
        .waitFor({ timeout: 9000 });
    }
    await pause(700);
    report.panes = tally(split.network.values());
    const docs = split.trouble.sockets.filter((s) => s.path.includes('/documents/'));
    assert.equal(docs.length, 2);
    assert.ok(docs.every((s) => s.sent && s.received && !s.errors));
    assert.deepEqual(split.trouble.errors, []);
    assert.deepEqual(split.trouble.http, []);
    if (!target.baseline) assert.equal(report.panes[pet] ?? 0, 0);
  } finally {
    await split.ctx.close();
  }
  const path = target.key + (extended ? '-account-extended' : '-account') + '.json';
  fs.writeFileSync(path, JSON.stringify(report, null, 2));
  console.log(
    target.key,
    'settings reads',
    report.initial[pet] ?? 0,
    'across ten switches',
    report.traffic[pet] ?? 0,
    'two panes',
    report.panes[pet] ?? 0,
    'outstanding',
    report.open.length,
  );
}
