import assert from 'node:assert/strict';
import fs from 'node:fs';
import { callOperation } from '@nix/api-client';
import { cliSession } from './pressure.mjs';

export async function verifyItemPages(target, fixture) {
  const { client } = await cliSession(target);
  const { workspaceId } = fixture;
  const report = {};
  const read = (name, itemId) => callOperation(client, name, { path: { itemId } });
  const open = (itemId) => read('GetItemOpen', itemId);
  for (const n of [0, 1, 129]) {
    const itemId = fixture['comments' + n];
    const answer = await open(itemId);
    const complete = await read('ListComments', itemId);
    assert.equal(complete.threads.length, n);
    assert.equal(complete.enabled, n !== 0);
    assert.equal(answer.commentsDeferred, n > 128);
    assert.deepEqual(answer.comments, n > 128 ? null : complete);
    if (n) assert.ok(complete.threads.some((entry) => entry.quote === 'marker 1'));
    report['comments' + n] = {
      enabled: complete.enabled,
      deferred: answer.commentsDeferred,
      threads: n,
    };
  }
  const locked = await open(fixture.locked);
  assert.equal(locked.lock.locked, true);
  assert.equal(locked.lock.unlockedUntil, null);
  for (const section of ['schema', 'views', 'children', 'comments', 'backlinks'])
    assert.equal(locked[section], null);
  await assert.rejects(open(fixture.underLock), (e) => e.status === 423);
  report.lock = { noProtectedFields: true, childStatus: 423 };
  for (const { parent, children } of [fixture.empty, fixture.pages, fixture.large].filter(
    Boolean,
  )) {
    const first = await open(parent);
    const next = (cursor) =>
      callOperation(client, 'ListItems', {
        path: { workspaceId },
        query: { parentId: parent, cursor, limit: 200 },
      });
    let step = first.children;
    assert.deepEqual(step, await next());
    const seen = [];
    let pages = 0;
    do {
      if (pages) step = await next(step.nextCursor);
      assert.ok(step.items.length <= 200);
      seen.push(...step.items.map((r) => r.id));
      assert.ok(++pages <= 21);
    } while (step.nextCursor);
    assert.deepEqual(seen.sort(), children.slice().sort());
    report['page' + seen.length] = {
      pages,
      rows: seen.length,
      visible: Math.min(4000, seen.length),
    };
  }
  fs.writeFileSync(target.key + '-items.json', JSON.stringify(report, null, 2));
  console.log('Verified comment and lock handling, page counts', Object.keys(report));
}
