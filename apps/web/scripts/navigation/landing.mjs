import assert from 'node:assert/strict';
import fs from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { callOperation } from '@nix/api-client';
import { clipPath, getContext } from './journey.mjs';
import { cliSession } from './pressure.mjs';

const testPassword = 'synthetic gate check';
const missing = '23401234-1000-4000-8000-000000000123';
const traffic = (tab) => [...tab.network.values()].map((row) => row.method + ' ' + row.path);

// Use different credentials to write the password and to visit the closed workspace.
// This changes one dedicated clone only. The source fixture stays untouched.
export async function landing(browser, login, key, fixture) {
  const admin = await login(browser, key);
  assert.match(admin.db, /^nav_gate[a-z0-9_]+$/);
  assert.equal(admin.fixture, 'items');
  const { client } = await cliSession(admin);
  const { ws, Brief } = fixture.Atlas;
  const destination = '/w/' + ws + '?item=' + Brief;
  const output = key + '-landing.json';
  assert.ok(!fs.existsSync(output));
  const results = {};
  const visit = async (name, path, verify) => {
    const target = await login(browser, key);
    const tab = await getContext(browser, target);
    const launch = [];
    tab.page.on('response', (response) => {
      if (new URL(response.url()).pathname.endsWith('/me/bootstrap')) {
        launch.push(response.json().then((body) => body.initialWorkspace?.workspace?.id ?? null));
      }
    });
    try {
      await tab.page.goto(target.origin + path, { waitUntil: 'domcontentloaded' });
      await verify(tab.page);
      await pause(700);
      const calls = traffic(tab);
      console.log(key, name, calls.length, 'starts');
      results[name] = { calls, sockets: tab.trouble.sockets.length };
      const gated = name !== 'emptySelection';
      if (!target.baseline) {
        assert.deepEqual(await Promise.all(launch), [gated ? null : ws]);
      } else assert.equal(launch.length, 0);
      if (gated) {
        assert.equal(tab.trouble.sockets.length, 0);
        assert.ok(calls.every((route) => !/\/(items|workspaces)\//.test(route)));
        assert.equal(await tab.page.locator('main [aria-label="Note body"]').count(), 0);
        assert.equal(await tab.page.getByText('Atlas Brief', { exact: true }).count(), 0);
      }
      if (name === 'locked') {
        assert.equal(tab.trouble.http.length, 0);
        await tab.page.getByLabel('Workspace password', { exact: true }).fill(testPassword);
        await tab.page.getByRole('button', { name: 'Unlock', exact: true }).click();
        await tab.page
          .locator('main [aria-label="Note body"]')
          .getByText('Atlas planning begins here.')
          .first()
          .waitFor({ timeout: 8000 });
        await tab.page.getByText('Synced', { exact: true }).first().waitFor({ timeout: 8000 });
        await pause(600);
        results.unlocked = {
          calls: traffic(tab).slice(calls.length),
          sockets: tab.trouble.sockets.length,
        };
      }
      const errors = tab.trouble.http.map(([status, path]) => [status, clipPath(path)]);
      // Pet runs are deliberately unavailable in a password-protected workspace,
      // even after a person opens it. Preserve the control's masked refusal.
      if (name === 'locked') {
        assert.deepEqual(errors, [[404, '/api/v1/workspaces/{id}/pet-runs']]);
        results.unlocked.refusals = errors;
        assert.ok(
          tab.trouble.console.length <= 1 &&
            tab.trouble.console.every((line) => line.includes('404')),
        );
      } else {
        assert.deepEqual(errors, []);
        assert.equal(tab.trouble.console.length, 0);
      }
      for (const field of ['errors', 'external'])
        assert.equal(tab.trouble[field].length, 0, name + ' ' + field);
    } finally {
      await tab.ctx.close();
    }
  };
  await visit('emptySelection', '/w/' + ws, (page) =>
    page
      .locator('ul[aria-label="Items"]')
      .getByText('Atlas Brief', { exact: true })
      .first()
      .waitFor(),
  );
  await visit('missing', '/w/' + missing, (page) =>
    page.getByText('Workspace not found', { exact: true }).first().waitFor(),
  );
  await callOperation(
    client,
    'SetWorkspacePassword',
    {
      path: { workspaceId: ws },
      body: { password: testPassword, currentPassword: null },
    },
    AbortSignal.timeout(20000),
  );
  // Exercise the same account in another browser session. A confirmed switch
  // must still stop at the password gate, even when selection starts other reads early.
  const other = await login(browser, key);
  const tab = await getContext(browser, other);
  try {
    const { page } = tab;
    await page.goto(other.origin + '/w/' + fixture.Orion.ws, { waitUntil: 'domcontentloaded' });
    await page
      .locator('ul[aria-label="Items"]')
      .getByText('Orion Brief', { exact: true })
      .first()
      .waitFor();
    await page.getByRole('link', { name: 'Workspaces', exact: true }).click();
    const link = page.getByRole('link', { name: /^Acme Engineering/ }).first();
    await link.waitFor();
    await pause(500);
    const before = tab.network.size;
    await link.click();
    await page.getByLabel('Workspace password', { exact: true }).waitFor({ timeout: 6500 });
    await pause(500);
    const calls = traffic(tab).slice(before);
    assert.ok(
      calls.every((route) => !/\/(items|workspaces)\//.test(route)),
      JSON.stringify(calls),
    );
    assert.equal(
      tab.trouble.http.length + tab.trouble.errors.length + tab.trouble.external.length,
      0,
    );
    results.protectedSwitch = { calls };
    console.log(key, 'protected switch', calls.length, 'starts');
  } finally {
    await tab.ctx.close();
  }
  await visit('locked', destination, (page) =>
    page.getByLabel('Workspace password', { exact: true }).waitFor(),
  );
  fs.writeFileSync(output, JSON.stringify(results, null, 2));
}
