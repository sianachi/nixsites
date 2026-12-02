import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fromByteArray } from '@nix/sync-core/base64';
import * as Y from 'yjs';
import type { BodySyncSuccess, MirrorItem } from '@nix/sync-core/mirror';
import { openSqliteMirror, type SqliteMirrorStore } from './mirror.js';
import { createNodeSqliteDriver } from './testing/node-driver.js';

const workspace = '00000000-0000-4000-8000-000000000001';
const itemId = '00000000-0000-4000-8000-000000000002';
const docId = '00000000-0000-4000-8000-000000000003';
const secondId = '00000000-0000-4000-8000-000000000004';
const operationId = '00000000-0000-4000-8000-000000000005';
const canonicalId = '00000000-0000-4000-8000-000000000006';
const scope = { serverOrigin: 'http://core.test', tenantId: 'tenant', principalId: 'alice' };
const serverTime = '2026-10-13T12:00:00Z';
const directories: string[] = [];
const stores: SqliteMirrorStore[] = [];

function item(patch: Partial<MirrorItem> = {}): MirrorItem {
  return {
    id: itemId,
    workspaceId: workspace,
    parentId: null,
    computedProperties: null,
    type: 'prose',
    title: 'Original',
    seq: 1,
    revision: '1',
    lifecycleState: 'active',
    properties: {},
    schema: null,
    views: null,
    recurrence: null,
    noDelete: false,
    noChildren: false,
    managedBy: null,
    createdAt: serverTime,
    updatedAt: null,
    canWrite: true,
    locked: false,
    canPersistBody: true,
    metadataExpiresAt: null,
    bodyDocId: docId,
    bodyHeadSeq: '0',
    file: null,
    ...patch,
  };
}

async function setup(): Promise<{
  store: SqliteMirrorStore;
  reopen: () => Promise<SqliteMirrorStore>;
  driver: ReturnType<typeof createNodeSqliteDriver>;
  path: string;
}> {
  const directory = mkdtempSync(join(tmpdir(), 'nix-mirror-test-'));
  directories.push(directory);
  const path = join(directory, 'mirror.sqlite');
  const driver = createNodeSqliteDriver(path);
  const reopen = async () => {
    const store = await openSqliteMirror({ driver, scope });
    stores.push(store);
    return store;
  };
  return { store: await reopen(), reopen, driver, path };
}

async function snapshot(
  store: SqliteMirrorStore,
  items: MirrorItem[],
  boundary = '1',
): Promise<void> {
  await store.applySnapshotPage(
    workspace,
    { boundary, nextCursor: null, complete: true, resync: false, items, serverTime },
    true,
  );
}

function response(doc: Y.Doc, acknowledgedClientIds: string[] = []): BodySyncSuccess {
  return {
    itemId,
    status: 'ok',
    docId,
    headSeq: '1',
    schemaVersion: 1,
    canWrite: true,
    update: fromByteArray(Y.encodeStateAsUpdate(doc)),
    stateVector: fromByteArray(Y.encodeStateVector(doc)),
    acknowledgedClientIds,
  };
}

afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe('SQLite mirror with real SQLite', () => {
  it('drops scoped settings when a workspace leaves, including late network responses', async () => {
    const { store } = await setup();
    const key = `workspace:${workspace}:daily-note-settings`;
    await store.replaceWorkspaceList([{ id: workspace, name: 'Home' }]);
    await store.setSetting(key, 'private template');
    expect(await store.getSetting(key)).toBe('private template');
    await store.sealWorkspace(workspace);
    expect(await store.getSetting(key)).toBeNull();
    await snapshot(store, [item()]);
    await store.unsealWorkspace(workspace);
    expect(await store.getSetting(key)).toBe('private template');
    await store.replaceWorkspaceList([]);
    expect(await store.getSetting(key)).toBeNull();
    await store.setSetting(key, 'late response');
    expect(await store.getSetting(key)).toBeNull();
  });

  it('finds a cached title while its last word is still being typed', async () => {
    const { store } = await setup();
    await snapshot(store, [item({ title: 'Mountain itinerary' })]);
    expect((await store.searchItems(workspace, 'mountain iti')).map((hit) => hit.id)).toEqual([
      itemId,
    ]);
    expect(await store.searchItems(workspace, 'ocean iti')).toEqual([]);
  });

  it('keeps titles in sync across offline creates, file renames, property edits and search', async () => {
    const { store, reopen, driver } = await setup();
    await snapshot(store, [
      item({
        type: 'file',
        title: 'Before.txt',
        properties: { title: 'Before.txt', tag: 'kept' },
        file: {
          versionId: docId,
          fileName: 'Before.txt',
          mediaType: 'text/plain',
          byteLength: 4,
          sha256: 'a'.repeat(64),
        },
      }),
    ]);
    await store.enqueue(workspace, {
      operationId,
      itemId: canonicalId,
      kind: 'create',
      payload: {
        type: 'prose',
        title: 'Created',
        properties: { title: 'Ignored' },
        parentId: null,
      },
    });
    expect((await store.readItems([canonicalId]))[0]?.properties.title).toBe('Created');
    await store.enqueue(workspace, {
      operationId: crypto.randomUUID(),
      itemId,
      expectedRevision: '1',
      kind: 'rename',
      payload: { title: 'Renamed' },
    });
    expect((await store.readItems([itemId]))[0]).toMatchObject({
      title: 'Renamed',
      properties: { title: 'Renamed', tag: 'kept' },
      file: { fileName: 'Renamed.txt' },
    });
    await store.enqueue(workspace, {
      operationId: crypto.randomUUID(),
      itemId,
      expectedRevision: '1',
      kind: 'properties',
      payload: { changes: { title: 'Through property' } },
    });
    // Older versions indexed only explicit renames. Reopen that on-disk state.
    const oldDatabase = driver.open();
    await oldDatabase.execute('UPDATE mirror_search SET title=? WHERE item_id=?', [
      'Renamed',
      itemId,
    ]);
    oldDatabase.close();
    const again = await reopen();
    expect((await again.readItems([itemId]))[0]).toMatchObject({
      title: 'Through property',
      properties: { title: 'Through property' },
    });
    expect((await again.searchItems(workspace, 'Through')).map((held) => held.id)).toEqual([
      itemId,
    ]);
    expect(await again.searchItems(workspace, 'Renamed')).toEqual([]);
    await again.enqueue(workspace, {
      operationId: crypto.randomUUID(),
      itemId,
      expectedRevision: '1',
      kind: 'properties',
      payload: { changes: { title: null } },
    });
    const [cleared] = await again.readItems([itemId]);
    expect(cleared?.title).toBe('');
    expect(cleared?.properties).toEqual({ tag: 'kept' });
    expect(await again.searchItems(workspace, 'Through')).toEqual([]);
  });
  it('projects sibling order after an offline create and repeated moves, including after reopen', async () => {
    const { store, reopen } = await setup();
    await snapshot(store, [item({ seq: 1 }), item({ id: secondId, seq: 2 })]);
    await store.enqueue(workspace, {
      kind: 'create',
      itemId: canonicalId,
      operationId,
      payload: { type: 'prose', title: 'Newest', parentId: null },
    });
    const order = async (mirror: SqliteMirrorStore) =>
      (await mirror.listItems(workspace))
        .sort((a, b) => Number(a.seq) - Number(b.seq))
        .map((row) => row.id);
    expect(await order(store)).toEqual([itemId, secondId, canonicalId]);
    await store.enqueue(workspace, {
      kind: 'move',
      itemId: canonicalId,
      operationId: crypto.randomUUID(),
      expectedRevision: '0',
      payload: { parentId: null, afterId: itemId },
    });
    expect(await order(store)).toEqual([itemId, canonicalId, secondId]);
    await store.enqueue(workspace, {
      kind: 'move',
      itemId: secondId,
      operationId: crypto.randomUUID(),
      expectedRevision: '1',
      payload: { parentId: null, afterId: null },
    });
    await store.close();
    expect(await order(await reopen())).toEqual([secondId, itemId, canonicalId]);
  });

  it('hides descendants of a queued deletion from the tree, direct reads and search', async () => {
    const { store } = await setup();
    await snapshot(store, [item(), item({ id: secondId, parentId: itemId, title: 'Nested' })]);
    await store.enqueue(workspace, {
      kind: 'archive',
      itemId,
      operationId,
      expectedRevision: '1',
      payload: {},
    });
    expect(await store.readItems([itemId])).toMatchObject([{ lifecycleState: 'deleted' }]);
    expect(await store.readItems([secondId])).toEqual([]);
    expect(await store.readBody(workspace, secondId)).toBeNull();
    expect(await store.searchItems(workspace, 'Nested')).toEqual([]);
    expect(await store.searchItems(workspace, 'Original')).toEqual([]);
    expect(
      (await store.listItems(workspace)).filter((row) => row.lifecycleState === 'active'),
    ).toEqual([]);
  });

  it('rejects cycles, invalid anchors and moves under queued deletions without adding outbox work', async () => {
    const { store } = await setup();
    await snapshot(store, [item(), item({ id: secondId }), item({ id: canonicalId })]);
    const move = (id: string, parentId: string | null, afterId: string | null = null) =>
      store.enqueue(workspace, {
        kind: 'move',
        itemId: id,
        operationId: crypto.randomUUID(),
        expectedRevision: '1',
        payload: { parentId, afterId },
      });
    await move(secondId, itemId);
    await expect(move(itemId, secondId)).rejects.toThrow();
    await expect(move(itemId, itemId)).rejects.toThrow();
    await expect(move(itemId, null, secondId)).rejects.toThrow();
    await store.enqueue(workspace, {
      kind: 'archive',
      itemId,
      operationId,
      expectedRevision: '1',
      payload: {},
    });
    await expect(move(canonicalId, secondId)).rejects.toThrow();
    expect(await store.listOutbox(workspace)).toHaveLength(2);
  });

  it('checks pending protection and deletion before taking another structural change', async () => {
    const { store } = await setup();
    await snapshot(store, [item(), item({ id: secondId, parentId: itemId, noDelete: true })]);
    const trash = (id: string) =>
      store.enqueue(workspace, {
        kind: 'archive',
        itemId: id,
        operationId: crypto.randomUUID(),
        expectedRevision: '1',
        payload: {},
      });
    await expect(trash(itemId)).rejects.toThrow(/protected/);
    await store.enqueue(workspace, {
      kind: 'request',
      itemId: secondId,
      operationId,
      expectedRevision: null,
      payload: {
        method: 'PUT',
        path: `/api/v1/items/${secondId}/protection`,
        body: { noDelete: false, base: { noDelete: true, noChildren: false } },
      },
    });
    await trash(itemId);
    await expect(
      store.enqueue(workspace, {
        kind: 'create',
        itemId: canonicalId,
        operationId: crypto.randomUUID(),
        payload: { parentId: secondId, title: 'Hidden', type: 'prose' },
      }),
    ).rejects.toThrow();
    expect(await store.readBody(workspace, itemId)).toBeNull();
  });

  it('stages incomplete snapshots, resumes them after reopen and retains the published cursor until completion', async () => {
    const setupResult = await setup();
    let store = setupResult.store;
    await snapshot(store, [item()]);
    await store.applySnapshotPage(
      workspace,
      {
        boundary: '2',
        nextCursor: itemId,
        complete: false,
        resync: false,
        items: [item({ title: 'Updated' })],
        serverTime,
      },
      true,
    );
    expect((await store.listItems(workspace)).map((row) => row.title)).toEqual(['Original']);
    expect(await store.getCheckpoint(workspace)).toEqual({
      cursor: '1',
      snapshot: { boundary: '2', nextCursor: itemId },
      sealed: false,
    });
    await store.close();
    store = await setupResult.reopen();
    await store.applySnapshotPage(
      workspace,
      {
        boundary: '2',
        nextCursor: null,
        complete: true,
        resync: false,
        items: [item({ id: secondId, title: 'Second' })],
        serverTime,
      },
      false,
    );
    expect((await store.listItems(workspace)).map((row) => row.title)).toEqual([
      'Second',
      'Updated',
    ]);
    expect(await store.getCheckpoint(workspace)).toEqual({
      cursor: '2',
      snapshot: null,
      sealed: false,
    });
    await store.applySnapshotPage(
      workspace,
      { boundary: '3', nextCursor: null, complete: false, resync: true, items: [], serverTime },
      true,
    );
    expect((await store.listItems(workspace)).map((row) => row.title)).toEqual([
      'Second',
      'Updated',
    ]);
    expect((await store.getCheckpoint(workspace)).cursor).toBe('2');
  });

  it("keeps an item's settings across a reopen", async () => {
    const setupResult = await setup();
    const settings = { comments: true, suggesting: false, reviewStates: false, fullWidth: true };
    await snapshot(setupResult.store, [item({ settings })]);
    await setupResult.store.close();
    const store = await setupResult.reopen();
    expect((await store.listItems(workspace))[0]?.settings).toEqual(settings);
  });

  it('shows a queued protection, views or schema request on the item until it replays', async () => {
    const { store } = await setup();
    await snapshot(store, [
      item({ viewsVersion: 'v1', views: { views: [], default: 'document' } }),
    ]);
    const base = item();
    const queue = (operationId: string, part: string, body: unknown) =>
      store.enqueue(workspace, {
        kind: 'request',
        operationId,
        itemId: base.id,
        expectedRevision: null,
        payload: { method: 'PUT', path: `/api/v1/items/${base.id}/${part}`, body },
      });
    await queue('0192f6e0-0000-7000-8000-0000000000a1', 'protection', { noDelete: true });
    await queue('0192f6e0-0000-7000-8000-0000000000a2', 'views', {
      views: [{ id: 'v', name: 'List', kind: 'list' }],
      default: 'v',
      expectedVersion: 'v1',
    });
    await queue('0192f6e0-0000-7000-8000-0000000000a3', 'schema', {
      properties: [{ key: 'a', label: 'A', type: 'text', required: false }],
      inherit: false,
    });
    const [shown] = await store.listItems(workspace);
    expect(shown).toMatchObject({
      noDelete: true,
      noChildren: base.noChildren,
      viewsVersion: null,
      views: { default: 'v', views: [expect.objectContaining({ id: 'v' })] },
      schema: { inherit: false, properties: [expect.objectContaining({ key: 'a' })] },
    });
  });

  it('rolls back both item changes and cursor advancement on a real SQLite trigger failure', async () => {
    const { store, driver } = await setup();
    await snapshot(store, [item()]);
    const connection = driver.open();
    await connection.execute(
      "CREATE TRIGGER fail_cursor BEFORE UPDATE ON mirror_checkpoint BEGIN SELECT RAISE(ABORT, 'interrupted checkpoint'); END",
    );
    connection.close();
    await expect(
      store.applyChangesPage(workspace, {
        cursor: '2',
        hasMore: false,
        resync: false,
        items: [item({ title: 'Uncommitted' })],
        serverTime,
      }),
    ).rejects.toThrow('interrupted checkpoint');
    expect((await store.listItems(workspace)).map((row) => row.title)).toEqual(['Original']);
    expect((await store.getCheckpoint(workspace)).cursor).toBe('1');
  });

  it('merges acknowledged local updates into confirmed state and keeps newer pending edits across reopen', async () => {
    const setupResult = await setup();
    let store = setupResult.store;
    await snapshot(store, [item()]);
    const server = new Y.Doc();
    const local = new Y.Doc();
    try {
      await store.commitBodySync(workspace, response(server));
      local.getText('content').insert(0, 'first');
      const first = Y.encodeStateAsUpdate(local);
      const firstVector = Y.encodeStateVector(local);
      await store.enqueueBodyUpdate(workspace, itemId, { clientId: 'first', update: first });
      local.getText('content').insert(5, ' second');
      await store.enqueueBodyUpdate(workspace, itemId, {
        clientId: 'second',
        update: Y.encodeStateAsUpdate(local, firstVector),
      });
      expect((await store.searchItems(workspace, 'second')).map((row) => row.id)).toEqual([itemId]);
      await store.commitBodySync(workspace, response(server, ['first']));
      await store.close();
      store = await setupResult.reopen();
      const body = await store.readBody(workspace, itemId);
      expect(body?.pending.map((pending) => pending.clientId)).toEqual(['second']);
      const restored = new Y.Doc();
      try {
        if (!body?.confirmedUpdate) throw new Error('Expected a persisted full body');
        Y.applyUpdate(restored, body.confirmedUpdate);
        expect(restored.getText('content').toJSON()).toBe('first');
        for (const pending of body.pending) Y.applyUpdate(restored, pending.update);
        expect(restored.getText('content').toJSON()).toBe('first second');
      } finally {
        restored.destroy();
      }
    } finally {
      server.destroy();
      local.destroy();
    }
  });

  it('excludes protected bodies and removes expired descendants, drafts, conflicts and search data', async () => {
    const { store } = await setup();
    await snapshot(store, [item(), item({ id: secondId, parentId: itemId, title: 'Child' })]);
    const doc = new Y.Doc();
    try {
      doc.getText('content').insert(0, 'privatephrase');
      await store.enqueueBodyUpdate(workspace, secondId, {
        clientId: 'draft',
        update: Y.encodeStateAsUpdate(doc),
      });
      await store.enqueue(workspace, {
        operationId,
        itemId: secondId,
        kind: 'rename',
        expectedRevision: '1',
        payload: { title: 'Queued' },
      });
      await store.applyChangesPage(workspace, {
        cursor: '2',
        hasMore: false,
        resync: false,
        items: [item({ canPersistBody: false, bodyDocId: null, locked: true })],
        serverTime,
      });
      await expect(
        store.enqueueBodyUpdate(workspace, itemId, {
          clientId: 'denied',
          update: Y.encodeStateAsUpdate(doc),
        }),
      ).rejects.toThrow('not admitted');
      expect((await store.readBody(workspace, itemId))?.confirmedUpdate).toBeNull();
      await store.applyChangesPage(workspace, {
        cursor: '3',
        hasMore: false,
        resync: false,
        items: [item({ metadataExpiresAt: '2000-01-01T00:00:00Z' })],
        serverTime,
      });
      expect(await store.listItems(workspace)).toEqual([]);
      expect(await store.listOutbox(workspace)).toEqual([]);
      expect(await store.searchItems(workspace, 'privatephrase')).toEqual([]);
    } finally {
      doc.destroy();
    }
  });

  it('remaps offline creates and pending document updates, and projects queued titles into reads and search', async () => {
    const { store } = await setup();
    const local = new Y.Doc();
    try {
      await store.enqueue(workspace, {
        operationId,
        itemId,
        kind: 'create',
        payload: { type: 'prose', title: 'PreviousTitle', parentId: null },
      });
      local.getText('content').insert(0, 'offline capture');
      await store.enqueueBodyUpdate(workspace, itemId, {
        clientId: 'capture',
        update: Y.encodeStateAsUpdate(local),
      });
      expect(await store.knownItemIds(workspace)).toEqual([]);
      await store.enqueue(workspace, {
        operationId: secondId,
        itemId,
        kind: 'rename',
        expectedRevision: '0',
        payload: { title: 'Renamed' },
      });
      expect((await store.searchItems(workspace, 'Renamed')).map((row) => row.title)).toEqual([
        'Renamed',
      ]);
      expect(await store.searchItems(workspace, 'PreviousTitle')).toEqual([]);
      expect((await store.readBody(workspace, itemId))?.item.title).toBe('Renamed');
      await store.recordReplayResult(workspace, {
        operationId,
        status: 'applied',
        itemId: canonicalId,
        revision: '9',
        item: item({ id: canonicalId, bodyDocId: null, title: 'Capture', revision: '9' }),
        code: null,
      });
      expect(await store.resolveItemId(workspace, itemId)).toBe(canonicalId);
      expect(await store.peekOutbox(workspace)).toMatchObject({
        itemId: canonicalId,
        expectedRevision: '9',
      });
      expect(
        (await store.readBody(workspace, canonicalId))?.pending.map((pending) => pending.clientId),
      ).toEqual(['capture']);
      const empty = new Y.Doc();
      try {
        await store.commitBodySync(workspace, { ...response(empty), itemId: canonicalId });
        expect((await store.readBody(workspace, canonicalId))?.pending).toHaveLength(1);
        await store.commitBodySync(workspace, {
          ...response(empty, ['capture']),
          itemId: canonicalId,
        });
        expect((await store.readBody(workspace, canonicalId))?.pending).toEqual([]);
      } finally {
        empty.destroy();
      }
    } finally {
      local.destroy();
    }
  });

  it('allows an open offline note and its draft journal to use the original ID after replay', async () => {
    const { store, reopen } = await setup();
    await store.enqueue(workspace, {
      operationId,
      itemId,
      kind: 'create',
      payload: { type: 'note', title: 'Captured', parentId: null },
    });
    await store.recordReplayResult(workspace, {
      operationId,
      status: 'applied',
      itemId: canonicalId,
      revision: '1',
      item: item({ id: canonicalId }),
      code: null,
    });
    const restored = await reopen();
    const local = new Y.Doc();
    try {
      local.getText('content').insert(0, 'Typed during reconnect');
      const edit = { clientId: 'reconnecting', update: Y.encodeStateAsUpdate(local) };
      await restored.enqueueBodyUpdate(workspace, itemId, edit);
      await restored.enqueueBodyUpdate(workspace, canonicalId, edit);
      expect((await restored.readBody(workspace, canonicalId))?.pending).toHaveLength(1);
      await restored.commitBodySync(workspace, {
        ...response(local, [edit.clientId]),
        itemId: canonicalId,
      });
      await restored.requestBody(workspace, itemId);
      expect(
        (await restored.listBodyCandidates(workspace, null, 10)).map((entry) => entry.item.id),
      ).toEqual([canonicalId]);
      const confirmed = await restored.readBody(workspace, itemId);
      expect(confirmed?.docId).toBe(docId);
      expect(confirmed?.confirmedUpdate).toEqual(edit.update);
      expect(confirmed?.pending).toEqual([]);
      expect(await restored.readBody(secondId, itemId)).toBeNull();
    } finally {
      local.destroy();
    }
  });

  it('persists resync sealing and fails closed for mirror-off and account wipe', async () => {
    const setupResult = await setup();
    let store = setupResult.store;
    await snapshot(store, [item()]);
    await store.sealWorkspace(workspace);
    expect(await store.listItems(workspace)).toEqual([]);
    expect(await store.searchItems(workspace, 'Original')).toEqual([]);
    expect(await store.readBody(workspace, itemId)).toBeNull();
    expect(await store.knownItemIds(workspace)).toEqual([itemId]);
    await store.close();
    store = await setupResult.reopen();
    expect((await store.getCheckpoint(workspace)).sealed).toBe(true);
    expect(await store.listItems(workspace)).toEqual([]);
    await store.unsealWorkspace(workspace);
    expect(await store.listItems(workspace)).toHaveLength(1);
    const off = store.setSetting(`mirrorOff:${workspace}`, 'true');
    await expect(store.listItems(workspace)).rejects.toThrow('no longer authorized');
    await off;
    await expect(
      store.applyChangesPage(workspace, {
        cursor: '2',
        hasMore: false,
        resync: false,
        items: [item()],
        serverTime,
      }),
    ).rejects.toThrow('no longer authorized');
    await store.setSetting(`mirrorOff:${workspace}`, null);
    expect(await store.listItems(workspace)).toEqual([]);
    const wipe = store.wipe();
    await expect(store.getSetting('theme')).rejects.toThrow('no longer authorized');
    await wipe;
    expect(existsSync(setupResult.path)).toBe(false);
    await store.wipe();
  });

  it('rejects account scope reuse and preserves recovery when the server replaces a document', async () => {
    const { store, driver } = await setup();
    await snapshot(store, [item()]);
    await expect(
      openSqliteMirror({ driver, scope: { ...scope, serverOrigin: 'http://other-core.test' } }),
    ).rejects.toThrow('another account');
    const doc = new Y.Doc();
    try {
      doc.getText('content').insert(0, 'recoverable draft');
      await store.enqueueBodyUpdate(workspace, itemId, {
        clientId: 'draft',
        update: Y.encodeStateAsUpdate(doc),
      });
      await store.applyChangesPage(workspace, {
        cursor: '2',
        hasMore: false,
        resync: false,
        items: [item({ bodyDocId: secondId })],
        serverTime,
      });
      expect((await store.readBody(workspace, itemId))?.pending).toEqual([]);
      const conflicts = await store.listConflicts(workspace);
      expect(conflicts).toMatchObject([{ kind: 'body', code: 'document_changed' }]);
      const recovery = await store.readConflictRecovery(workspace, `body:${itemId}`);
      expect(recovery).not.toBeNull();
      await store.applyChangesPage(workspace, {
        cursor: '3',
        hasMore: false,
        resync: false,
        items: [item({ bodyDocId: null, canPersistBody: false, locked: true })],
        serverTime,
      });
      expect(await store.listConflicts(workspace)).toEqual([]);
      expect(await store.readConflictRecovery(workspace, `body:${itemId}`)).toBeNull();
    } finally {
      doc.destroy();
    }
  });

  it('dismisses a conflict together with its recovery data', async () => {
    const { store } = await setup();
    await snapshot(store, [item()]);
    const doc = new Y.Doc();
    try {
      doc.getText('content').insert(0, 'recoverable draft');
      await store.enqueueBodyUpdate(workspace, itemId, {
        clientId: 'draft',
        update: Y.encodeStateAsUpdate(doc),
      });
      await store.applyChangesPage(workspace, {
        cursor: '2',
        hasMore: false,
        resync: false,
        items: [item({ bodyDocId: secondId })],
        serverTime,
      });
      expect(await store.listConflicts(workspace)).toHaveLength(1);
      await store.dismissConflict(workspace, `body:${itemId}`);
      expect(await store.listConflicts(workspace)).toEqual([]);
      expect(await store.readConflictRecovery(workspace, `body:${itemId}`)).toBeNull();
    } finally {
      doc.destroy();
    }
  });

  it('makes pending update retries idempotent and preserves the newest confirmed head', async () => {
    const { store } = await setup();
    await snapshot(store, [item()]);
    const local = new Y.Doc();
    try {
      local.getText('content').insert(0, 'Capture');
      const update = Y.encodeStateAsUpdate(local);
      await store.enqueueBodyUpdate(workspace, itemId, { clientId: 'retry', update });
      await store.enqueueBodyUpdate(workspace, itemId, { clientId: 'retry', update });
      expect((await store.readBody(workspace, itemId))?.pending).toHaveLength(1);
      local.getText('content').insert(7, ' changed');
      await expect(
        store.enqueueBodyUpdate(workspace, itemId, {
          clientId: 'retry',
          update: Y.encodeStateAsUpdate(local),
        }),
      ).rejects.toThrow('different content');
      await store.commitBodySync(workspace, { ...response(local), headSeq: '100' });
      await store.commitBodySync(workspace, { ...response(local), headSeq: '9' });
      expect((await store.readBody(workspace, itemId))?.item.bodyHeadSeq).toBe('100');
      const items = await store.readItems([itemId]);
      expect(items.map((row) => row.id)).toEqual([itemId]);
    } finally {
      local.destroy();
    }
  });

  it('does not repeatedly notify when expiry checks remove nothing', async () => {
    const { store } = await setup();
    await snapshot(store, [item()]);
    const notifications: string[] = [];
    const unsubscribe = store.subscribe(() => {
      notifications.push('changed');
    });
    await store.purgeExpired(workspace, Date.now());
    await store.purgeExpired(workspace, Date.now());
    expect(notifications).toEqual([]);
    unsubscribe();
  });

  it('reads an unchanged page once and still saves a changed item', async () => {
    const { store, driver } = await setup();
    await snapshot(store, [item(), item({ id: secondId, bodyDocId: null, bodyHeadSeq: null })]);
    let writes = 0;
    const counted = await openSqliteMirror({
      scope,
      driver: {
        open() {
          const connection = driver.open();
          return {
            ...connection,
            transaction: (work) =>
              connection.transaction((tx) =>
                work({
                  execute(sql, parameters) {
                    if (/^(INSERT|UPDATE|DELETE)/.test(sql)) writes++;
                    return tx.execute(sql, parameters);
                  },
                }),
              ),
          };
        },
      },
    });
    stores.push(counted);
    const page = (items: MirrorItem[]) => ({ items, removed: [], serverTime });
    const second = item({ id: secondId, bodyDocId: null, bodyHeadSeq: null });

    writes = 0;
    await counted.applyReconcilePage(workspace, page([item(), second]));
    expect(writes).toBe(0);

    await counted.applyReconcilePage(workspace, page([item({ title: 'Renamed' }), second]));
    expect(writes).toBeGreaterThan(0);
    expect((await counted.listItems(workspace)).map((held) => held.title).sort()).toEqual([
      'Original',
      'Renamed',
    ]);
    expect((await counted.searchItems(workspace, 'Renamed')).map((held) => held.id)).toEqual([
      itemId,
    ]);
  });

  it('counts queued operations and notes with unsent text', async () => {
    const { store } = await setup();
    await snapshot(store, [item()]);
    expect(await store.countUnsent()).toBe(0);
    await store.enqueue(workspace, {
      kind: 'rename',
      operationId,
      itemId,
      expectedRevision: '1',
      payload: { title: 'Renamed' },
    });
    const doc = new Y.Doc();
    doc.getText('note').insert(0, 'typed');
    for (const clientId of ['a', 'b'])
      await store.enqueueBodyUpdate(workspace, itemId, {
        clientId,
        update: Y.encodeStateAsUpdate(doc),
      });
    expect(await store.countUnsent()).toBe(2);
  });

  it('lists items with a file even while the workspace is sealed for a rebuild', async () => {
    const { store } = await setup();
    const file = {
      versionId: docId,
      fileName: 'a.txt',
      mediaType: 'text/plain',
      byteLength: 3,
      sha256: 'a'.repeat(64),
    };
    await snapshot(store, [
      item(),
      item({
        id: secondId,
        type: 'file',
        canPersistBody: false,
        bodyDocId: null,
        bodyHeadSeq: null,
        file,
      }),
    ]);
    await store.sealWorkspace(workspace);
    expect(await store.listItems(workspace)).toEqual([]);
    expect((await store.listFileItems(workspace)).map((held) => held.id)).toEqual([secondId]);
  });

  it('replaces a queued title or property edit with the next one, except the oldest entry', async () => {
    const { store } = await setup();
    await snapshot(store, [item()]);
    const id = (n: number): string =>
      `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
    const rename = (n: number, title: string) =>
      store.enqueue(workspace, {
        kind: 'rename',
        operationId: id(n),
        itemId,
        expectedRevision: '1',
        payload: { title },
      });
    const set = (n: number, changes: Record<string, string | null>) =>
      store.enqueue(workspace, {
        kind: 'properties',
        operationId: id(n),
        itemId,
        expectedRevision: '1',
        payload: { changes },
      });
    await rename(1, 'A');
    await rename(2, 'B');
    await rename(3, 'C');
    await set(4, { status: 'open', owner: 'me' });
    await set(5, { status: 'done', owner: null });
    const queued = await store.listOutbox(workspace);
    expect(queued.map((operation) => [operation.operationId, operation.payload])).toEqual([
      [id(1), { title: 'A' }],
      [id(2), { title: 'C' }],
      [id(4), { changes: { status: 'done', owner: null } }],
    ]);
    expect((await store.readItems([itemId]))[0]?.title).toBe('C');
    expect((await store.searchItems(workspace, 'C')).map((held) => held.id)).toEqual([itemId]);
  });

  it('keeps a recovered edit out of a replacement document even when the item id is unchanged', async () => {
    const { store } = await setup();
    await snapshot(store, [item({ bodyDocId: canonicalId })]);
    const doc = new Y.Doc();
    doc.getText('note').insert(0, 'old revision');
    const pending = { clientId: 'draft:1', update: Y.encodeStateAsUpdate(doc) };
    await expect(store.enqueueBodyUpdate(workspace, itemId, pending, docId)).rejects.toThrow(
      'document changed',
    );
    expect((await store.readBody(workspace, itemId))?.pending).toHaveLength(0);
    await store.enqueueBodyUpdate(workspace, itemId, pending, canonicalId);
    expect((await store.readBody(workspace, itemId))?.pending).toHaveLength(1);
  });

  it('reads pending updates through an index on the item', async () => {
    const { store, driver } = await setup();
    await snapshot(store, [item()]);
    const plan = await driver
      .open()
      .execute(
        'EXPLAIN QUERY PLAN SELECT client_id FROM mirror_pending WHERE item_id=? ORDER BY seq',
        [itemId],
      );
    expect(JSON.stringify(plan)).toContain('mirror_pending_item');
  });
});
