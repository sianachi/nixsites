import assert from 'node:assert/strict';
import fs from 'node:fs';
import { callOperation } from '@nix/api-client';
import { cliSession } from './pressure.mjs';

// Compare the old resources and the new ones in the same immutable database,
// including every page beyond the UI cap. No private fields enter the report.
export async function boundaries(target, fixture) {
  const { client } = await cliSession(target);
  const { workspaceId } = fixture;
  const read = (operation, path, query) =>
    callOperation(client, operation, { path, query }, AbortSignal.timeout(30000));
  let requests = 0;
  async function children(parentId, limit) {
    let cursor;
    const found = [];
    do {
      requests++;
      const page = await read('ListItems', { workspaceId }, { parentId, limit, cursor });
      assert.ok(page.items.length <= limit);
      found.push(...page.items);
      cursor = page.nextCursor;
      assert.ok(found.length <= 5000);
    } while (cursor);
    return found;
  }
  async function thread(itemId) {
    requests = 1;
    let top = await read('GetItem', { itemId });
    for (let i = 0; i < 50 && top.type === 'message' && top.parentId; i++) {
      requests++;
      const parent = await read('GetItem', { itemId: top.parentId });
      if (parent.type !== 'message' && parent.type !== 'chat') break;
      top = parent;
    }
    let level = [top];
    const old = [],
      seen = new Set([top.id]);
    while (level.length > 0 && old.length < 3000) {
      const next = [];
      // Bound fan-out during parity checks, preserving the whole last level.
      for (let i = 0; i < level.length; i += 6) {
        const batch = (
          await Promise.all(level.slice(i, i + 6).map((row) => children(row.id, 100)))
        ).flat();
        for (const row of batch)
          if (row.type === 'message' && !seen.has(row.id)) {
            seen.add(row.id);
            next.push(row);
          }
      }
      old.push(...next);
      level = next;
    }
    old.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const combined = await read('GetMessageThread', { itemId });
    assert.equal(combined.selectedId, itemId);
    assert.deepEqual(combined.root, top);
    assert.deepEqual(combined.turns, []);
    assert.equal(combined.older, old.length > 300);
    assert.deepEqual(
      combined.replies,
      old
        .slice(-300)
        .map((row) => ({ id: row.id, createdAt: row.createdAt, message: row.properties.$message })),
    );
    return {
      legacyDataReads: requests,
      threadReads: 1,
      visited: old.length,
      shown: combined.replies.length,
      older: combined.older,
    };
  }
  async function path(itemId) {
    requests = 0;
    const chain = [],
      siblings = [];
    let next = itemId;
    while (next && chain.length < 32) {
      requests++;
      const row = await read('GetItem', { itemId: next });
      chain.unshift(row);
      if (row.parentId) siblings.push(...(await children(row.parentId, 200)));
      next = row.parentId;
    }
    let cursor;
    const actual = [];
    const cursors = new Set();
    const check = (row, i, source) => {
      const old = source[i];
      assert.ok(old);
      for (const key of Object.keys(row)) {
        assert.deepEqual(
          row[key],
          key === 'hideChildren' ? old.settings.hideChildren : old[key],
          'mismatch for ' + key + ' at ' + i,
        );
      }
    };
    do {
      const page = await read('GetItemPath', { itemId }, { cursor });
      assert.equal(page.truncated, !!next);
      assert.equal(page.workspaceId, workspaceId);
      assert.equal(page.path.length, chain.length);
      page.path.forEach((row, i) => check(row, i, chain));
      assert.ok(page.siblings.length <= 400);
      actual.push(...page.siblings);
      cursor = page.nextCursor;
      assert.ok(!cursors.has(cursor));
      cursors.add(cursor);
    } while (cursor);
    assert.equal(actual.length, siblings.length);
    actual.forEach((row, i) => check(row, i, siblings));
    return {
      legacyReads: requests,
      pathReads: cursors.size,
      nodes: chain.length,
      siblings: actual.length,
      truncated: !!next,
    };
  }
  const report = {};
  for (const name of [
    'flat0',
    'flat1',
    'flat50',
    'flat300',
    'flat301',
    'deep',
    'limit',
    'longChain',
  ]) {
    if (!fixture[name]) continue;
    const { root, replies } = fixture[name];
    report[name] = await thread(replies.at(-1) ?? root);
    console.log(name, report[name].shown, 'visible from', report[name].visited);
  }
  for (const width of [0, 10, 250])
    for (const depth of [1, 8, 16, 32, 33]) {
      const key = 'depth-' + width + '-' + depth;
      report[key] = await path(fixture['depth' + width][depth - 1]);
      console.log(key, report[key].pathReads, 'pages', report[key].siblings, 'complete rows');
    }
  for (const op of ['GetItemPath', 'GetMessageThread'])
    await assert.rejects(read(op, { itemId: fixture.underLock }), (e) => e.status === 423);
  fs.writeFileSync(target.key + '-boundaries.json', JSON.stringify(report, null, 2));
}
