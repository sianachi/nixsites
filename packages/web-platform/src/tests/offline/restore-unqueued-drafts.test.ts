import type { SqliteMirrorStore } from '@nix/sync-sqlite';
import * as Y from 'yjs';
import { describe, expect, it, vi } from 'vitest';

import { restoreUnqueuedDrafts } from '../../offline/mirror-body-cache';

const scope = JSON.stringify(['person', 'workspace', 'item', 'note']);
const doc = new Y.Doc();
const text = doc.getText('note');
text.insert(0, 'before ');
const confirmed = Y.encodeStateAsUpdate(doc);
const before = Y.encodeStateVector(doc);
text.insert(7, 'closing', { bold: true });
const edit = Y.encodeStateAsUpdate(doc, before);

function setup(docId: string | null, draftDocId?: string, base = confirmed) {
  const pending: { clientId: string; update: Uint8Array }[] = [];
  const item = {
    id: 'item',
    locked: false,
    canPersistBody: true,
    canWrite: true,
    lifecycleState: 'active',
    bodyDocId: docId,
  };
  const readBody = () =>
    Promise.resolve({ item, docId, pending, confirmedUpdate: docId === null ? null : base });
  const enqueueBodyUpdate = vi.fn(
    (workspace: string, itemId: string, row: (typeof pending)[number], expected: string | null) => {
      expect([workspace, itemId, expected]).toEqual(['workspace', item.id, item.bodyDocId]);
      pending.push(row);
      return Promise.resolve();
    },
  );
  const listOutbox = vi.fn(() => Promise.resolve([] as { kind: string; itemId: string }[]));
  const store = { readBody, enqueueBodyUpdate, listOutbox };
  const record = {
    id: scope + ':writer',
    scope,
    revision: 2,
    docId: draftDocId,
    update: docId ? edit : Y.encodeStateAsUpdate(doc),
  };
  const journal = {
    scopes: () => Promise.resolve([scope]),
    read: () => Promise.resolve([record]),
    acknowledge: vi.fn(),
  };
  const controller = new AbortController();
  const run = (admits = true) =>
    restoreUnqueuedDrafts(
      store as unknown as SqliteMirrorStore,
      'person',
      controller.signal,
      journal,
      () => admits,
    );
  return { item, controller, run, enqueueBodyUpdate, listOutbox, journal, record };
}

describe('offline journal recovery without reopening its editor', () => {
  it('recovers the final unqueued revision once and leaves acknowledgment to server confirmation', async () => {
    const test = setup('doc', 'doc');
    await test.run();
    await test.run();
    expect(test.enqueueBodyUpdate).toHaveBeenCalledExactlyOnceWith(
      'workspace',
      'item',
      { clientId: 'draft:item:writer:2', update: edit },
      'doc',
    );
    expect(test.journal.acknowledge).not.toHaveBeenCalled();
    const restored = new Y.Doc();
    Y.applyUpdate(restored, confirmed);
    Y.applyUpdate(restored, edit);
    expect(restored.getText('note').toDelta()).toEqual([
      { insert: 'before ' },
      { insert: 'closing', attributes: { bold: true } },
    ]);
  });

  it('recovers the missing tail of a writing session larger than one server update', async () => {
    const large = new Y.Doc();
    const prose = large.getText('note');
    prose.insert(0, 'a'.repeat(1_048_576));
    const mirrored = Y.encodeStateAsUpdate(large);
    prose.insert(prose.length, 'tail');
    const test = setup('doc', 'doc', mirrored);
    test.record.update = Y.encodeStateAsUpdate(large);
    expect(await test.run()).toBe(true);
    const recovered = test.enqueueBodyUpdate.mock.calls[0]?.[2].update;
    expect(recovered?.byteLength).toBeLessThan(100);
    const copy = new Y.Doc();
    Y.applyUpdate(copy, mirrored);
    if (!recovered) throw new Error('Recovery did not queue the missing edit');
    Y.applyUpdate(copy, recovered);
    expect(copy.getText('note').toString().endsWith('tail')).toBe(true);
  });

  it.each(['create', 'daily-note'])(
    'recovers an unbound draft only while its original %s is queued',
    async (kind) => {
      const test = setup(null);
      await test.run();
      expect(test.enqueueBodyUpdate).not.toHaveBeenCalled();
      test.listOutbox.mockResolvedValue([{ kind, itemId: 'item' }]);
      await test.run();
      expect(test.enqueueBodyUpdate).toHaveBeenCalledOnce();
    },
  );

  it('keeps changed, unbound, locked, sealed and closed documents out of replay', async () => {
    for (const draftId of ['old-doc', undefined]) {
      const test = setup('new-doc', draftId);
      await test.run();
      expect(test.enqueueBodyUpdate).not.toHaveBeenCalled();
    }
    const test = setup('doc', 'doc');
    await test.run(false);
    test.item.locked = true;
    await test.run();
    test.item.locked = false;
    test.controller.abort();
    await test.run();
    expect(test.enqueueBodyUpdate).not.toHaveBeenCalled();
  });
});
