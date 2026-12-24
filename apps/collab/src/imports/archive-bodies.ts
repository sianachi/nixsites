import { randomUUID } from 'node:crypto';

import { SCHEMA_VERSION, isRecord, nixSchema } from '@nix/editor-schema';
import type { ItemBody } from '@nix/export';
import { SHEET_CELLS_KEY, SHEET_ITEM_TYPE, SHEET_META_KEY } from '@nix/sheet';
import type { Pool } from 'pg';
import { prosemirrorJSONToYDoc } from 'y-prosemirror';
import * as Y from 'yjs';

import { withTenantScope, type ScopedQuery, type TenantScope } from '../db/tenant-scope.ts';
import { workerExecutionHeld, type WorkerExecutionFence } from '../db/worker-executions.ts';
import { CANVAS_ELEMENTS, FRAGMENT_NAME, strategyFor } from '../documents/body-kinds.ts';
import { checkMergedDocument } from '../documents/service.ts';
import { LIMITS } from '../documents/limits.ts';
import { boundSearchText } from '../documents/links.ts';

export interface OperationItemAuthorization {
  readonly tenantId: string;
  readonly principalId: string;
  readonly workspaceId: string;
  readonly itemType: string;
  readonly canWrite: boolean;
}

/** Writes archive bodies into new staged envelopes. Existing document histories are never merged. */
export async function writeArchiveBodies(
  pool: Pool,
  authorization: OperationItemAuthorization,
  writes: readonly { sourceId: string; targetItemId: string; itemType: string; body: ItemBody }[],
  itemMappings: ReadonlyMap<string, string>,
  fence: WorkerExecutionFence,
): Promise<readonly string[]> {
  assertStagedWrite(authorization);
  return await withTenantScope(pool, scopeOf(authorization), async (sql) => {
    await assertWorkerExecution(sql, authorization, fence);
    const fresh = writes.map((write) => ({
      targetItemId: write.targetItemId,
      itemType: write.itemType,
      state: documentFromArchiveBody(write.itemType, remapBody(write.body, itemMappings, false)),
    }));
    try {
      await persistFreshStates(sql, authorization, fresh);
      return writes.map((write) => write.targetItemId);
    } finally {
      for (const entry of fresh) entry.state.destroy();
    }
  });
}

async function assertWorkerExecution(
  sql: ScopedQuery,
  authorization: OperationItemAuthorization,
  fence: WorkerExecutionFence,
): Promise<void> {
  if (!(await workerExecutionHeld(sql, authorization, fence))) {
    throw new ArchiveBodyError(
      'import.execution_lost',
      'The worker no longer owns this body-write execution.',
    );
  }
}

export class ArchiveBodyError extends Error {
  public readonly code: string;

  public constructor(code: string, message: string) {
    super(message);
    this.name = 'ArchiveBodyError';
    this.code = code;
  }
}

interface FreshState {
  readonly targetItemId: string;
  readonly itemType: string;
  readonly state: Y.Doc;
}

interface PreparedFreshState extends FreshState {
  readonly docId: string;
  readonly update: Uint8Array;
  readonly materialized: { json: unknown; plaintext: string };
  readonly links: ReadonlyMap<string, number> | null;
}

async function persistFreshStates(
  sql: ScopedQuery,
  authorization: OperationItemAuthorization,
  inputs: readonly FreshState[],
): Promise<void> {
  if (inputs.length === 0) return;
  const targetIds = inputs.map((input) => input.targetItemId);
  const existing = await sql.query<{ item_id: string }>(
    `SELECT item_id
       FROM content_doc
      WHERE tenant_id = $1 AND item_id = ANY($2::uuid[])`,
    [authorization.tenantId, targetIds],
  );
  const existingIds = new Set(existing.rows.map((row) => row.item_id));
  const prepared: PreparedFreshState[] = [];
  for (const input of inputs) {
    // Operation target rows are fresh and hidden. An existing document means a prior idempotent
    // attempt already initialized it; never rewrite a body that may since have been activated.
    if (existingIds.has(input.targetItemId)) continue;
    const strategy = strategyFor(input.itemType);
    const refusal = checkMergedDocument(input.state, { strategy, pin: SCHEMA_VERSION });
    if (refusal !== null) {
      throw new ArchiveBodyError(`import.${refusal.code}`, refusal.detail);
    }
    const update = Y.encodeStateAsUpdate(input.state);
    if (update.byteLength > LIMITS.updateBytes) {
      throw new ArchiveBodyError(
        'import.body_update_too_large',
        'An imported body expands beyond the collaboration update ceiling.',
      );
    }
    const materialized = strategy.materialize(input.state);
    prepared.push({
      ...input,
      docId: randomUUID(),
      update,
      materialized,
      links: strategy.extractLinks?.(materialized.json, input.targetItemId) ?? null,
    });
  }
  if (prepared.length === 0) return;

  const inserted = await insertDocuments(sql, authorization, prepared);
  const toWrite = prepared.filter((entry) => inserted.has(entry.targetItemId));
  if (toWrite.length === 0) return;
  await insertInitialUpdates(sql, authorization, toWrite);
  await insertInitialSnapshots(sql, authorization, toWrite);
  await insertInitialSearch(sql, authorization, toWrite);
  await insertInitialLinks(sql, authorization, toWrite);
}

async function insertDocuments(
  sql: ScopedQuery,
  authorization: OperationItemAuthorization,
  prepared: readonly PreparedFreshState[],
): Promise<ReadonlySet<string>> {
  const result = await sql.query<{ item_id: string }>(
    `INSERT INTO content_doc
         (doc_id, tenant_id, item_id, workspace_id, schema_version, head_seq, created_at)
     SELECT input.doc_id, $1, input.item_id, $2, $3, 1, now()
       FROM unnest($4::uuid[], $5::uuid[]) AS input(doc_id, item_id)
     ON CONFLICT (tenant_id, item_id) DO NOTHING
     RETURNING item_id`,
    [
      authorization.tenantId,
      authorization.workspaceId,
      SCHEMA_VERSION,
      prepared.map((entry) => entry.docId),
      prepared.map((entry) => entry.targetItemId),
    ],
  );
  return new Set(result.rows.map((row) => row.item_id));
}

async function insertInitialUpdates(
  sql: ScopedQuery,
  authorization: OperationItemAuthorization,
  prepared: readonly PreparedFreshState[],
): Promise<void> {
  const values: string[] = [];
  const parameters: unknown[] = [authorization.tenantId, authorization.principalId];
  for (const entry of prepared) {
    const doc = parameters.push(entry.docId);
    const update = parameters.push(Buffer.from(entry.update));
    values.push(`($${String(doc)}, 1, $1, $${String(update)}, $2, 'document-import', now())`);
  }
  await sql.query(
    `INSERT INTO content_update
         (doc_id, seq, tenant_id, update_bytes, actor_id, client_id, created_at)
     VALUES ${values.join(', ')}`,
    parameters,
  );
}

async function insertInitialSnapshots(
  sql: ScopedQuery,
  authorization: OperationItemAuthorization,
  prepared: readonly PreparedFreshState[],
): Promise<void> {
  const values: string[] = [];
  const parameters: unknown[] = [authorization.tenantId];
  for (const entry of prepared) {
    const doc = parameters.push(entry.docId);
    const state = parameters.push(Buffer.from(entry.update));
    const json = parameters.push(JSON.stringify(entry.materialized.json));
    const plaintext = parameters.push(entry.materialized.plaintext);
    values.push(
      `($${String(doc)}, 1, $1, $${String(state)}, $${String(json)}::jsonb, ` +
        `$${String(plaintext)}, now())`,
    );
  }
  await sql.query(
    `INSERT INTO content_snapshot
         (doc_id, seq, tenant_id, yjs_state, prosemirror_json, plaintext, created_at)
     VALUES ${values.join(', ')}`,
    parameters,
  );
}

async function insertInitialSearch(
  sql: ScopedQuery,
  authorization: OperationItemAuthorization,
  prepared: readonly PreparedFreshState[],
): Promise<void> {
  const values: string[] = [];
  const parameters: unknown[] = [authorization.tenantId];
  for (const entry of prepared) {
    const item = parameters.push(entry.targetItemId);
    const plaintext = parameters.push(boundSearchText(entry.materialized.plaintext));
    values.push(
      `($1, $${String(item)}, 1, now(), $${String(plaintext)}, ` +
        `to_tsvector('english', $${String(plaintext)}))`,
    );
  }
  await sql.query(
    `INSERT INTO item_search (tenant_id, item_id, seq, updated_at, body_text, body_vector)
     VALUES ${values.join(', ')}`,
    parameters,
  );
}

async function insertInitialLinks(
  sql: ScopedQuery,
  authorization: OperationItemAuthorization,
  prepared: readonly PreparedFreshState[],
): Promise<void> {
  const sources: string[] = [];
  const targets: string[] = [];
  const occurrences: number[] = [];
  for (const entry of prepared) {
    if (entry.links === null) continue;
    for (const [target, count] of entry.links) {
      sources.push(entry.targetItemId);
      targets.push(target);
      occurrences.push(count);
    }
  }
  if (sources.length === 0) return;
  await sql.query(
    `INSERT INTO item_link (tenant_id, source_item_id, target_item_id, occurrences, seq)
     SELECT $1, edge.source_id, edge.target_id, edge.occurrences, 1
       FROM unnest($2::uuid[], $3::uuid[], $4::int[])
            AS edge(source_id, target_id, occurrences)
      WHERE EXISTS (
        SELECT 1 FROM item WHERE item.tenant_id = $1 AND item.id = edge.target_id
      )`,
    [authorization.tenantId, sources, targets, occurrences],
  );
}

export function documentFromArchiveBody(itemType: string, body: ItemBody): Y.Doc {
  if (itemType === 'canvas' && 'canvas' in body) {
    return fromMaterialized(itemType, body.canvas);
  }
  if (isSheetItemType(itemType) && 'sheet' in body) {
    return fromMaterialized(itemType, body.sheet);
  }
  if ('prosemirror' in body) {
    return prosemirrorJSONToYDoc(nixSchema, body.prosemirror, FRAGMENT_NAME);
  }
  throw new ArchiveBodyError(
    'import.body_kind_mismatch',
    `The archived body does not match item type "${itemType}".`,
  );
}

function fromMaterialized(itemType: string, value: unknown): Y.Doc {
  if (itemType === 'canvas') {
    const elements = nestedRecord(value, 'elements');
    const state = new Y.Doc();
    const scene = state.getMap(CANVAS_ELEMENTS);
    for (const [id, element] of Object.entries(elements)) scene.set(id, element);
    return state;
  }
  if (isSheetItemType(itemType)) {
    const sheet = record(value);
    const cells = record(sheet.cells);
    const meta = record(sheet.meta);
    const state = new Y.Doc();
    const cellMap = state.getMap(SHEET_CELLS_KEY);
    for (const [key, raw] of Object.entries(cells)) {
      if (typeof raw === 'string') cellMap.set(key, { raw });
    }
    const metaMap = state.getMap(SHEET_META_KEY);
    if (typeof meta.rows === 'number') metaMap.set('rows', meta.rows);
    if (typeof meta.cols === 'number') metaMap.set('cols', meta.cols);
    if (isRecord(meta.colWidths)) metaMap.set('colWidths', { ...meta.colWidths });
    return state;
  }
  return prosemirrorJSONToYDoc(nixSchema, value, FRAGMENT_NAME);
}

function isSheetItemType(itemType: string): boolean {
  return itemType === SHEET_ITEM_TYPE || itemType === 'sheet';
}

function remapBody(
  body: ItemBody,
  mappings: ReadonlyMap<string, string>,
  stubUnknown: boolean,
): ItemBody {
  if ('prosemirror' in body) {
    return { ...body, prosemirror: remapItemReferences(body.prosemirror, mappings, stubUnknown) };
  }
  if ('canvas' in body) {
    return { ...body, canvas: remapItemReferences(body.canvas, mappings, stubUnknown) };
  }
  return { ...body, sheet: remapItemReferences(body.sheet, mappings, stubUnknown) };
}

/** Remaps declared Nix item/file references and leaves arbitrary UUID-valued user data untouched. */
export function remapItemReferences(
  value: unknown,
  mappings: ReadonlyMap<string, string>,
  stubUnknown = false,
  referenceMappings: ReadonlyMap<string, string | null> = new Map(),
): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) =>
      remapItemReferences(entry, mappings, stubUnknown, referenceMappings),
    );
  }
  if (!isRecord(value)) return value;

  const mapped: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === 'marks' && Array.isArray(child)) {
      mapped[key] = child.flatMap((mark) => {
        const href = isRecord(mark) && mark.type === 'link' ? record(mark.attrs).href : null;
        const itemId = isNixItemLink(href) ? nixItemId(href) : null;
        if (!isRecord(mark) || !isRecord(mark.attrs) || itemId === null) {
          return [remapItemReferences(mark, mappings, stubUnknown, referenceMappings)];
        }
        const hasMapping = mappings.has(itemId) || referenceMappings.has(itemId);
        const replacement = mappings.has(itemId)
          ? mappings.get(itemId)
          : referenceMappings.get(itemId);
        if (replacement === null || (!hasMapping && stubUnknown)) return [];
        if (replacement !== undefined) {
          return [
            {
              ...mark,
              attrs: { ...mark.attrs, href: nixItemLink(replacement) },
            },
          ];
        }
        return [remapItemReferences(mark, mappings, stubUnknown, referenceMappings)];
      });
    } else {
      mapped[key] = remapItemReferences(child, mappings, stubUnknown, referenceMappings);
    }
  }
  if (
    (value.type === 'itemBlock' || value.type === 'reference') &&
    isRecord(value.attrs) &&
    (value.type === 'itemBlock' || value.attrs.kind === 'item')
  ) {
    const target = value.attrs.targetId;
    if (typeof target === 'string') {
      const hasMapping = mappings.has(target) || referenceMappings.has(target);
      const replacement = mappings.has(target)
        ? mappings.get(target)
        : referenceMappings.get(target);
      mapped.attrs = {
        ...record(mapped.attrs),
        targetId: hasMapping ? (replacement ?? null) : stubUnknown ? null : target,
      };
    }
  }
  if (value.type === 'image' && isRecord(value.attrs)) {
    const source = value.attrs.src;
    if (typeof source === 'string' && source.startsWith('nix-file:')) {
      const replacement = mappings.get(source.slice('nix-file:'.length));
      mapped.attrs = {
        ...record(mapped.attrs),
        src: replacement === undefined ? '' : `nix-file:${replacement}`,
      };
    }
  }

  remapCanvasMarker(value, mapped, mappings, stubUnknown, referenceMappings);
  remapTransitionalCanvasReference(value, mapped, mappings, stubUnknown, referenceMappings);
  return mapped;
}

/**
 * Rewrites the explicit marker carried by a Nix-aware Excalidraw element.
 *
 * `fileId` is otherwise an opaque Excalidraw identifier and may look like a UUID by accident, so
 * it is rewritten only when the adjacent marker declares that it is a durable Nix file item.
 */
function remapCanvasMarker(
  value: Record<string, unknown>,
  mapped: Record<string, unknown>,
  mappings: ReadonlyMap<string, string>,
  stubUnknown: boolean,
  referenceMappings: ReadonlyMap<string, string | null>,
): void {
  if (!isRecord(value.customData) || !isRecord(value.customData.nix)) return;
  const marker = value.customData.nix;
  if ((marker.kind !== 'item' && marker.kind !== 'file') || typeof marker.itemId !== 'string') {
    return;
  }

  const replacement =
    marker.kind === 'item' && !mappings.has(marker.itemId)
      ? referenceMappings.get(marker.itemId)
      : mappings.get(marker.itemId);
  if (replacement === undefined && !stubUnknown) return;

  const customData = record(mapped.customData);
  mapped.customData = {
    ...customData,
    nix: {
      ...record(customData.nix),
      itemId: replacement ?? null,
    },
  };

  if (marker.kind === 'item' && isNixItemLink(value.link)) {
    mapped.link =
      replacement === undefined || replacement === null ? null : nixItemLink(replacement);
  }
  if (marker.kind === 'item' && value.type === 'card' && typeof value.itemId === 'string') {
    mapped.itemId = replacement ?? '';
  }

  if (marker.kind === 'file' && value.type === 'image') {
    mapped.fileId = replacement ?? null;
    if (replacement === undefined) mapped.status = 'error';
    if (typeof value.imageItemId === 'string') {
      if (replacement === undefined) delete mapped.imageItemId;
      else mapped.imageItemId = replacement;
    }
  }
}

/** Keeps documents written by the temporary native canvas portable while they migrate. */
function remapTransitionalCanvasReference(
  value: Record<string, unknown>,
  mapped: Record<string, unknown>,
  mappings: ReadonlyMap<string, string>,
  stubUnknown: boolean,
  referenceMappings: ReadonlyMap<string, string | null>,
): void {
  if (
    value.type === 'card' &&
    typeof value.itemId === 'string' &&
    !hasCanonicalCanvasMarker(value, 'item')
  ) {
    const replacement = mappings.has(value.itemId)
      ? mappings.get(value.itemId)
      : referenceMappings.get(value.itemId);
    if (replacement !== undefined && replacement !== null) mapped.itemId = replacement;
    else if (stubUnknown) mapped.itemId = '';
    if (isNixItemLink(value.link)) {
      if (replacement !== undefined && replacement !== null) mapped.link = nixItemLink(replacement);
      else if (stubUnknown) mapped.link = null;
    }
  }

  if (
    value.type === 'image' &&
    typeof value.imageItemId === 'string' &&
    !hasCanonicalCanvasMarker(value, 'file')
  ) {
    const replacement = mappings.get(value.imageItemId);
    if (replacement !== undefined) mapped.imageItemId = replacement;
    else if (stubUnknown) delete mapped.imageItemId;
  }
}

function hasCanonicalCanvasMarker(value: Record<string, unknown>, kind: 'item' | 'file'): boolean {
  return (
    isRecord(value.customData) &&
    isRecord(value.customData.nix) &&
    value.customData.nix.kind === kind
  );
}

function isNixItemLink(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('nix://item/');
}

function nixItemId(href: string): string | null {
  try {
    const itemId = decodeURIComponent(href.slice('nix://item/'.length));
    return itemId.length === 0 ? null : itemId;
  } catch {
    return null;
  }
}

function nixItemLink(itemId: string): string {
  return `nix://item/${encodeURIComponent(itemId)}`;
}

function scopeOf(authorization: OperationItemAuthorization): TenantScope {
  return { tenantId: authorization.tenantId, principalId: authorization.principalId };
}

function assertStagedWrite(authorization: OperationItemAuthorization): void {
  if (!authorization.canWrite) {
    throw new ArchiveBodyError(
      'import.operation_read_only',
      'Core did not authorize this staged document body write.',
    );
  }
}

function nestedRecord(value: unknown, key: string): Record<string, unknown> {
  const outer = record(value);
  return record(outer[key]);
}

function record(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}
