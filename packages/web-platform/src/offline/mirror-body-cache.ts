import { bodyCacheAdmits, type BodyCacheStore } from '@nix/web-foundation/lib/body-cache';
import {
  acknowledgeDrafts,
  listDraftScopes,
  readDrafts,
  type DraftRecord,
} from '@nix/web-foundation/lib/draft-journal';
import { BODY_SYNC_LIMITS } from '@nix/sync-core/mirror';
import type { SqliteMirrorStore } from '@nix/sync-sqlite';
import type { MirrorBody } from '@nix/sync-core/mirror';
import * as Y from 'yjs';
import { z } from 'zod';

/**
 * The shell's body cache: confirmed note state from the synced copy first, then the browser's own
 * cache. Reads only. The editor's confirmed snapshots still go to the browser cache, and the sync
 * pass refreshes the mirror, so nothing here writes to the mirror, which is also how a locked body
 * is kept out of it: the mirror never holds one and this store never reads one.
 */

const scopeSchema = z.tuple([z.string(), z.string(), z.string(), z.string()]);

export function createMirrorBodyCache(
  store: () => Pick<SqliteMirrorStore, 'readBody'> | null,
  fallback: BodyCacheStore,
  subject: () => string | undefined,
): BodyCacheStore {
  async function fromMirror(scope: string): Promise<MirrorBody | null> {
    const parsed = scopeSchema.safeParse(JSON.parse(scope));
    const mirror = store();
    if (!parsed.success || mirror === null) return null;
    const [who, workspaceId, itemId, kind] = parsed.data;
    if (kind !== 'note' || who !== subject()) return null;
    return mirror.readBody(workspaceId, itemId);
  }

  return {
    async read(scope, onMissingBody) {
      const [body, browser] = await Promise.all([
        fromMirror(scope).catch(() => null),
        fallback.read(scope).catch(() => null),
      ]);
      if (body === null) return browser;
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-boolean-literal-compare -- a copy saved before the field existed lacks it and may persist
      if (body.item.locked || body.item.canPersistBody === false) return null;
      const local =
        (body.docId === null || body.docId === browser?.docId) &&
        (body.schemaVersion === null || body.schemaVersion === browser?.schemaVersion)
          ? browser
          : null;
      if (body.docId === null || body.schemaVersion === null || body.confirmedUpdate === null) {
        if (body.docId !== null && local === null) onMissingBody?.();
        return local;
      }
      return {
        scope,
        docId: body.docId,
        schemaVersion: body.schemaVersion,
        ...(body.headSeq === null ? {} : { serverSeq: body.headSeq }),
        savedAt: local?.savedAt ?? 0,
        update:
          local === null
            ? body.confirmedUpdate
            : Y.mergeUpdates([body.confirmedUpdate, local.update]),
      };
    },
    write: (record, admitted) => fallback.write(record, admitted),
    discard: (scope) => fallback.discard(scope),
    ...(fallback.seal === undefined ? {} : { seal: fallback.seal.bind(fallback) }),
  };
}

/**
 * Queues note edits made while the collaboration socket was not live, so the next sync pass sends
 * them. A burst of typing is gathered for `delayMs` and queued as one update: queued one per
 * keystroke, each would cost a read of the whole note over the shell's bridge and its own slot in
 * the 64 updates a pass sends per note. The editor's draft journal holds every keystroke
 * meanwhile, so a burst lost with the page is replayed when the note is reopened. A note created
 * offline is addressed by its temporary id until the create replays; the mirror resolves it.
 * Locked bodies are never queued.
 */
export function createMirrorPendingSink(
  store: () => Pick<SqliteMirrorStore, 'readItems' | 'enqueueBodyUpdate'> | null,
  subject: () => string | undefined,
  delayMs = 1000,
): (scope: string, update: Uint8Array) => Promise<boolean> {
  const bursts = new Map<string, Uint8Array[]>();

  async function flush(
    scope: string,
    who: string,
    workspaceId: string,
    itemId: string,
    mirror: NonNullable<ReturnType<typeof store>>,
    docId: string | null,
  ): Promise<void> {
    const updates = bursts.get(scope) ?? [];
    bursts.delete(scope);
    const admitted = (): boolean => store() === mirror && subject() === who;
    if (!admitted()) return;
    // Re-read: the create may have replayed (a new id) or the body been locked during the burst.
    const item = (await mirror.readItems([itemId]))[0];
    if (item === undefined || item.locked) return;
    // A queued create can acquire its first server document. An existing item must keep
    // the document identity it had when this edit was made.
    if (item.bodyDocId !== docId && !(docId === null && item.id !== itemId)) return;
    const queue = async (update: Uint8Array): Promise<void> => {
      if (admitted())
        await mirror.enqueueBodyUpdate(
          workspaceId,
          item.id,
          {
            clientId: crypto.randomUUID(),
            update,
          },
          item.bodyDocId,
        );
    };
    try {
      await queue(Y.mergeUpdates(updates));
    } catch {
      // Too large as one update: each part is tried alone, and one failing does not stop the rest.
      for (const update of updates) await queue(update).catch(() => undefined);
    }
  }

  return async (scope, update) => {
    const parsed = scopeSchema.safeParse(JSON.parse(scope));
    const mirror = store();
    if (!parsed.success || mirror === null) return false;
    const [who, workspaceId, itemId, kind] = parsed.data;
    if (kind !== 'note' || who !== subject()) return false;
    const burst = bursts.get(scope);
    if (burst !== undefined) {
      burst.push(update);
      return true;
    }
    // Held before the check below, so edits arriving while it runs join this burst.
    bursts.set(scope, [update]);
    const item = (await mirror.readItems([itemId]).catch(() => []))[0];
    if (item === undefined || item.locked || subject() !== who || store() !== mirror) {
      bursts.delete(scope);
      return false;
    }
    setTimeout(() => {
      void flush(scope, who, workspaceId, itemId, mirror, item.bodyDocId).catch(() => undefined);
    }, delayMs);
    return true;
  };
}

/** Whether applying `draft` on top of `confirmed` changes nothing: the server already has every edit in it. */
function covered(confirmed: Uint8Array, draft: Uint8Array): boolean | null {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, confirmed);
  const before = Y.encodeStateAsUpdate(doc);
  Y.applyUpdate(doc, draft);
  // An edit that waits on missing history is held aside by Yjs and does not show in the state.
  if (doc.store.pendingStructs !== null || doc.store.pendingDs !== null) return null;
  const after = Y.encodeStateAsUpdate(doc);
  return before.length === after.length && before.every((byte, index) => byte === after[index]);
}

export interface DraftJournalAccess {
  scopes: (subject: string) => Promise<string[]>;
  read: (scope: string) => Promise<DraftRecord[]>;
  acknowledge: (records: readonly DraftRecord[]) => Promise<void>;
}

const browserJournal: DraftJournalAccess = {
  scopes: listDraftScopes,
  read: readDrafts,
  acknowledge: (records) => acknowledgeDrafts(records),
};

/**
 * A process exit can interrupt the one-second SQLite batch after IndexedDB has already
 * committed the edit. Recover from the journal before replaying local creates and fetching
 * server changes, even if the editor never reopens. A draft with no document identity may
 * only enter a create still queued under its original id.
 */
export async function restoreUnqueuedDrafts(
  store: Pick<SqliteMirrorStore, 'readBody' | 'enqueueBodyUpdate' | 'listOutbox'>,
  subject: string,
  signal: AbortSignal,
  journal: DraftJournalAccess = browserJournal,
  admits: (scope: string) => boolean = bodyCacheAdmits,
): Promise<boolean> {
  async function restoreScope(scope: string): Promise<void> {
    const parsed = scopeSchema.safeParse(JSON.parse(scope));
    if (!parsed.success) return;
    const [who, workspaceId, itemId, kind] = parsed.data;
    if (who !== subject || kind !== 'note' || !admits(scope)) return;
    const body = await store.readBody(workspaceId, itemId);
    if (
      !body ||
      body.item.locked ||
      !body.item.canPersistBody ||
      !body.item.canWrite ||
      body.item.lifecycleState !== 'active'
    )
      return;
    const docId = body.docId ?? body.item.bodyDocId;
    // A missing mirror body for an existing item is not proof the user's draft belongs to it.
    if (
      docId === null &&
      !(await store.listOutbox(workspaceId)).some(
        (op) => (op.kind === 'create' || op.kind === 'daily-note') && op.itemId === itemId,
      )
    )
      return;
    let queued = Y.mergeUpdates([
      ...(body.confirmedUpdate ? [body.confirmedUpdate] : []),
      ...body.pending.map((row) => row.update),
    ]);
    for (const record of await journal.read(scope)) {
      if (record.scope !== scope || (record.docId ?? null) !== docId) continue;
      // Missing Yjs dependencies need their original base before they can be published.
      if (covered(queued, record.update) !== false) continue;
      if (signal.aborted || !admits(scope)) break;
      // A concurrent pass may recover the same journal revision before this enqueue finishes.
      const writer = record.id.slice(scope.length + 1);
      let update = record.update;
      let clientId = `draft:${itemId}:${writer}:${String(record.revision)}`;
      if (update.byteLength > BODY_SYNC_LIMITS.updateBytes) {
        // A journal revision accumulates the whole writing session. The mirror can already have
        // megabytes of earlier edits and need only the last keystroke. Key this smaller payload
        // separately since the missing bytes can differ on a later attempt.
        update = Y.diffUpdate(update, Y.encodeStateVectorFromUpdate(queued));
        clientId = crypto.randomUUID();
      }
      await store.enqueueBodyUpdate(workspaceId, itemId, { clientId, update }, docId);
      queued = Y.mergeUpdates([queued, record.update]);
    }
  }
  let complete = true;
  for (const scope of await journal.scopes(subject)) {
    if (signal.aborted) break;
    try {
      await restoreScope(scope);
    } catch {
      // Preserve unreadable or oversized drafts for recovery while other notes still sync.
      complete = false;
    }
  }
  return complete;
}

/**
 * Clears the draft-journal entries a sync pass has since confirmed on the server. The journal keeps
 * every offline keystroke so a reopened note can replay it; once the mirror's confirmed state holds
 * an entry's edits, replaying it again is only a duplicate. An entry with anything newer stays, and
 * the journal's own revision check keeps a later edit from another tab.
 */
export async function acknowledgeMirroredDrafts(
  store: Pick<SqliteMirrorStore, 'readBody'>,
  subject: string,
  journal: DraftJournalAccess = browserJournal,
): Promise<void> {
  for (const scope of await journal.scopes(subject)) {
    const parsed = scopeSchema.safeParse(JSON.parse(scope));
    if (!parsed.success) continue;
    const [who, workspaceId, localId, kind] = parsed.data;
    if (who !== subject || kind !== 'note') continue;
    const body = await store.readBody(workspaceId, localId);
    const confirmed = body?.confirmedUpdate;
    if (body === null || body.item.locked || body.docId === null || !confirmed) continue;
    const done = (await journal.read(scope)).filter(
      (record) =>
        (record.docId === undefined || record.docId === body.docId) &&
        covered(confirmed, record.update),
    );
    if (done.length > 0) await journal.acknowledge(done);
  }
}
