import fs from 'node:fs';
import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { callOperation } from '@nix/api-client';
import { address } from './actors.mjs';
import { capacity, orders } from './compare.mjs';
import { getContext } from './journey.mjs';
import { cliSession } from './pressure.mjs';
import { diagnostics, difference, poolSamples } from './telemetry.mjs';

const call = (client, name, path = {}, body) =>
  callOperation(client, name, { path, body }, AbortSignal.timeout(30000));

async function open(tab, target, atlas) {
  const { page } = tab;
  await page.goto(target.origin + '/w/' + atlas.ws + '?item=' + atlas.Brief, {
    waitUntil: 'domcontentloaded',
  });
  await page
    .locator('main [aria-label="Note body"]')
    .getByText('Atlas planning begins here.')
    .first()
    .waitFor();
  await page.getByText('Synced', { exact: true }).first().waitFor();
  // Keyboard activation keeps the pane accessible when a comment card overlaps the toolbar.
  await page.getByRole('button', { name: 'Item settings', exact: true }).first().press('Enter');
  await page
    .getByRole('button', { name: /^Comments( \(\d+\))?$/ })
    .first()
    .press('Enter');
  await page.locator('section[aria-label="Comment threads"]').first().waitFor();
}

// Both clocks are on the same local machine. The transaction commits between
// request start and acknowledgement. Keep both bounds rather than guessing a timestamp.
function bounds(began, returned, visible) {
  return { lower: Math.max(0, visible - returned), upper: Math.max(0, visible - began) };
}

async function visible(tab, goal, timeout = 30000) {
  const handle = await tab.page.waitForFunction(
    ({ type, marker }) => {
      const threads = document.querySelector('section[aria-label="Comment threads"]');
      const bell = document
        .querySelector('button[aria-label^="Notifications"]')
        ?.getAttribute('aria-label');
      if (type === 'threads' && threads?.innerText.includes(marker)) return Date.now();
      if (
        type === 'hidden' &&
        !document.body.innerText.includes(marker) &&
        !document.body.innerText.includes('Atlas planning begins here.') &&
        !document.querySelector('main [aria-label="Note body"]')
      )
        return Date.now();
      if (type === 'unread' && /^Notifications, [1-9]/.test(bell ?? '')) return Date.now();
      if (type === 'clear' && bell === 'Notifications') return Date.now();
      return false;
    },
    goal,
    { timeout },
  );
  const at = await handle.jsonValue();
  await handle.dispose();
  return at;
}

const live = (row) => /\/(watch|changes\/stream)$/.test(row.path);
const active = (tab) =>
  [...tab.network.values()].filter((row) => live(row) && !row.aborted && !row.finished).length;

async function trial(browser, login, key, atlas, count, id, revoke) {
  const tabs = [];
  const sessions = [];
  const clients = [];
  const path = { itemId: atlas.Brief };
  let db;
  try {
    for (let i = 0; i < count; i++) {
      const target = await login(browser, key, i);
      assert.match(target.db, /^nav_deliver[a-z0-9_]+$/);
      assert.equal(target.fixture, 'actors');
      sessions.push(target);
      clients.push((await cliSession(target)).client);
    }
    assert.equal(new Set(sessions.map((row) => row.subject)).size, count);
    const admin = clients[0];
    const writer = clients[19] ?? (await cliSession(await login(browser, key, 19))).client;
    const people = (await call(admin, 'ListPeople')).people;
    const mentions = clients
      .slice(0, 19)
      .map((_, index) => people.find((row) => row.email === address(index)).id);
    if (id === 0) await call(admin, 'SetItemSettings', path, { comments: true });
    for (const [i, target] of sessions.entries()) {
      await call(clients[i], 'MarkAllNotificationsRead');
      const tab = await getContext(browser, target);
      tabs.push(tab);
      await open(tab, target, atlas);
    }
    await pause(1800);
    await Promise.all(tabs.map((tab) => visible(tab, { type: 'clear' })));
    const feeds = tabs.map(active);
    console.log('Ready', key, id, count, feeds.join(','));
    const expected = !sessions[0].baseline ? 1 : 2;
    if (expected === 1) assert.ok(feeds.every((n) => n === expected));
    else {
      // A long poll can be between renewals. Verify each subscriber before sending.
      const seen = [...feeds];
      for (let i = 0; i < 50 && seen.includes(0); i++) {
        await pause(100);
        tabs.forEach((tab, index) => {
          seen[index] = Math.max(seen[index], active(tab));
        });
      }
      assert.ok(seen.every((n) => n > 0 && n <= expected));
    }
    db = await diagnostics(sessions[0].db);
    const countersFrom = Date.now();
    const initial = await db.sample(sessions[0]);
    const offsets = tabs.map((tab) => tab.network.size);
    const marker = 'Review cycle ' + count + ' group ' + id + ' final';
    const add = (body, mentionIds = []) => call(writer, 'AddComment', path, { body, mentionIds });
    const observed = Promise.all(
      tabs.map((tab) => visible(tab, { type: 'threads', marker: marker + ' c' })),
    );
    const started = Date.now();
    await add(marker + ' a');
    await add(marker + ' b');
    const before = Date.now();
    await add(marker + ' c', mentions);
    const ack = Date.now();
    const comments = (await observed).map((at) => bounds(before, ack, at));
    const burst = await Promise.all(
      tabs.map(async (tab) => {
        const text = await tab.page
          .locator('section[aria-label="Comment threads"]')
          .first()
          .innerText();
        assert.ok([' a', ' b', ' c'].every((suffix) => text.includes(marker + suffix)));
        return Date.now() - started;
      }),
    );
    console.log('Comments converged', key, count, Math.max(...burst));
    // Mention delivery uses the ordinary scheduler. Time the independent inbox
    // mutation only after every eligible reader actually has an unread item.
    const readers = tabs.slice(0, 19);
    const mentionDelay = await Promise.all(
      readers.map(async (tab) => (await visible(tab, { type: 'unread' }, 75000)) - ack),
    );
    const inbox = await Promise.all(
      readers.map(async (tab, index) => {
        const waiting = visible(tab, { type: 'clear' });
        const before = Date.now();
        await call(clients[index], 'MarkAllNotificationsRead');
        const ack = Date.now();
        return bounds(before, ack, await waiting);
      }),
    );
    console.log('Inbox converged', key, count);
    const recovering = tabs[0];
    await recovering.ctx.setOffline(true);
    await pause(450);
    const gapMarker = marker + ' after reconnect';
    await add(gapMarker);
    await pause(550);
    const reconnected = Date.now();
    await recovering.ctx.setOffline(false);
    const reconnect =
      (await visible(recovering, { type: 'threads', marker: gapMarker })) - reconnected;
    await pause(1200);
    const finalFeeds = tabs.map(active);
    const change = difference(initial, await db.sample(sessions[0]));
    const traffic = tabs.flatMap((tab, i) => [...tab.network.values()].slice(offsets[i]));
    const result = {
      key,
      count,
      id,
      comments,
      burst,
      inbox,
      mentionDelay,
      reconnect,
      feeds,
      finalFeeds,
      change,
      starts: traffic.length,
      aborted: traffic.filter((row) => row.aborted).length,
      connections: traffic.filter(live).length,
      poolProbe: poolSamples(sessions[0], countersFrom, Date.now()),
      requests: Object.fromEntries(
        [...new Set(traffic.map((row) => row.path))].map((path) => [
          path,
          traffic.filter((row) => row.path === path).length,
        ]),
      ),
      errors: tabs.flatMap((tab) => tab.trouble.http.map(([status]) => status)),
      pageErrors: tabs.reduce(
        (n, tab) => n + tab.trouble.errors.length + tab.trouble.external.length,
        0,
      ),
    };
    assert.equal(result.pageErrors, 0);
    if (revoke) {
      const before = Date.now();
      await call(writer, 'SetItemLock', path, { password: 'local-revocation-benchmark' });
      result.maskedAfterLock =
        (await visible(recovering, { type: 'hidden', marker }, 27000).catch(() => 0)) - before;
      if (result.maskedAfterLock < 0) result.maskedAfterLock = null;
      if (expected === 1) assert.ok(result.maskedAfterLock && result.maskedAfterLock < 5000);
    }
    return result;
  } finally {
    await Promise.allSettled(tabs.map((tab) => tab.ctx.close()));
    await db?.close();
  }
}

export async function delivery(
  browser,
  login,
  keys,
  fixture,
  label,
  pilot = false,
  revoke = false,
  pilotTabs = 1,
) {
  assert.ok([1, 5, 20].includes(pilotTabs));
  assert.match(label, /^[a-z0-9-]{1,60}$/);
  const file = label + '.jsonl';
  assert.ok(!fs.existsSync(file));
  const last = new Map();
  for (const count of pilot || revoke ? [pilotTabs] : [1, 5, 20]) {
    for (let id = 0; id < (pilot || revoke ? 1 : 5); id++) {
      const order =
        keys.length === 3
          ? orders[id % 6].map((index) => keys[index])
          : id % 2 === 0
            ? keys
            : [...keys].reverse();
      for (const key of order) {
        await capacity();
        if (count === 20 && last.has(key))
          await pause(Math.max(0, 65000 - (Date.now() - last.get(key))));
        last.set(key, Date.now());
        try {
          const result = await trial(browser, login, key, fixture.Atlas, count, id, revoke);
          fs.appendFileSync(file, JSON.stringify(result) + '\n');
          console.log('Complete', key, id, count, result.reconnect, result.maskedAfterLock);
        } catch (error) {
          fs.appendFileSync(file, JSON.stringify({ id, key, count, error: error.name }) + '\n');
          throw error;
        }
        await pause(1800);
      }
    }
  }
}
