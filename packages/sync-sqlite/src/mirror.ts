import {
  BODY_SYNC_LIMITS,
  MirrorAccessRevokedError,
  bodySyncFailureSchema,
  bodySyncSuccessSchema,
  mirrorScopeSchema,
  nativeChangesPageSchema,
  nativeItemSnapshotSchema,
  nativeReconcilePageSchema,
  nativeReplayResultSchema,
  nativeSnapshotPageSchema,
  outboxOperationSchema,
  type BodySyncFailure,
  type BodySyncSuccess,
  type LiveBodySyncSuccess,
  type MirrorBody,
  type MirrorCheckpoint,
  type MirrorConflict,
  type MirrorItem,
  type MirrorScope,
  type MirrorStore,
  type NativeChangesPage,
  type NativeReconcilePage,
  type NativeReplayResult,
  type NativeSnapshotPage,
  type OutboxOperation,
  type PendingBodyUpdate,
  type WorkspaceLease,
} from '@nix/sync-core/mirror';
import { toByteArray } from '@nix/sync-core/base64';
import * as Y from 'yjs';
import { z } from 'zod';
import type { SqliteConnection, SqliteDriver, SqliteTransaction } from './driver.js';

const textRows = z.array(z.object({ value: z.string() }));
const itemRows = z.array(z.object({ snapshot: z.string() }));
const blob = z.union([z.instanceof(ArrayBuffer), z.instanceof(Uint8Array)]);
const bodyRows = z.array(
  z.object({
    doc_id: z.string(),
    confirmed_update: blob,
    schema_version: z.number().int().positive(),
    head_seq: z.string().nullable(),
  }),
);
const pendingRows = z.array(z.object({ client_id: z.string(), update_blob: blob }));
const checkpointRows = z.array(
  z.object({
    cursor: z.string().nullable(),
    boundary: z.string().nullable(),
    next_cursor: z.string().nullable(),
    sealed: z.union([z.literal(0), z.literal(1)]),
  }),
);
const workspaceListSchema = z.array(z.object({ id: z.uuid(), name: z.string() }));

const schema = [
  'CREATE TABLE IF NOT EXISTS mirror_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS mirror_workspace (id TEXT PRIMARY KEY, name TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS mirror_checkpoint (workspace_id TEXT PRIMARY KEY, cursor TEXT, boundary TEXT, next_cursor TEXT, sealed INTEGER NOT NULL DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS mirror_lease (workspace_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, expires_at REAL NOT NULL)',
  'CREATE TABLE IF NOT EXISTS mirror_item (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, parent_id TEXT, title TEXT NOT NULL, snapshot TEXT NOT NULL, expires_at REAL, local INTEGER NOT NULL DEFAULT 0)',
  'CREATE INDEX IF NOT EXISTS mirror_item_workspace ON mirror_item (workspace_id, id)',
  'CREATE INDEX IF NOT EXISTS mirror_item_parent ON mirror_item (parent_id)',
  'CREATE INDEX IF NOT EXISTS mirror_item_expiry ON mirror_item (expires_at)',
  'CREATE TABLE IF NOT EXISTS mirror_stage (workspace_id TEXT NOT NULL, id TEXT NOT NULL, snapshot TEXT NOT NULL, PRIMARY KEY(workspace_id, id))',
  'CREATE TABLE IF NOT EXISTS mirror_body (item_id TEXT PRIMARY KEY REFERENCES mirror_item(id) ON DELETE CASCADE ON UPDATE CASCADE, doc_id TEXT NOT NULL, confirmed_update BLOB NOT NULL, state_vector BLOB NOT NULL, head_seq TEXT, schema_version INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS mirror_body_request (item_id TEXT PRIMARY KEY REFERENCES mirror_item(id) ON DELETE CASCADE ON UPDATE CASCADE)',
  'CREATE TABLE IF NOT EXISTS mirror_pending (seq INTEGER PRIMARY KEY AUTOINCREMENT, item_id TEXT NOT NULL REFERENCES mirror_item(id) ON DELETE CASCADE ON UPDATE CASCADE, doc_id TEXT, client_id TEXT NOT NULL UNIQUE, update_blob BLOB NOT NULL)',
  // Pending updates are read per item in sequence order, and body candidates ask whether an item has any.
  'CREATE INDEX IF NOT EXISTS mirror_pending_item ON mirror_pending (item_id, seq)',
  'CREATE TABLE IF NOT EXISTS mirror_outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, operation_id TEXT NOT NULL UNIQUE, workspace_id TEXT NOT NULL, item_id TEXT NOT NULL REFERENCES mirror_item(id) ON DELETE CASCADE ON UPDATE CASCADE, operation_json TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS mirror_outbox_item ON mirror_outbox (workspace_id,item_id)',
  'CREATE TABLE IF NOT EXISTS mirror_conflict (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, item_id TEXT NOT NULL REFERENCES mirror_item(id) ON DELETE CASCADE ON UPDATE CASCADE, kind TEXT NOT NULL, code TEXT NOT NULL, operation_json TEXT, created_at TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS mirror_conflict_recovery (conflict_id TEXT PRIMARY KEY REFERENCES mirror_conflict(id) ON DELETE CASCADE, update_blob BLOB NOT NULL)',
  'CREATE TABLE IF NOT EXISTS mirror_alias (local_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, server_id TEXT NOT NULL REFERENCES mirror_item(id) ON DELETE CASCADE ON UPDATE CASCADE)',
  'CREATE TABLE IF NOT EXISTS mirror_setting (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  'CREATE VIRTUAL TABLE IF NOT EXISTS mirror_search USING fts5(item_id UNINDEXED, title, body_text)',
  'CREATE TRIGGER IF NOT EXISTS mirror_item_deleted AFTER DELETE ON mirror_item BEGIN DELETE FROM mirror_search WHERE item_id=old.id; END',
];

function parseItem(value: string): MirrorItem {
  const decoded: unknown = JSON.parse(value);
  return nativeItemSnapshotSchema.parse(decoded);
}

function parseOperation(value: string): OutboxOperation {
  const decoded: unknown = JSON.parse(value);
  return outboxOperationSchema.parse(decoded);
}

function assertWorkspace(item: MirrorItem, workspaceId: string): void {
  if (item.workspaceId !== workspaceId) throw new Error('Mirror page belongs to another workspace');
}

async function rawItem(
  tx: SqliteTransaction,
  workspaceId: string,
  itemId: string,
): Promise<MirrorItem | null> {
  const rows = itemRows.parse(
    await tx.execute('SELECT snapshot FROM mirror_item WHERE workspace_id=? AND id=?', [
      workspaceId,
      itemId,
    ]),
  );
  const row = rows[0];
  return row ? parseItem(row.snapshot) : null;
}

/** An open editor and its draft journal may still name a note by its original offline ID. */
async function editorItem(
  tx: SqliteTransaction,
  workspaceId: string,
  itemId: string,
): Promise<MirrorItem | null> {
  const row = itemRows.parse(
    await tx.execute(
      `SELECT snapshot FROM mirror_item WHERE workspace_id=? AND id=coalesce((SELECT server_id FROM mirror_alias WHERE workspace_id=? AND local_id=?),?) AND ${notGhost('mirror_item')}`,
      [workspaceId, workspaceId, itemId, itemId],
    ),
  )[0];
  return row ? parseItem(row.snapshot) : null;
}

async function purgeItem(
  tx: SqliteTransaction,
  workspaceId: string,
  itemId: string,
): Promise<void> {
  await tx.execute(
    'WITH RECURSIVE removed(id) AS (SELECT id FROM mirror_item WHERE workspace_id=? AND id=? UNION SELECT item.id FROM mirror_item item JOIN removed ON item.parent_id=removed.id WHERE item.workspace_id=?) DELETE FROM mirror_item WHERE id IN (SELECT id FROM removed)',
    [workspaceId, itemId, workspaceId],
  );
}

/**
 * SQL that hides a local-only item whose create the server refused: its conflict keeps the
 * recovery data, but the item must stop showing in the tree.
 */
const notGhost = (alias: string): string =>
  `(${alias}.local=0 OR NOT EXISTS (SELECT 1 FROM mirror_conflict WHERE mirror_conflict.item_id=${alias}.id))`;

async function purgeBody(tx: SqliteTransaction, itemId: string): Promise<void> {
  await tx.execute('DELETE FROM mirror_body WHERE item_id=?', [itemId]);
  await tx.execute('DELETE FROM mirror_pending WHERE item_id=?', [itemId]);
  await tx.execute('DELETE FROM mirror_body_request WHERE item_id=?', [itemId]);
  await tx.execute("DELETE FROM mirror_conflict WHERE item_id=? AND kind='body'", [itemId]);
  await tx.execute("UPDATE mirror_search SET body_text='' WHERE item_id=?", [itemId]);
}

function changedTitle(operation: OutboxOperation): string | undefined {
  if (operation.kind === 'rename') return operation.payload.title;
  if (operation.kind !== 'properties' || !Object.hasOwn(operation.payload.changes, 'title'))
    return undefined;
  const value = operation.payload.changes.title;
  return typeof value === 'string' ? value : '';
}

/** A bare display title keeps the uploaded file's extension, as in Core's FileNaming. */
function renamedFile(file: MirrorItem['file'], title: string): MirrorItem['file'] {
  const trimmed = title.trim();
  if (file === null || trimmed === '') return file;
  const extension = /\.[^./]+$/u.exec(file.fileName)?.[0] ?? '';
  const fileName = trimmed.toLowerCase().endsWith(extension.toLowerCase())
    ? trimmed
    : trimmed + extension;
  return { ...file, fileName };
}

async function projectedTitle(tx: SqliteTransaction, item: MirrorItem): Promise<string> {
  const row = textRows.parse(
    await tx.execute(
      "SELECT operation_json AS value FROM mirror_outbox WHERE workspace_id=? AND item_id=? AND (json_extract(operation_json,'$.kind')='rename' OR json_type(operation_json,'$.payload.changes.title') IS NOT NULL) ORDER BY seq DESC LIMIT 1",
      [item.workspaceId, item.id],
    ),
  )[0];
  return row ? (changedTitle(parseOperation(row.value)) ?? item.title) : item.title;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A queued protection, views or schema write, shown on the item as Core will once it replays. */
function projectRequest(
  item: MirrorItem,
  operation: Extract<OutboxOperation, { kind: 'request' }>,
): MirrorItem {
  const { method, path, body } = operation.payload;
  const part = /\/(protection|views|schema)$/.exec(path)?.[1];
  if (method !== 'PUT' || part === undefined || !isRecord(body)) return item;
  if (part === 'protection')
    return {
      ...item,
      noDelete: typeof body.noDelete === 'boolean' ? body.noDelete : item.noDelete,
      noChildren: typeof body.noChildren === 'boolean' ? body.noChildren : item.noChildren,
    };
  if (part === 'views')
    return {
      ...item,
      // The version is Core's to compute, so a further edit waits for the sync.
      viewsVersion: null,
      views: {
        ...(item.views ?? {}),
        views: body.views,
        default: body.default,
        ...(typeof body.hideDocument === 'boolean' ? { hideDocument: body.hideDocument } : {}),
      },
    };
  return { ...item, schema: { properties: body.properties, inherit: body.inherit } };
}

async function queuedOperations(
  tx: SqliteTransaction,
  workspaceId: string,
): Promise<OutboxOperation[]> {
  return textRows
    .parse(
      await tx.execute(
        'SELECT operation_json AS value FROM mirror_outbox WHERE workspace_id=? ORDER BY seq',
        [workspaceId],
      ),
    )
    .map((row) => parseOperation(row.value));
}

/** Core assigns the durable sibling sequences. Until replay, project queue order onto the
 * affected sibling lists, keeping the same order for single-item, search and full-tree reads. */
async function projectTree(
  tx: SqliteTransaction,
  workspaceId: string,
  operations: OutboxOperation[],
  validateChange = false,
) {
  // Reordering needs only the items being placed and their destination siblings. In particular,
  // typing into a new note in a large workspace must not carry every item's tree row over WebKit.
  const places = operations.filter(
    (op) => op.kind === 'move' || op.kind === 'create' || op.kind === 'daily-note',
  );
  const destinations = new Set(
    places.map((op) => (op.kind === 'daily-note' ? null : op.payload.parentId)),
  );
  const placedIds = places.map((op) => op.itemId);
  const archivedIds = operations.filter((op) => op.kind === 'archive').map((op) => op.itemId);
  // A subtree can have moved into a trashed branch, or out of it. Walk the original descendants
  // of each changed branch in SQL, then decide final visibility from the queued moves below.
  const branches = archivedIds.length === 0 ? [] : [...archivedIds, ...placedIds];
  const restriction = validateChange
    ? ''
    : `AND (id IN (SELECT value FROM json_each(?))
    OR parent_id IN (SELECT value FROM json_each(?)) OR (parent_id IS NULL AND ?=1)
    OR id IN (WITH RECURSIVE branch(id) AS (
       SELECT value FROM json_each(?) UNION
       SELECT child.id FROM mirror_item child JOIN branch ON child.parent_id=branch.id
       WHERE child.workspace_id=?) SELECT id FROM branch))`;
  const rows = z
    .array(
      z.object({
        id: z.string(),
        parent_id: z.string().nullable(),
        lifecycle: z.string(),
        noDelete: z.number(),
      }),
    )
    .parse(
      await tx.execute(
        `SELECT id,parent_id,json_extract(snapshot,'$.lifecycleState') AS lifecycle,
                json_extract(snapshot,'$.noDelete') AS noDelete FROM mirror_item
         WHERE workspace_id=? ${restriction} ORDER BY CAST(json_extract(snapshot,'$.seq') AS INTEGER),id`,
        validateChange
          ? [workspaceId]
          : [
              workspaceId,
              JSON.stringify(placedIds),
              JSON.stringify([...destinations]),
              destinations.has(null) ? 1 : 0,
              JSON.stringify(branches),
              workspaceId,
            ],
      ),
    );
  const parents = new Map<string, string | null>();
  const children = new Map<string | null, string[]>();
  const deleted = new Set<string>();
  const protectedIds = new Set<string>();
  function siblings(parentId: string | null): string[] {
    let list = children.get(parentId);
    if (list === undefined) {
      list = [];
      children.set(parentId, list);
    }
    return list;
  }
  for (const row of rows) {
    parents.set(row.id, row.parent_id);
    siblings(row.parent_id).push(row.id);
    if (row.lifecycle !== 'active') deleted.add(row.id);
    if (row.noDelete) protectedIds.add(row.id);
  }
  const reordered = new Set<string | null>();
  for (const op of operations) {
    if (op.kind === 'archive') deleted.add(op.itemId);
    if (
      op.kind === 'request' &&
      op.payload.method === 'PUT' &&
      op.payload.path.endsWith('/protection') &&
      isRecord(op.payload.body)
    ) {
      if (op.payload.body.noDelete === true) protectedIds.add(op.itemId);
      if (op.payload.body.noDelete === false) protectedIds.delete(op.itemId);
    }
    if (op.kind !== 'move' && op.kind !== 'create' && op.kind !== 'daily-note') continue;
    const from = parents.get(op.itemId);
    if (from === undefined) continue;
    const previous = siblings(from);
    previous.splice(previous.indexOf(op.itemId), 1);
    const to = op.kind === 'daily-note' ? null : op.payload.parentId;
    const dest = siblings(to);
    // Core appends a creation. Moving with no anchor puts the item first.
    const after = op.kind === 'move' ? (op.payload.afterId ?? null) : null;
    let at = dest.length;
    if (op.kind === 'move') at = after === null ? 0 : dest.indexOf(after) + 1;
    dest.splice(at, 0, op.itemId);
    parents.set(op.itemId, to);
    reordered.add(to);
  }
  const sequence = new Map<string, number>();
  for (const parent of reordered)
    siblings(parent).forEach((id, index) => sequence.set(id, index + 1));
  const hidden = new Set<string>();
  const pending = [...deleted];
  while (pending.length > 0) {
    const parent = pending.pop();
    if (parent === undefined) break;
    for (const child of children.get(parent) ?? []) {
      if (!hidden.has(child)) {
        hidden.add(child);
        pending.push(child);
      }
    }
  }
  return { parents, sequence, hidden, deleted, protectedIds, children };
}

async function projectItems(
  tx: SqliteTransaction,
  workspaceId: string,
  items: MirrorItem[],
): Promise<MirrorItem[]> {
  const operations = await queuedOperations(tx, workspaceId);
  const tree = operations.some((op) =>
    ['archive', 'move', 'create', 'daily-note'].includes(op.kind),
  )
    ? await projectTree(tx, workspaceId, operations)
    : null;
  const byItem = new Map<string, OutboxOperation[]>();
  for (const operation of operations) {
    const group = byItem.get(operation.itemId) ?? [];
    group.push(operation);
    byItem.set(operation.itemId, group);
  }
  return items
    .filter((item) => !tree?.hidden.has(item.id))
    .map((item) => {
      const seq = tree?.sequence.get(item.id);
      let current = seq === undefined ? item : { ...item, seq };
      for (const operation of byItem.get(item.id) ?? []) {
        switch (operation.kind) {
          case 'daily-note':
          case 'create':
            current = { ...current, properties: { ...current.properties, title: current.title } };
            break;
          case 'request':
            current = projectRequest(current, operation);
            break;
          case 'rename':
            current = {
              ...current,
              title: operation.payload.title,
              properties: { ...current.properties, title: operation.payload.title },
              file: renamedFile(current.file, operation.payload.title),
            };
            break;
          case 'move':
            current = { ...current, parentId: operation.payload.parentId };
            break;
          case 'archive':
            current = { ...current, lifecycleState: 'deleted' };
            break;
          case 'properties': {
            const properties = { ...current.properties };
            for (const [key, value] of Object.entries(operation.payload.changes)) {
              if (value === null) Reflect.deleteProperty(properties, key);
              else properties[key] = value;
            }
            current = {
              ...current,
              title: changedTitle(operation) ?? current.title,
              properties,
            };
            break;
          }
        }
      }
      return current;
    });
}

async function activeItem(
  tx: SqliteTransaction,
  workspaceId: string,
  id: string,
): Promise<MirrorItem | undefined> {
  const raw = await rawItem(tx, workspaceId, id);
  if (!raw) return undefined;
  const [item] = await projectItems(tx, workspaceId, [raw]);
  return item?.lifecycleState === 'active' ? item : undefined;
}

async function upsertItem(tx: SqliteTransaction, item: MirrorItem, local: boolean): Promise<void> {
  await tx.execute(
    'INSERT INTO mirror_item(id, workspace_id, parent_id, title, snapshot, expires_at, local) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET workspace_id=excluded.workspace_id, parent_id=excluded.parent_id, title=excluded.title, snapshot=excluded.snapshot, expires_at=excluded.expires_at, local=excluded.local',
    [
      item.id,
      item.workspaceId,
      item.parentId,
      item.title,
      JSON.stringify(item),
      item.metadataExpiresAt === null ? null : Date.parse(item.metadataExpiresAt),
      local ? 1 : 0,
    ],
  );
}

const heldRows = z.array(
  z.object({ id: z.string(), snapshot: z.string(), local: z.number(), stale: z.number() }),
);

/**
 * Saves a page of server items with one read for the page, not several statements per item (each
 * is a round trip to the shell's store). An item the mirror already holds unchanged, with no body
 * rows its snapshot would purge, is skipped; one it has never held has nothing to reconcile.
 */
async function saveItems(tx: SqliteTransaction, items: readonly MirrorItem[]): Promise<void> {
  if (items.length === 0) return;
  const persist = "json_extract(item.snapshot,'$.canPersistBody')=1";
  const doc = "json_extract(item.snapshot,'$.bodyDocId')";
  const held = new Map(
    heldRows
      .parse(
        await tx.execute(
          `SELECT item.id, item.snapshot, item.local, (EXISTS(SELECT 1 FROM mirror_body body WHERE body.item_id=item.id AND (NOT ${persist} OR body.doc_id IS NOT ${doc})) OR EXISTS(SELECT 1 FROM mirror_pending pending WHERE pending.item_id=item.id AND (NOT ${persist} OR pending.doc_id IS NOT ${doc}))) AS stale FROM mirror_item item WHERE item.id IN (SELECT value FROM json_each(?))`,
          [JSON.stringify(items.map((item) => item.id))],
        ),
      )
      .map((row) => [row.id, row]),
  );
  for (const item of items) {
    const row = held.get(item.id);
    if (row === undefined) {
      await upsertItem(tx, item, false);
      await tx.execute('INSERT INTO mirror_search(item_id,title,body_text) VALUES(?,?,?)', [
        item.id,
        item.title,
        '',
      ]);
    } else if (row.local !== 0 || row.stale !== 0 || row.snapshot !== JSON.stringify(item)) {
      await saveItem(tx, item);
    }
  }
}

async function saveItem(tx: SqliteTransaction, item: MirrorItem, local = false): Promise<void> {
  if (item.canPersistBody) {
    const old = bodyRows.parse(
      await tx.execute(
        'SELECT doc_id,confirmed_update,schema_version,head_seq FROM mirror_body WHERE item_id=?',
        [item.id],
      ),
    )[0];
    const changedPending = pendingRows.parse(
      await tx.execute(
        'SELECT client_id,update_blob FROM mirror_pending WHERE item_id=? AND doc_id IS NOT NULL AND (? IS NULL OR doc_id<>?) ORDER BY seq',
        [item.id, item.bodyDocId, item.bodyDocId],
      ),
    );
    if (changedPending.length > 0) {
      const recovery = Y.mergeUpdates([
        ...(old ? [new Uint8Array(old.confirmed_update)] : []),
        ...changedPending.map((pending) => new Uint8Array(pending.update_blob)),
      ]);
      const conflictId = `body:${item.id}`;
      await tx.execute(
        "INSERT INTO mirror_conflict(id,workspace_id,item_id,kind,code,operation_json,created_at) VALUES(?,?,?,'body','document_changed',NULL,?) ON CONFLICT(id) DO UPDATE SET code=excluded.code",
        [conflictId, item.workspaceId, item.id, new Date().toISOString()],
      );
      await tx.execute(
        'INSERT INTO mirror_conflict_recovery(conflict_id,update_blob) VALUES(?,?) ON CONFLICT(conflict_id) DO UPDATE SET update_blob=excluded.update_blob',
        [conflictId, recovery],
      );
    }
  }
  await upsertItem(tx, item, local);
  if (!item.canPersistBody) {
    await purgeBody(tx, item.id);
  } else if (item.bodyDocId === null) {
    await tx.execute('DELETE FROM mirror_body WHERE item_id=?', [item.id]);
    await tx.execute('DELETE FROM mirror_pending WHERE item_id=? AND doc_id IS NOT NULL', [
      item.id,
    ]);
    await tx.execute("UPDATE mirror_search SET body_text='' WHERE item_id=?", [item.id]);
  } else {
    await tx.execute('DELETE FROM mirror_body WHERE item_id=? AND doc_id<>?', [
      item.id,
      item.bodyDocId,
    ]);
    await tx.execute('DELETE FROM mirror_pending WHERE item_id=? AND doc_id<>?', [
      item.id,
      item.bodyDocId,
    ]);
    await tx.execute(
      "UPDATE mirror_search SET body_text='' WHERE item_id=? AND NOT EXISTS (SELECT 1 FROM mirror_body WHERE item_id=?)",
      [item.id, item.id],
    );
  }
  const existing = z
    .array(z.object({ body_text: z.string() }))
    .parse(await tx.execute('SELECT body_text FROM mirror_search WHERE item_id=?', [item.id]));
  await tx.execute('DELETE FROM mirror_search WHERE item_id=?', [item.id]);
  await tx.execute('INSERT INTO mirror_search(item_id,title,body_text) VALUES(?,?,?)', [
    item.id,
    await projectedTitle(tx, item),
    existing[0]?.body_text ?? '',
  ]);
}

async function bodyForItem(tx: SqliteTransaction, item: MirrorItem): Promise<MirrorBody> {
  if (!item.canPersistBody)
    return {
      item,
      docId: null,
      schemaVersion: null,
      headSeq: null,
      confirmedUpdate: null,
      pending: [],
    };
  const bodies = bodyRows.parse(
    await tx.execute(
      'SELECT doc_id, confirmed_update,schema_version,head_seq FROM mirror_body WHERE item_id=?',
      [item.id],
    ),
  );
  const body = bodies[0];
  const pending = pendingRows.parse(
    await tx.execute(
      'SELECT client_id, update_blob FROM mirror_pending WHERE item_id=? ORDER BY seq',
      [item.id],
    ),
  );
  return {
    item,
    docId: body?.doc_id ?? item.bodyDocId,
    schemaVersion: body?.schema_version ?? null,
    headSeq: body?.head_seq ?? null,
    confirmedUpdate: body ? new Uint8Array(body.confirmed_update) : null,
    pending: pending.map((row) => ({
      clientId: row.client_id,
      update: new Uint8Array(row.update_blob),
    })),
  };
}

async function refreshBodySearch(tx: SqliteTransaction, item: MirrorItem): Promise<void> {
  const body = await bodyForItem(tx, item);
  const doc = new Y.Doc();
  try {
    if (body.confirmedUpdate) Y.applyUpdate(doc, body.confirmedUpdate);
    for (const pending of body.pending) Y.applyUpdate(doc, pending.update);
    const text = [
      z.string().parse(doc.getXmlFragment('default').toJSON()),
      doc.getText('content').toJSON(),
    ]
      .join(' ')
      .replace(/<[^>]*>/g, ' ');
    await tx.execute('UPDATE mirror_search SET body_text=? WHERE item_id=?', [text, item.id]);
  } finally {
    doc.destroy();
  }
}

function remapOperation(
  operation: OutboxOperation,
  localId: string,
  serverId: string,
  revision: string | null,
): OutboxOperation {
  const itemId = operation.itemId === localId ? serverId : operation.itemId;
  switch (operation.kind) {
    case 'daily-note':
    case 'request':
      return { ...operation, itemId };
    case 'create':
      return {
        ...operation,
        itemId,
        payload: {
          ...operation.payload,
          parentId: operation.payload.parentId === localId ? serverId : operation.payload.parentId,
        },
      };
    case 'move':
      return {
        ...operation,
        itemId,
        expectedRevision:
          itemId === serverId && revision !== null ? revision : operation.expectedRevision,
        payload: {
          ...operation.payload,
          parentId: operation.payload.parentId === localId ? serverId : operation.payload.parentId,
          ...(operation.payload.afterId === localId ? { afterId: serverId } : {}),
        },
      };
    case 'rename':
    case 'archive':
    case 'properties':
      return {
        ...operation,
        itemId,
        expectedRevision:
          itemId === serverId && revision !== null ? revision : operation.expectedRevision,
      };
  }
}

export interface OpenSqliteMirrorOptions {
  driver: SqliteDriver;
  scope: MirrorScope;
  protectFiles?: () => Promise<void>;
}

export class SqliteMirrorStore implements MirrorStore {
  private tail: Promise<void> = Promise.resolve();
  private sealed = false;
  private closed = false;
  private deleted = false;
  private readonly listeners = new Set<() => void>();
  private readonly disabledWorkspaces = new Set<string>();
  private readonly sealedWorkspaces = new Set<string>();

  private constructor(
    readonly scope: MirrorScope,
    private readonly database: SqliteConnection,
    private readonly protectFiles: (() => Promise<void>) | undefined,
  ) {}

  static async open({
    driver,
    scope: input,
    protectFiles,
  }: OpenSqliteMirrorOptions): Promise<SqliteMirrorStore> {
    const scope = mirrorScopeSchema.parse(input);
    const database = driver.open();
    const store = new SqliteMirrorStore(scope, database, protectFiles);
    try {
      await database.execute('PRAGMA foreign_keys=ON');
      await database.execute('PRAGMA journal_mode=WAL');
      await database.execute('PRAGMA synchronous=FULL');
      await database.execute('PRAGMA secure_delete=ON');
      await store.transact(
        async (tx) => {
          for (const statement of schema) await tx.execute(statement);
          await tx.execute(
            "INSERT INTO mirror_search(mirror_search,rank) VALUES('secure-delete',1)",
          );
          const account = JSON.stringify([scope.serverOrigin, scope.tenantId, scope.principalId]);
          const existing = textRows.parse(
            await tx.execute("SELECT value FROM mirror_meta WHERE key='account'"),
          );
          if (existing[0] && existing[0].value !== account)
            throw new Error('SQLite database belongs to another account');
          await tx.execute(
            "INSERT INTO mirror_meta(key,value) VALUES('account',?) ON CONFLICT(key) DO NOTHING",
            [account],
          );
          await tx.execute(
            "INSERT INTO mirror_meta(key,value) VALUES('schema','1') ON CONFLICT(key) DO NOTHING",
          );
          // Earlier clients indexed renames but missed title changes made through property cells.
          // Leave already-correct rows untouched, including after opening the same copy again.
          await tx.execute(`
            WITH titles AS (
              SELECT item_id, row_number() OVER (PARTITION BY item_id ORDER BY seq DESC) AS latest,
                CASE WHEN json_extract(operation_json,'$.kind')='rename'
                  THEN json_extract(operation_json,'$.payload.title')
                  WHEN json_type(operation_json,'$.payload.changes.title')='text'
                  THEN json_extract(operation_json,'$.payload.changes.title') ELSE '' END AS value
              FROM mirror_outbox
              WHERE json_extract(operation_json,'$.kind')='rename'
                OR json_type(operation_json,'$.payload.changes.title') IS NOT NULL
            )
            UPDATE mirror_search SET title=titles.value FROM titles
            WHERE titles.latest=1 AND titles.item_id=mirror_search.item_id AND mirror_search.title<>titles.value
          `);
          const disabled = textRows.parse(
            await tx.execute(
              "SELECT key AS value FROM mirror_setting WHERE key LIKE 'mirrorOff:%' AND value='true'",
            ),
          );
          for (const setting of disabled)
            store.disabledWorkspaces.add(setting.value.slice('mirrorOff:'.length));
          const sealed = textRows.parse(
            await tx.execute('SELECT workspace_id AS value FROM mirror_checkpoint WHERE sealed=1'),
          );
          for (const workspace of sealed) store.sealedWorkspaces.add(workspace.value);
        },
        true,
        false,
      );
      return store;
    } catch (error) {
      database.close();
      throw error;
    }
  }

  private async transact<T>(
    work: (tx: SqliteTransaction) => Promise<T>,
    changed = false,
    expire = true,
  ): Promise<T> {
    const task = this.tail.then(async () => {
      this.assertAccountAdmission();
      const result = await this.database.transaction(async (tx) => {
        if (this.sealed) throw new MirrorAccessRevokedError();
        let expiredRows = false;
        if (expire) {
          // RETURNING, so this is one round trip to the shell's store on every transaction, not
          // two (the delete, then a count of what it removed).
          expiredRows =
            (
              await tx.execute(
                'WITH RECURSIVE expired(id) AS (SELECT id FROM mirror_item WHERE expires_at<=? UNION SELECT item.id FROM mirror_item item JOIN expired ON item.parent_id=expired.id) DELETE FROM mirror_item WHERE id IN (SELECT id FROM expired) RETURNING id',
                [Date.now()],
              )
            ).length > 0;
        }
        const value = await work(tx);
        this.assertAccountAdmission();
        return { value, expiredRows };
      });
      try {
        await this.protectFiles?.();
      } catch (error) {
        this.sealed = true;
        throw error;
      }
      this.assertAccountAdmission();
      return result;
    });
    this.tail = task.then(
      () => undefined,
      () => undefined,
    );
    const result = await task;
    if (changed || result.expiredRows) this.notify();
    return result.value;
  }

  private notify(): void {
    for (const listener of this.listeners) queueMicrotask(listener);
  }

  private assertAccountAdmission(): void {
    if (this.sealed) throw new MirrorAccessRevokedError();
  }

  private async forWorkspace<T>(
    workspaceId: string,
    work: (tx: SqliteTransaction) => Promise<T>,
    changed = false,
  ): Promise<T> {
    const admitted = () => {
      if (this.disabledWorkspaces.has(workspaceId)) throw new MirrorAccessRevokedError('workspace');
    };
    admitted();
    const result = await this.transact(async (tx) => {
      admitted();
      const value = await work(tx);
      admitted();
      return value;
    }, changed);
    admitted();
    return result;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  acquireLease(lease: WorkspaceLease): Promise<boolean> {
    return this.forWorkspace(lease.workspaceId, async (tx) => {
      await tx.execute(
        'INSERT INTO mirror_lease(workspace_id,owner_id,expires_at) VALUES(?,?,?) ON CONFLICT(workspace_id) DO UPDATE SET owner_id=excluded.owner_id, expires_at=excluded.expires_at WHERE mirror_lease.expires_at<=? OR mirror_lease.owner_id=?',
        [lease.workspaceId, lease.ownerId, lease.expiresAtMs, lease.nowMs, lease.ownerId],
      );
      const rows = textRows.parse(
        await tx.execute('SELECT owner_id AS value FROM mirror_lease WHERE workspace_id=?', [
          lease.workspaceId,
        ]),
      );
      return rows[0]?.value === lease.ownerId;
    });
  }

  renewLease(lease: WorkspaceLease): Promise<boolean> {
    return this.forWorkspace(lease.workspaceId, async (tx) => {
      await tx.execute(
        'UPDATE mirror_lease SET expires_at=? WHERE workspace_id=? AND owner_id=? AND expires_at>?',
        [lease.expiresAtMs, lease.workspaceId, lease.ownerId, lease.nowMs],
      );
      const rows = z
        .tuple([z.object({ count: z.number() })])
        .parse(await tx.execute('SELECT changes() AS count'));
      return rows[0].count === 1;
    });
  }

  async releaseLease(workspaceId: string, ownerId: string): Promise<void> {
    await this.transact(async (tx) => {
      await tx.execute('DELETE FROM mirror_lease WHERE workspace_id=? AND owner_id=?', [
        workspaceId,
        ownerId,
      ]);
    });
  }

  getCheckpoint(workspaceId: string): Promise<MirrorCheckpoint> {
    return this.forWorkspace(workspaceId, async (tx) => {
      const row = checkpointRows.parse(
        await tx.execute(
          'SELECT cursor,boundary,next_cursor,sealed FROM mirror_checkpoint WHERE workspace_id=?',
          [workspaceId],
        ),
      )[0];
      return {
        cursor: row?.cursor ?? null,
        sealed: row?.sealed === 1,
        snapshot:
          row?.boundary && row.next_cursor
            ? { boundary: row.boundary, nextCursor: row.next_cursor }
            : null,
      };
    });
  }

  async sealWorkspace(workspaceId: string): Promise<void> {
    this.sealedWorkspaces.add(workspaceId);
    await this.forWorkspace(
      workspaceId,
      async (tx) => {
        await tx.execute(
          'INSERT INTO mirror_checkpoint(workspace_id,sealed) VALUES(?,1) ON CONFLICT(workspace_id) DO UPDATE SET sealed=1',
          [workspaceId],
        );
      },
      true,
    );
  }

  async unsealWorkspace(workspaceId: string): Promise<void> {
    await this.forWorkspace(workspaceId, async (tx) => {
      const progress = checkpointRows.parse(
        await tx.execute(
          'SELECT cursor,boundary,next_cursor,sealed FROM mirror_checkpoint WHERE workspace_id=?',
          [workspaceId],
        ),
      )[0];
      if (progress?.cursor == null || progress.boundary !== null)
        throw new Error('Cannot unseal an incomplete workspace snapshot');
      await tx.execute('UPDATE mirror_checkpoint SET sealed=0 WHERE workspace_id=?', [workspaceId]);
    });
    this.sealedWorkspaces.delete(workspaceId);
    this.notify();
  }

  async applySnapshotPage(
    workspaceId: string,
    input: NativeSnapshotPage,
    reset: boolean,
  ): Promise<void> {
    const page = nativeSnapshotPageSchema.parse(input);
    for (const item of page.items) assertWorkspace(item, workspaceId);
    await this.forWorkspace(
      workspaceId,
      async (tx) => {
        if (reset || page.resync) {
          await tx.execute('DELETE FROM mirror_stage WHERE workspace_id=?', [workspaceId]);
          await tx.execute(
            'INSERT INTO mirror_checkpoint(workspace_id) VALUES(?) ON CONFLICT(workspace_id) DO UPDATE SET boundary=NULL,next_cursor=NULL',
            [workspaceId],
          );
        }
        if (page.resync) return;
        const checkpoint = checkpointRows.parse(
          await tx.execute(
            'SELECT cursor,boundary,next_cursor,sealed FROM mirror_checkpoint WHERE workspace_id=?',
            [workspaceId],
          ),
        )[0];
        if (checkpoint?.boundary && checkpoint.boundary !== page.boundary)
          throw new Error('Snapshot boundary changed without reset');
        if (!page.complete && page.nextCursor === null)
          throw new Error('Incomplete snapshot has no resume cursor');
        // One statement for the page: each execute is a round trip to the shell's store.
        await tx.execute(
          "INSERT INTO mirror_stage(workspace_id,id,snapshot) SELECT ?, json_extract(value,'$[0]'), json_extract(value,'$[1]') FROM json_each(?) WHERE true ON CONFLICT(workspace_id,id) DO UPDATE SET snapshot=excluded.snapshot",
          [workspaceId, JSON.stringify(page.items.map((item) => [item.id, JSON.stringify(item)]))],
        );
        if (page.complete) {
          const staged = itemRows.parse(
            await tx.execute('SELECT snapshot FROM mirror_stage WHERE workspace_id=? ORDER BY id', [
              workspaceId,
            ]),
          );
          await saveItems(
            tx,
            staged.map((item) => parseItem(item.snapshot)),
          );
          const missing = textRows.parse(
            await tx.execute(
              'SELECT id AS value FROM mirror_item WHERE workspace_id=? AND local=0 AND id NOT IN(SELECT id FROM mirror_stage WHERE workspace_id=?)',
              [workspaceId, workspaceId],
            ),
          );
          for (const item of missing) await purgeItem(tx, workspaceId, item.value);
          await tx.execute('DELETE FROM mirror_stage WHERE workspace_id=?', [workspaceId]);
          await tx.execute(
            'INSERT INTO mirror_checkpoint(workspace_id,cursor,boundary,next_cursor) VALUES(?,?,NULL,NULL) ON CONFLICT(workspace_id) DO UPDATE SET cursor=excluded.cursor,boundary=NULL,next_cursor=NULL',
            [workspaceId, page.boundary],
          );
        } else {
          await tx.execute(
            'INSERT INTO mirror_checkpoint(workspace_id,boundary,next_cursor) VALUES(?,?,?) ON CONFLICT(workspace_id) DO UPDATE SET boundary=excluded.boundary,next_cursor=excluded.next_cursor',
            [workspaceId, page.boundary, page.nextCursor],
          );
        }
      },
      true,
    );
  }

  async applyChangesPage(workspaceId: string, input: NativeChangesPage): Promise<void> {
    const page = nativeChangesPageSchema.parse(input);
    if (page.resync) throw new Error('A changes resync requires a fresh snapshot');
    for (const item of page.items) assertWorkspace(item, workspaceId);
    await this.forWorkspace(
      workspaceId,
      async (tx) => {
        await saveItems(tx, page.items);
        await tx.execute(
          'INSERT INTO mirror_checkpoint(workspace_id,cursor) VALUES(?,?) ON CONFLICT(workspace_id) DO UPDATE SET cursor=excluded.cursor',
          [workspaceId, page.cursor],
        );
      },
      true,
    );
  }

  async applyReconcilePage(workspaceId: string, input: NativeReconcilePage): Promise<void> {
    const page = nativeReconcilePageSchema.parse(input);
    for (const item of page.items) assertWorkspace(item, workspaceId);
    await this.forWorkspace(
      workspaceId,
      async (tx) => {
        for (const removed of page.removed) await purgeItem(tx, workspaceId, removed.itemId);
        await saveItems(tx, page.items);
      },
      true,
    );
  }

  knownItemIds(workspaceId: string): Promise<string[]> {
    return this.forWorkspace(workspaceId, async (tx) =>
      textRows
        .parse(
          await tx.execute(
            'SELECT id AS value FROM mirror_item WHERE workspace_id=? AND local=0 ORDER BY id',
            [workspaceId],
          ),
        )
        .map((row) => row.value),
    );
  }

  async purgeExpired(workspaceId: string, nowMs: number): Promise<void> {
    const changed = await this.forWorkspace(workspaceId, async (tx) => {
      const expired = textRows.parse(
        await tx.execute(
          'SELECT id AS value FROM mirror_item WHERE workspace_id=? AND expires_at<=?',
          [workspaceId, nowMs],
        ),
      );
      for (const item of expired) await purgeItem(tx, workspaceId, item.value);
      return expired.length > 0;
    });
    if (changed) this.notify();
  }

  listBodyCandidates(
    workspaceId: string,
    afterItemId: string | null,
    limit: number,
  ): Promise<MirrorBody[]> {
    return this.forWorkspace(workspaceId, async (tx) => {
      const items = itemRows.parse(
        await tx.execute(
          "SELECT item.snapshot FROM mirror_item item LEFT JOIN mirror_body body ON body.item_id=item.id WHERE item.workspace_id=? AND item.local=0 AND item.id>? AND json_extract(item.snapshot,'$.canPersistBody')=1 AND (body.item_id IS NULL OR body.head_seq IS NULL OR json_extract(item.snapshot,'$.bodyHeadSeq') IS NULL OR body.head_seq<>json_extract(item.snapshot,'$.bodyHeadSeq') OR EXISTS(SELECT 1 FROM mirror_pending WHERE item_id=item.id) OR EXISTS(SELECT 1 FROM mirror_body_request WHERE item_id=item.id)) ORDER BY item.id LIMIT ?",
          [workspaceId, afterItemId ?? '', limit],
        ),
      );
      return Promise.all(items.map((row) => bodyForItem(tx, parseItem(row.snapshot))));
    });
  }

  async commitBodySync(workspaceId: string, input: BodySyncSuccess): Promise<void> {
    const response = bodySyncSuccessSchema.parse(input);
    await this.commitConfirmedBody(workspaceId, response, response.headSeq);
  }

  async commitLiveBodySync(workspaceId: string, input: LiveBodySyncSuccess): Promise<void> {
    const response = bodySyncSuccessSchema.omit({ headSeq: true }).parse(input);
    await this.commitConfirmedBody(workspaceId, response, null);
  }

  private async commitConfirmedBody(
    workspaceId: string,
    response: LiveBodySyncSuccess,
    responseHead: string | null,
  ): Promise<void> {
    const remoteUpdate = toByteArray(response.update);
    Y.decodeUpdate(remoteUpdate);
    await this.forWorkspace(
      workspaceId,
      async (tx) => {
        const item = await rawItem(tx, workspaceId, response.itemId);
        if (!item?.canPersistBody) throw new Error('Body is not admitted to persistent storage');
        if (item.bodyDocId !== null && item.bodyDocId !== response.docId)
          throw new Error('Body response belongs to a replaced document');
        const body = await bodyForItem(tx, item);
        const storedHead = body.docId === response.docId ? body.headSeq : null;
        const headSeq =
          responseHead === null
            ? storedHead
            : storedHead !== null && BigInt(storedHead) > BigInt(responseHead)
              ? storedHead
              : responseHead;
        const advertisedHead =
          responseHead === null
            ? item.bodyHeadSeq
            : item.bodyHeadSeq !== null && BigInt(item.bodyHeadSeq) > BigInt(responseHead)
              ? item.bodyHeadSeq
              : responseHead;
        const schemaVersion = Math.max(body.schemaVersion ?? 1, response.schemaVersion);
        const acknowledged = new Set(response.acknowledgedClientIds);
        const updates = [
          ...(body.confirmedUpdate ? [body.confirmedUpdate] : []),
          ...body.pending
            .filter((pending) => acknowledged.has(pending.clientId))
            .map((pending) => pending.update),
          remoteUpdate,
        ];
        const doc = new Y.Doc();
        try {
          for (const update of updates) Y.applyUpdate(doc, update);
          const confirmed = Y.encodeStateAsUpdate(doc);
          const vector = Y.encodeStateVector(doc);
          const nextItem = {
            ...item,
            bodyDocId: response.docId,
            bodyHeadSeq: advertisedHead,
            canWrite: item.canWrite && response.canWrite,
          };
          await saveItem(tx, nextItem);
          await tx.execute(
            'UPDATE mirror_pending SET doc_id=? WHERE item_id=? AND doc_id IS NULL',
            [response.docId, item.id],
          );
          await tx.execute(
            'INSERT INTO mirror_body(item_id,doc_id,confirmed_update,state_vector,head_seq,schema_version) VALUES(?,?,?,?,?,?) ON CONFLICT(item_id) DO UPDATE SET doc_id=excluded.doc_id,confirmed_update=excluded.confirmed_update,state_vector=excluded.state_vector,head_seq=excluded.head_seq,schema_version=excluded.schema_version',
            [item.id, response.docId, confirmed, vector, headSeq, schemaVersion],
          );
          if (responseHead !== null)
            await tx.execute('DELETE FROM mirror_body_request WHERE item_id=?', [item.id]);
          for (const clientId of response.acknowledgedClientIds)
            await tx.execute(
              'DELETE FROM mirror_pending WHERE item_id=? AND doc_id=? AND client_id=?',
              [item.id, response.docId, clientId],
            );
          await refreshBodySearch(tx, nextItem);
        } finally {
          doc.destroy();
        }
      },
      true,
    );
  }

  async recordBodyFailure(workspaceId: string, input: BodySyncFailure): Promise<void> {
    const failure = bodySyncFailureSchema.parse(input);
    await this.forWorkspace(
      workspaceId,
      async (tx) => {
        if (failure.status === 'forbidden') {
          await purgeItem(tx, workspaceId, failure.itemId);
          return;
        }
        const item = await rawItem(tx, workspaceId, failure.itemId);
        if (!item) return;
        if (!item.canPersistBody) {
          await purgeBody(tx, item.id);
          return;
        }
        if (failure.status === 'rejected' && failure.code === 'document_read_only')
          await saveItem(tx, { ...item, canWrite: false });
        if (failure.status === 'rejected')
          await tx.execute(
            "INSERT INTO mirror_conflict(id,workspace_id,item_id,kind,code,operation_json,created_at) VALUES(?,?,?,'body',?,NULL,?) ON CONFLICT(id) DO UPDATE SET code=excluded.code",
            [`body:${item.id}`, workspaceId, item.id, failure.code, new Date().toISOString()],
          );
      },
      true,
    );
  }

  listOutbox(workspaceId: string): Promise<OutboxOperation[]> {
    return this.forWorkspace(workspaceId, async (tx) => {
      if (this.sealedWorkspaces.has(workspaceId)) return [];
      return queuedOperations(tx, workspaceId);
    }).then((operations) => (this.sealedWorkspaces.has(workspaceId) ? [] : operations));
  }

  peekOutbox(workspaceId: string): Promise<OutboxOperation | null> {
    return this.forWorkspace(workspaceId, async (tx) => {
      const row = textRows.parse(
        await tx.execute(
          'SELECT operation_json AS value FROM mirror_outbox WHERE workspace_id=? ORDER BY seq LIMIT 1',
          [workspaceId],
        ),
      )[0];
      return row ? parseOperation(row.value) : null;
    });
  }

  async recordReplayResult(workspaceId: string, input: NativeReplayResult): Promise<void> {
    const response = nativeReplayResultSchema.parse(input);
    await this.forWorkspace(
      workspaceId,
      async (tx) => {
        const row = textRows.parse(
          await tx.execute(
            'SELECT operation_json AS value FROM mirror_outbox WHERE workspace_id=? AND operation_id=?',
            [workspaceId, response.operationId],
          ),
        )[0];
        if (!row) return;
        const operation = parseOperation(row.value);
        if (response.status !== 'applied') {
          if (response.item) {
            assertWorkspace(response.item, workspaceId);
            await saveItem(tx, response.item);
          }
          await tx.execute(
            "INSERT INTO mirror_conflict(id,workspace_id,item_id,kind,code,operation_json,created_at) VALUES(?,?,?,'metadata',?,?,?) ON CONFLICT(id) DO UPDATE SET code=excluded.code,operation_json=excluded.operation_json",
            [
              operation.operationId,
              workspaceId,
              operation.itemId,
              response.code ?? response.status,
              JSON.stringify(operation),
              new Date().toISOString(),
            ],
          );
          await tx.execute('DELETE FROM mirror_outbox WHERE operation_id=?', [
            operation.operationId,
          ]);
          if (operation.kind === 'create' || operation.kind === 'daily-note') {
            // The item never reached the server, so its typed text has nowhere to sync: keep it
            // as recovery data and drop the pending updates. The item itself is hidden (see
            // `notGhost`) and removed when the conflicts are dismissed.
            const pending = pendingRows.parse(
              await tx.execute(
                'SELECT client_id,update_blob FROM mirror_pending WHERE item_id=? ORDER BY seq',
                [operation.itemId],
              ),
            );
            if (pending.length > 0) {
              const conflictId = `body:${operation.itemId}`;
              await tx.execute(
                "INSERT INTO mirror_conflict(id,workspace_id,item_id,kind,code,operation_json,created_at) VALUES(?,?,?,'body',?,NULL,?) ON CONFLICT(id) DO UPDATE SET code=excluded.code",
                [
                  conflictId,
                  workspaceId,
                  operation.itemId,
                  response.code ?? response.status,
                  new Date().toISOString(),
                ],
              );
              await tx.execute(
                'INSERT INTO mirror_conflict_recovery(conflict_id,update_blob) VALUES(?,?) ON CONFLICT(conflict_id) DO UPDATE SET update_blob=excluded.update_blob',
                [
                  conflictId,
                  Y.mergeUpdates(pending.map((entry) => new Uint8Array(entry.update_blob))),
                ],
              );
              await tx.execute('DELETE FROM mirror_pending WHERE item_id=?', [operation.itemId]);
            }
          }
          const current = await rawItem(tx, workspaceId, operation.itemId);
          if (current)
            await tx.execute('UPDATE mirror_search SET title=? WHERE item_id=?', [
              await projectedTitle(tx, current),
              current.id,
            ]);
          return;
        }
        if (operation.kind === 'archive' && response.item === null) {
          await purgeItem(tx, workspaceId, operation.itemId);
          return;
        }
        if (!response.item || response.revision === null)
          throw new Error('Applied replay lacks its authoritative item and revision');
        assertWorkspace(response.item, workspaceId);
        const localId = operation.itemId;
        const serverId = response.item.id;
        if (
          (operation.kind === 'create' || operation.kind === 'daily-note') &&
          localId !== serverId
        ) {
          await saveItem(tx, response.item);
          const descendants = itemRows.parse(
            await tx.execute(
              'SELECT snapshot FROM mirror_item WHERE workspace_id=? AND parent_id=?',
              [workspaceId, localId],
            ),
          );
          for (const child of descendants) {
            const item = parseItem(child.snapshot);
            await saveItem(tx, { ...item, parentId: serverId }, true);
          }
          await tx.execute('UPDATE mirror_pending SET item_id=?,doc_id=? WHERE item_id=?', [
            serverId,
            response.item.bodyDocId,
            localId,
          ]);
          await tx.execute('UPDATE mirror_outbox SET item_id=? WHERE item_id=?', [
            serverId,
            localId,
          ]);
          await tx.execute('UPDATE mirror_conflict SET item_id=? WHERE item_id=?', [
            serverId,
            localId,
          ]);
          await tx.execute('DELETE FROM mirror_item WHERE id=? AND workspace_id=?', [
            localId,
            workspaceId,
          ]);
          if (!response.item.canPersistBody) await purgeBody(tx, serverId);
          await tx.execute(
            'INSERT INTO mirror_alias(local_id,workspace_id,server_id) VALUES(?,?,?) ON CONFLICT(local_id) DO UPDATE SET server_id=excluded.server_id',
            [localId, workspaceId, serverId],
          );
        } else {
          if (serverId !== localId)
            throw new Error('Replay response changed a non-create item identity');
          await saveItem(tx, response.item);
        }
        await tx.execute('DELETE FROM mirror_outbox WHERE operation_id=?', [operation.operationId]);
        const remaining = textRows.parse(
          await tx.execute(
            "SELECT operation_json AS value FROM mirror_outbox WHERE workspace_id=? AND (item_id=? OR json_extract(operation_json,'$.payload.parentId')=? OR json_extract(operation_json,'$.payload.afterId')=?) ORDER BY seq",
            [workspaceId, serverId, localId, localId],
          ),
        );
        for (const entry of remaining) {
          const next = remapOperation(
            parseOperation(entry.value),
            localId,
            serverId,
            response.code === 'sync.item_changed_after_replay' ? null : response.revision,
          );
          await tx.execute('UPDATE mirror_outbox SET operation_json=? WHERE operation_id=?', [
            JSON.stringify(next),
            next.operationId,
          ]);
        }
        const current = await rawItem(tx, workspaceId, serverId);
        if (current)
          await tx.execute('UPDATE mirror_search SET title=? WHERE item_id=?', [
            await projectedTitle(tx, current),
            current.id,
          ]);
      },
      true,
    );
  }

  /**
   * The workspace's items that have a file, as the server last sent them. Unlike `listItems` this
   * also answers for a sealed workspace (one being rebuilt, or whose rebuild failed): its files
   * are still on the device, and the file sync must know them to keep them.
   */
  listFileItems(workspaceId: string): Promise<MirrorItem[]> {
    return this.forWorkspace(workspaceId, async (tx) =>
      itemRows
        .parse(
          await tx.execute(
            "SELECT snapshot FROM mirror_item WHERE workspace_id=? AND json_extract(snapshot,'$.file') IS NOT NULL",
            [workspaceId],
          ),
        )
        .map((row) => parseItem(row.snapshot)),
    );
  }

  listItems(workspaceId: string): Promise<MirrorItem[]> {
    return this.forWorkspace(workspaceId, async (tx) => {
      if (this.sealedWorkspaces.has(workspaceId)) return [];
      const items = itemRows
        .parse(
          await tx.execute(
            `SELECT snapshot FROM mirror_item WHERE workspace_id=? AND ${notGhost('mirror_item')} ORDER BY title,id`,
            [workspaceId],
          ),
        )
        .map((row) => parseItem(row.snapshot));
      return projectItems(tx, workspaceId, items);
    }).then((items) => (this.sealedWorkspaces.has(workspaceId) ? [] : items));
  }

  searchItems(workspaceId: string, query: string): Promise<MirrorItem[]> {
    // FTS5 applies a trailing star outside the quoted phrase to its last token only.
    const phrase = `"${query.trim().replace(/"/g, '""')}"*`;
    if (query.trim() === '')
      return this.listItems(workspaceId).then((items) =>
        items.filter((item) => item.lifecycleState === 'active'),
      );
    return this.forWorkspace(workspaceId, async (tx) => {
      if (this.sealedWorkspaces.has(workspaceId)) return [];
      const items = itemRows
        .parse(
          await tx.execute(
            `SELECT item.snapshot FROM mirror_search JOIN mirror_item item ON item.id=mirror_search.item_id WHERE item.workspace_id=? AND mirror_search MATCH ? AND ${notGhost('item')} ORDER BY rank LIMIT 200`,
            [workspaceId, phrase],
          ),
        )
        .map((row) => parseItem(row.snapshot));
      return (await projectItems(tx, workspaceId, items)).filter(
        (item) => item.lifecycleState === 'active',
      );
    }).then((items) => (this.sealedWorkspaces.has(workspaceId) ? [] : items));
  }

  readBody(workspaceId: string, itemId: string): Promise<MirrorBody | null> {
    return this.forWorkspace(workspaceId, async (tx) => {
      if (this.sealedWorkspaces.has(workspaceId)) return null;
      const item = await editorItem(tx, workspaceId, itemId);
      if (!item) return null;
      const projected = (await projectItems(tx, workspaceId, [item]))[0];
      return projected?.lifecycleState === 'active' ? bodyForItem(tx, projected) : null;
    }).then((body) => (this.sealedWorkspaces.has(workspaceId) ? null : body));
  }

  async requestBody(workspaceId: string, itemId: string): Promise<void> {
    const changed = await this.forWorkspace(workspaceId, async (tx) => {
      const item = await editorItem(tx, workspaceId, itemId);
      if (!item?.canPersistBody) throw new Error('Body is not admitted to persistent storage');
      await tx.execute(
        'INSERT INTO mirror_body_request(item_id) VALUES(?) ON CONFLICT(item_id) DO NOTHING',
        [item.id],
      );
      return (
        z
          .tuple([z.object({ count: z.number() })])
          .parse(await tx.execute('SELECT changes() AS count'))[0].count > 0
      );
    });
    if (changed) this.notify();
  }

  async enqueue(workspaceId: string, input: OutboxOperation): Promise<void> {
    const operation = outboxOperationSchema.parse(input);
    await this.forWorkspace(
      workspaceId,
      async (tx) => {
        if (this.sealedWorkspaces.has(workspaceId)) throw new MirrorAccessRevokedError('workspace');
        const existing = textRows.parse(
          await tx.execute(
            'SELECT operation_json AS value FROM mirror_outbox WHERE operation_id=?',
            [operation.operationId],
          ),
        )[0];
        if (existing) {
          if (existing.value !== JSON.stringify(operation))
            throw new Error('Outbox idempotency key was reused with different content');
          return;
        }
        if (operation.kind === 'create' || operation.kind === 'daily-note') {
          const parentId = operation.kind === 'create' ? operation.payload.parentId : null;
          if (parentId !== null) {
            const parent = await activeItem(tx, workspaceId, parentId);
            if (!parent?.canWrite || parent.noChildren)
              throw new Error('Parent is not admitted for offline creation');
          }
          if (await rawItem(tx, workspaceId, operation.itemId))
            throw new Error('Local create identity already exists');
          await saveItem(
            tx,
            {
              id: operation.itemId,
              workspaceId,
              parentId,
              type: operation.kind === 'create' ? operation.payload.type : 'prose',
              title: operation.kind === 'create' ? operation.payload.title : operation.payload.date,
              seq: 0,
              revision: '0',
              lifecycleState: 'active',
              properties: operation.kind === 'create' ? (operation.payload.properties ?? {}) : {},
              computedProperties: null,
              schema: null,
              views: null,
              recurrence: null,
              noDelete: false,
              noChildren: false,
              managedBy: null,
              createdAt: new Date().toISOString(),
              updatedAt: null,
              canWrite: true,
              locked: false,
              canPersistBody: true,
              metadataExpiresAt: null,
              bodyDocId: null,
              bodyHeadSeq: null,
              file: null,
            },
            true,
          );
        } else {
          const item = await activeItem(tx, workspaceId, operation.itemId);
          if (!item?.canWrite) throw new Error('Item is not admitted for offline writes');
          if (operation.kind === 'archive') {
            const tree = await projectTree(
              tx,
              workspaceId,
              await queuedOperations(tx, workspaceId),
              true,
            );
            const remaining = [item.id];
            const seen = new Set<string>();
            while (remaining.length) {
              const id = remaining.pop();
              if (id === undefined || seen.has(id) || tree.deleted.has(id)) continue;
              seen.add(id);
              if (tree.protectedIds.has(id))
                throw new Error('The item or a descendant is protected against deletion');
              for (const child of tree.children.get(id) ?? []) remaining.push(child);
            }
          }
          if (operation.kind === 'move') {
            const { parentId, afterId = null } = operation.payload;
            const tree = await projectTree(
              tx,
              workspaceId,
              await queuedOperations(tx, workspaceId),
              true,
            );
            if (parentId !== null) {
              const parent = await activeItem(tx, workspaceId, parentId);
              if (
                !parent?.canWrite ||
                (parent.noChildren && tree.parents.get(item.id) !== parentId)
              )
                throw new Error('Destination is not admitted for offline writes');
              const visited = new Set([item.id]);
              let ancestor: string | null = parentId;
              while (ancestor !== null) {
                if (visited.has(ancestor)) throw new Error('Moving the item would create a cycle');
                visited.add(ancestor);
                ancestor = tree.parents.get(ancestor) ?? null;
              }
            }
            if (
              afterId !== null &&
              (afterId === item.id ||
                tree.parents.get(afterId) !== parentId ||
                tree.hidden.has(afterId) ||
                tree.deleted.has(afterId))
            )
              throw new Error('The chosen sibling is not in the destination');
          }
        }
        // A title or property edited again before the last edit was sent replaces it in the queue
        // (a field that saves as you type would otherwise queue an entry per pause, and one
        // conflict would become many). Never the oldest entry: a pass may be sending that one.
        const queued =
          operation.kind === 'rename' || operation.kind === 'properties'
            ? z
                .array(z.object({ seq: z.number(), value: z.string(), first: z.number() }))
                .parse(
                  await tx.execute(
                    'SELECT seq, operation_json AS value, (SELECT min(seq) FROM mirror_outbox WHERE workspace_id=?) AS first FROM mirror_outbox WHERE workspace_id=? ORDER BY seq DESC LIMIT 1',
                    [workspaceId, workspaceId],
                  ),
                )[0]
            : undefined;
        const last = queued && queued.seq !== queued.first ? parseOperation(queued.value) : null;
        const merged =
          last?.itemId !== operation.itemId
            ? null
            : last.kind === 'rename' && operation.kind === 'rename'
              ? { ...last, payload: operation.payload }
              : last.kind === 'properties' && operation.kind === 'properties'
                ? {
                    ...last,
                    payload: { changes: { ...last.payload.changes, ...operation.payload.changes } },
                  }
                : null;
        if (merged !== null && queued !== undefined)
          await tx.execute('UPDATE mirror_outbox SET operation_json=? WHERE seq=?', [
            JSON.stringify(merged),
            queued.seq,
          ]);
        else
          await tx.execute(
            'INSERT INTO mirror_outbox(operation_id,workspace_id,item_id,operation_json) VALUES(?,?,?,?)',
            [operation.operationId, workspaceId, operation.itemId, JSON.stringify(operation)],
          );
        const title = changedTitle(operation);
        if (title !== undefined)
          await tx.execute('UPDATE mirror_search SET title=? WHERE item_id=?', [
            title,
            operation.itemId,
          ]);
      },
      true,
    );
  }

  async enqueueBodyUpdate(
    workspaceId: string,
    itemId: string,
    pending: PendingBodyUpdate,
    expectedDocId?: string | null,
  ): Promise<void> {
    z.string().min(1).max(200).parse(pending.clientId);
    if (pending.update.byteLength > BODY_SYNC_LIMITS.updateBytes)
      throw new Error('Body update exceeds the synchronization limit');
    Y.decodeUpdate(pending.update);
    await this.forWorkspace(
      workspaceId,
      async (tx) => {
        if (this.sealedWorkspaces.has(workspaceId)) throw new MirrorAccessRevokedError('workspace');
        const item = await editorItem(tx, workspaceId, itemId);
        if (!item?.canWrite || !item.canPersistBody)
          throw new Error('Body is not admitted for offline edits');
        if (expectedDocId !== undefined && item.bodyDocId !== expectedDocId)
          throw new Error('The note document changed before the edit was queued');
        const existing = z
          .array(z.object({ item_id: z.string(), workspace_id: z.string(), update_blob: blob }))
          .parse(
            await tx.execute(
              'SELECT pending.item_id,item.workspace_id,pending.update_blob FROM mirror_pending pending JOIN mirror_item item ON item.id=pending.item_id WHERE pending.client_id=?',
              [pending.clientId],
            ),
          )[0];
        if (existing) {
          const bytes = new Uint8Array(existing.update_blob);
          if (
            existing.item_id !== item.id ||
            existing.workspace_id !== workspaceId ||
            bytes.length !== pending.update.length ||
            !bytes.every((byte, index) => byte === pending.update[index])
          )
            throw new Error('Body update idempotency key was reused with different content');
          return;
        }
        await tx.execute(
          'INSERT INTO mirror_pending(item_id,doc_id,client_id,update_blob) VALUES(?,?,?,?)',
          [item.id, item.bodyDocId, pending.clientId, pending.update],
        );
        await refreshBodySearch(tx, item);
      },
      true,
    );
  }

  /** Changes made on this device that the server has not taken yet: queued operations plus notes with unsent text. */
  countUnsent(): Promise<number> {
    return this.transact(
      async (tx) =>
        z
          .tuple([z.object({ count: z.number() })])
          .parse(
            await tx.execute(
              'SELECT (SELECT count(*) FROM mirror_outbox) + (SELECT count(DISTINCT item_id) FROM mirror_pending) AS count',
            ),
          )[0].count,
    );
  }

  listConflicts(workspaceId: string): Promise<MirrorConflict[]> {
    return this.forWorkspace(workspaceId, async (tx) => {
      if (this.sealedWorkspaces.has(workspaceId)) return [];
      const rows = z
        .array(
          z.object({
            id: z.string(),
            workspace_id: z.string(),
            item_id: z.string(),
            kind: z.enum(['metadata', 'body']),
            code: z.string(),
            operation_json: z.string().nullable(),
            created_at: z.string(),
          }),
        )
        .parse(
          await tx.execute(
            'SELECT * FROM mirror_conflict WHERE workspace_id=? ORDER BY created_at,id',
            [workspaceId],
          ),
        );
      return rows.map((row) => ({
        id: row.id,
        workspaceId: row.workspace_id,
        itemId: row.item_id,
        kind: row.kind,
        code: row.code,
        operation: row.operation_json ? parseOperation(row.operation_json) : null,
        createdAt: row.created_at,
      }));
    }).then((conflicts) => (this.sealedWorkspaces.has(workspaceId) ? [] : conflicts));
  }

  /** Forgets one conflict and its recovery data; the person has seen it (and copied what they need). */
  async dismissConflict(workspaceId: string, conflictId: string): Promise<void> {
    await this.forWorkspace(
      workspaceId,
      async (tx) => {
        await tx.execute(
          'DELETE FROM mirror_conflict_recovery WHERE conflict_id IN (SELECT id FROM mirror_conflict WHERE workspace_id=? AND id=?)',
          [workspaceId, conflictId],
        );
        const itemId = textRows.parse(
          await tx.execute(
            'SELECT item_id AS value FROM mirror_conflict WHERE workspace_id=? AND id=?',
            [workspaceId, conflictId],
          ),
        )[0]?.value;
        await tx.execute('DELETE FROM mirror_conflict WHERE workspace_id=? AND id=?', [
          workspaceId,
          conflictId,
        ]);
        // A refused create leaves a hidden local item; with its last conflict seen it can go.
        if (itemId !== undefined)
          await tx.execute(
            'DELETE FROM mirror_item WHERE id=? AND workspace_id=? AND local=1 AND NOT EXISTS (SELECT 1 FROM mirror_conflict WHERE item_id=?) AND NOT EXISTS (SELECT 1 FROM mirror_outbox WHERE item_id=?)',
            [itemId, workspaceId, itemId, itemId],
          );
      },
      true,
    );
  }

  resolveItemId(workspaceId: string, itemId: string): Promise<string> {
    return this.forWorkspace(workspaceId, async (tx) => {
      if (this.sealedWorkspaces.has(workspaceId)) return itemId;
      return (
        textRows.parse(
          await tx.execute(
            'SELECT server_id AS value FROM mirror_alias WHERE workspace_id=? AND local_id=?',
            [workspaceId, itemId],
          ),
        )[0]?.value ?? itemId
      );
    });
  }

  readConflictRecovery(workspaceId: string, conflictId: string): Promise<Uint8Array | null> {
    return this.forWorkspace(workspaceId, async (tx) => {
      if (this.sealedWorkspaces.has(workspaceId)) return null;
      const rows = z
        .array(z.object({ update_blob: blob }))
        .parse(
          await tx.execute(
            'SELECT recovery.update_blob FROM mirror_conflict_recovery recovery JOIN mirror_conflict conflict ON conflict.id=recovery.conflict_id WHERE conflict.workspace_id=? AND conflict.id=?',
            [workspaceId, conflictId],
          ),
        );
      return rows[0] ? new Uint8Array(rows[0].update_blob) : null;
    });
  }

  readWorkspaceList(): Promise<{ id: string; name: string }[]> {
    return this.transact(async (tx) =>
      workspaceListSchema.parse(
        await tx.execute('SELECT id,name FROM mirror_workspace ORDER BY name,id'),
      ),
    );
  }

  readItems(input: string[]): Promise<MirrorItem[]> {
    const itemIds = z.array(z.uuid()).max(200).parse(input);
    if (itemIds.length === 0) return Promise.resolve([]);
    const placeholders = itemIds.map(() => '?').join(',');
    return this.transact(async (tx) => {
      const items = itemRows
        .parse(
          await tx.execute(
            `SELECT snapshot FROM mirror_item WHERE (id IN (${placeholders}) OR id IN (SELECT server_id FROM mirror_alias WHERE local_id IN (${placeholders}))) AND ${notGhost('mirror_item')}`,
            [...itemIds, ...itemIds],
          ),
        )
        .map((row) => parseItem(row.snapshot));
      const byWorkspace = new Map<string, MirrorItem[]>();
      for (const item of items) {
        if (
          this.disabledWorkspaces.has(item.workspaceId) ||
          this.sealedWorkspaces.has(item.workspaceId)
        )
          continue;
        const group = byWorkspace.get(item.workspaceId) ?? [];
        group.push(item);
        byWorkspace.set(item.workspaceId, group);
      }
      const projected: MirrorItem[] = [];
      for (const [workspaceId, group] of byWorkspace)
        projected.push(...(await projectItems(tx, workspaceId, group)));
      return projected;
    }).then((items) =>
      items.filter(
        (item) =>
          !this.disabledWorkspaces.has(item.workspaceId) &&
          !this.sealedWorkspaces.has(item.workspaceId),
      ),
    );
  }

  async replaceWorkspaceList(input: { id: string; name: string }[]): Promise<void> {
    const workspaces = workspaceListSchema.parse(input);
    await this.transact(async (tx) => {
      const admitted = new Set(workspaces.map((workspace) => workspace.id));
      const existing = textRows.parse(
        await tx.execute(
          'SELECT id AS value FROM mirror_workspace UNION SELECT workspace_id AS value FROM mirror_item',
        ),
      );
      for (const workspace of existing)
        if (!admitted.has(workspace.value)) await this.dropWorkspace(tx, workspace.value);
      await tx.execute('DELETE FROM mirror_workspace');
      for (const workspace of workspaces)
        await tx.execute('INSERT INTO mirror_workspace(id,name) VALUES(?,?)', [
          workspace.id,
          workspace.name,
        ]);
    }, true);
  }

  getSetting(key: string): Promise<string | null> {
    const workspace = /^workspace:([^:]+):/.exec(key)?.[1];
    const closed = () =>
      workspace !== undefined &&
      (this.disabledWorkspaces.has(workspace) || this.sealedWorkspaces.has(workspace));
    if (closed()) return Promise.resolve(null);
    return this.transact(
      async (tx) =>
        textRows.parse(await tx.execute('SELECT value FROM mirror_setting WHERE key=?', [key]))[0]
          ?.value ?? null,
    ).then((value) => (closed() ? null : value));
  }

  async setSetting(key: string, value: string | null): Promise<void> {
    const scopedWorkspace = /^workspace:([^:]+):/.exec(key)?.[1];
    const workspaceId = key.startsWith('mirrorOff:')
      ? z.uuid().parse(key.slice('mirrorOff:'.length))
      : null;
    if (workspaceId !== null && value === 'true') this.disabledWorkspaces.add(workspaceId);
    await this.transact(async (tx) => {
      if (workspaceId !== null && value === 'true') await this.dropWorkspace(tx, workspaceId);
      // A settings read can finish after the workspace was revoked or removed from this device.
      if (
        scopedWorkspace !== undefined &&
        value !== null &&
        (this.disabledWorkspaces.has(scopedWorkspace) ||
          this.sealedWorkspaces.has(scopedWorkspace) ||
          (await tx.execute('SELECT id FROM mirror_workspace WHERE id=?', [scopedWorkspace]))
            .length === 0)
      )
        return;
      if (value === null) await tx.execute('DELETE FROM mirror_setting WHERE key=?', [key]);
      else
        await tx.execute(
          'INSERT INTO mirror_setting(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
          [key, value],
        );
    }, true);
    if (workspaceId !== null && value !== 'true') this.disabledWorkspaces.delete(workspaceId);
  }

  private async dropWorkspace(tx: SqliteTransaction, workspaceId: string): Promise<void> {
    await tx.execute('DELETE FROM mirror_setting WHERE key LIKE ?', [`workspace:${workspaceId}:%`]);
    await tx.execute('DELETE FROM mirror_item WHERE workspace_id=?', [workspaceId]);
    await tx.execute('DELETE FROM mirror_outbox WHERE workspace_id=?', [workspaceId]);
    await tx.execute('DELETE FROM mirror_conflict WHERE workspace_id=?', [workspaceId]);
    await tx.execute('DELETE FROM mirror_alias WHERE workspace_id=?', [workspaceId]);
    await tx.execute('DELETE FROM mirror_stage WHERE workspace_id=?', [workspaceId]);
    await tx.execute('DELETE FROM mirror_checkpoint WHERE workspace_id=?', [workspaceId]);
    await tx.execute('DELETE FROM mirror_lease WHERE workspace_id=?', [workspaceId]);
    await tx.execute('DELETE FROM mirror_workspace WHERE id=?', [workspaceId]);
  }

  async wipeWorkspace(workspaceId: string): Promise<void> {
    await this.transact((tx) => this.dropWorkspace(tx, workspaceId), true);
  }

  async close(): Promise<void> {
    this.sealed = true;
    await this.tail;
    if (!this.closed) {
      this.database.close();
      this.closed = true;
    }
    this.notify();
  }

  async wipe(): Promise<void> {
    await this.close();
    if (!this.deleted) {
      await this.database.delete();
      this.deleted = true;
    }
  }
}

export function openSqliteMirror(options: OpenSqliteMirrorOptions): Promise<SqliteMirrorStore> {
  return SqliteMirrorStore.open(options);
}
