import type { MirrorItem } from '@nix/sync-core/mirror';
import { createOfflineFileUrl } from '@nix/web-foundation/lib/offline-file-url';
import type { SqliteMirrorStore } from '@nix/sync-sqlite';
import { canChartBy, canGroupBy, canSectionBy, isDateShaped } from '@nix/structure-spec';

import {
  computeView,
  isComputedView,
  readStoredViews,
  withQueuedRequests,
  type ViewAnswer,
  type ViewRequest,
} from '@nix/view-compute';

import { datedNoteRoute, findDailyNote } from './daily-note';
import { dailySettingsWorkspace, readDailySettings, rememberDailySettings } from './daily-settings';
import { planWrite, type PlannedWrite } from './mirror-writes';
import { planViewWrite } from './view-writes';
import { closedByPassword, PROTECTED_SETTING, WORKSPACES_SETTING } from './workspace-closed';

/**
 * Core, answered from the iOS shell's synced copy. The API client's `fetch` goes through
 * `createMirrorFetch` there: the network first, the mirror when the network is gone (or when the
 * app opened offline). Reads the app needs to browse are answered, in Core's JSON shapes. Create,
 * rename, move, trash and property edits are queued for replay (see `mirror-writes.ts`) and
 * answered as Core would; everything else says plainly that it needs a connection. Nothing here
 * runs in a browser.
 */

export type MirrorReader = Pick<
  SqliteMirrorStore,
  | 'readItems'
  | 'resolveItemId'
  | 'listItems'
  | 'searchItems'
  | 'readWorkspaceList'
  | 'getSetting'
  | 'getCheckpoint'
  | 'setSetting'
  | 'enqueue'
  | 'listOutbox'
> & { subscribe(listener: () => void): () => void };

export interface MirrorFetchDeps {
  readonly inner: typeof fetch;
  /** The admitted mirror, or null when there is none (or admission is closed). */
  readonly store: () => MirrorReader | null;
  /** The principal the mirror belongs to, for computed reads that name the caller (`me`). */
  readonly principalId?: () => string | null;
  readonly readFile: (itemId: string, versionId: string) => Promise<Uint8Array | null>;
  readonly isBootOffline: () => boolean;
  /** Told whether the last call to Core got an answer, for the offline indicator. */
  readonly onReachability: (up: boolean) => void;
  readonly createBlobUrl?: (bytes: Uint8Array, mediaType: string) => string;
  /**
   * Told when an unlock succeeded. Core's change feed does not announce unlocks (a grant belongs to
   * one credential), so this device rebuilds the workspace from a fresh snapshot to see under it.
   */
  readonly onUnlocked?: (itemId: string) => void;
  /**
   * Told when Core accepted a change to an item or workspace. The copy only learns of it from the
   * next pass, so without one soon a connection lost in the meantime shows the old state offline.
   */
  readonly onWritten?: () => void;
}

type Json = Record<string, unknown>;

function storedViews(value: unknown) {
  const raw = isRecord(value) ? value : {};
  const views = readStoredViews(raw);
  // A missing default opens the document, or the first view if the document tab is hidden.
  const hideDocument = raw.hideDocument === true && views.length > 0;
  const mainView =
    views.find((view) => view.id === raw.default) ?? (hideDocument ? views[0] : undefined);
  return { views, hideDocument, mainView };
}

/** Core's ViewDefinition.CanRender uses the schema at the container, including inherited fields. */
function canRender(view: Json, fields: Map<string, Json>): boolean {
  const fieldType = (key: unknown): string => {
    const type = typeof key === 'string' ? fields.get(key)?.type : undefined;
    return typeof type === 'string' ? type : '';
  };
  switch (view.kind) {
    case 'board':
      return canGroupBy(fieldType(view.groupBy));
    case 'matrix':
      return canSectionBy(fieldType(view.groupBy)) && canSectionBy(fieldType(view.rowBy));
    case 'chart':
      return canChartBy(fieldType(view.groupBy));
    case 'calendar':
    case 'timeline':
      return isDateShaped(fieldType(view.dateProperty));
    case 'chat': {
      const role = fields.get('chat_role');
      const options = role?.options;
      return (
        role?.type === 'select' &&
        role.choiceSource == null &&
        Array.isArray(options) &&
        ['user', 'assistant', 'system'].every((option) => options.includes(option)) &&
        fieldType('chat_text') === 'text' &&
        fieldType('chat_created_at') === 'date' &&
        fieldType('chat_author') === 'text'
      );
    }
    default:
      return true;
  }
}

/** Small account-level reads the app makes at boot; kept from the last online run. */
export const REMEMBERED = new Set([
  '/api/v1/me',
  '/api/v1/me/preferences',
  '/api/v1/me/ui-settings',
  '/api/v1/me/workspace-arrangement',
]);
export { PROTECTED_SETTING, WORKSPACES_SETTING } from './workspace-closed';
export const rememberKey = (path: string): string => `offline.cache:${path}`;
const MAX_REMEMBERED_BYTES = 256 * 1024;
const MAX_OFFLINE_OPEN_BYTES = 150 * 1024 * 1024;
/** Files above this size are not downloaded for offline use; they stay online-only. */
export const MAX_OFFLINE_FILE_BYTES = 100 * 1024 * 1024;

/** Core's inline rule: only these are ever served as themselves (never html, svg or script types). */
const INLINE_TYPES =
  /^(image\/(png|jpeg|gif|webp|avif|heic|heif)|video\/(mp4|webm|quicktime)|audio\/(mpeg|mp4|aac|wav|ogg|flac|webm)|application\/pdf)$/;
const isInlineType = (mediaType: string): boolean => INLINE_TYPES.test(mediaType);

const GATEWAY_DOWN = new Set([502, 503, 504, 530]);

function problem(status: number, code: string, detail: string): Response {
  return new Response(
    JSON.stringify({ type: 'about:blank', title: detail, status, code, detail }),
    { status, headers: { 'Content-Type': 'application/problem+json' } },
  );
}

const json = (value: unknown): Response =>
  new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

const seqOf = (item: MirrorItem): bigint => {
  try {
    return BigInt(String(item.seq));
  } catch {
    return 0n;
  }
};

interface WorkspaceIndex {
  readonly byParent: Map<string | null, MirrorItem[]>;
}

function indexOf(items: MirrorItem[]): WorkspaceIndex {
  const byParent = new Map<string | null, MirrorItem[]>();
  for (const item of items) {
    if (item.lifecycleState !== 'active') continue;
    const siblings = byParent.get(item.parentId) ?? [];
    siblings.push(item);
    byParent.set(item.parentId, siblings);
  }
  for (const siblings of byParent.values())
    siblings.sort((a, b) => {
      const order = seqOf(a) - seqOf(b);
      return order !== 0n ? (order < 0n ? -1 : 1) : a.id.localeCompare(b.id);
    });
  return { byParent };
}

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function creationInput(payload: unknown): string {
  return JSON.stringify(payload, (_key, value: unknown) =>
    isRecord(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  );
}

/** A stored schema's properties in Core's response shape (stored entries omit empty fields). */
const definitions = (schema: Json | null): Json[] =>
  (isRecord(schema) && Array.isArray(schema.properties) ? schema.properties : [])
    .filter(
      (entry): entry is Json =>
        isRecord(entry) &&
        typeof entry.key === 'string' &&
        entry.key !== '' &&
        typeof entry.type === 'string',
    )
    .map((entry) => ({
      key: entry.key,
      label: typeof entry.label === 'string' && entry.label !== '' ? entry.label : entry.key,
      type: entry.type,
      options: Array.isArray(entry.options) ? entry.options : [],
      required: entry.required === true,
      ...(entry.unique === true ? { unique: true } : {}),
      choiceSource: entry.choiceSource ?? null,
      expression: entry.expression ?? null,
      aggregate: entry.aggregate ?? null,
      source: entry.source ?? null,
    }));

/**
 * A create sent online carries an idempotency key, so when the answer is lost after Core committed
 * the replay queued from the same request reuses it and Core de-duplicates.
 */
function withCreateKey(
  method: string,
  url: URL,
  init: RequestInit | undefined,
): RequestInit | undefined {
  if (
    method !== 'POST' ||
    typeof init?.body !== 'string' ||
    !/^\/api\/v1\/workspaces\/[^/]+\/items$/.test(url.pathname)
  )
    return init;
  try {
    const body: unknown = JSON.parse(init.body);
    return isRecord(body) && body.idempotencyKey === undefined
      ? { ...init, body: JSON.stringify({ ...body, idempotencyKey: crypto.randomUUID() }) }
      : init;
  } catch {
    return init;
  }
}

export function createMirrorFetch(deps: MirrorFetchDeps): typeof fetch {
  const stores = new WeakMap<
    MirrorReader,
    {
      indexes: Map<string, Promise<WorkspaceIndex>>;
      settings: Map<string, Promise<string | null>>;
    }
  >();

  function storeCache(store: MirrorReader) {
    const existing = stores.get(store);
    if (existing !== undefined) return existing;
    const indexes = new Map<string, Promise<WorkspaceIndex>>();
    const settings = new Map<string, Promise<string | null>>();
    const cache = { indexes, settings };
    stores.set(store, cache);
    store.subscribe(() => {
      indexes.clear();
      settings.clear();
    });
    return cache;
  }

  /**
   * A setting as last read, until the store changes. Which workspaces are closed is asked on
   * every offline request, and each ask was two reads of the shell's store.
   */
  function setting(store: MirrorReader, key: string): Promise<string | null> {
    const { settings } = storeCache(store);
    let value = settings.get(key);
    if (value === undefined) {
      value = store.getSetting(key);
      settings.set(key, value);
      // A failed read is not kept: the next ask tries again.
      value.catch(() => {
        if (settings.get(key) === value) settings.delete(key);
      });
    }
    return value;
  }

  function workspaceIndex(store: MirrorReader, workspaceId: string): Promise<WorkspaceIndex> {
    const { indexes } = storeCache(store);
    let index = indexes.get(workspaceId);
    if (index === undefined) {
      index = store.listItems(workspaceId).then(indexOf);
      indexes.set(workspaceId, index);
      index.catch(() => {
        if (indexes.get(workspaceId) === index) indexes.delete(workspaceId);
      });
    }
    return index;
  }

  const toItem = (item: MirrorItem, index: WorkspaceIndex): Json => ({
    id: item.id,
    workspaceId: item.workspaceId,
    parentId: item.parentId,
    type: item.type,
    title: item.title,
    defaultViewKind: storedViews(item.views).mainView?.kind ?? null,
    hasChildren: (index.byParent.get(item.id)?.length ?? 0) > 0,
    seq: item.seq,
    lifecycleState: item.lifecycleState,
    properties: item.properties,
    computed: item.computedProperties,
    noDelete: item.noDelete,
    noChildren: item.noChildren,
    ...(item.settings ? { settings: item.settings } : {}),
    managedBy: item.managedBy,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt ?? item.createdAt,
  });

  /**
   * The workspaces a password keeps closed on this device, whose items, search hits and files are
   * not served. The mirror keeps their data, so queued edits survive to be sent after an unlock.
   *
   * A workspace is closed when the cached list says so (protected, with no unlock still running by
   * the clock). Where the list does not state a workspace's password - the list is unreadable, or
   * has no entry for it - the separately recorded protected ids decide: a workspace recorded as
   * protected stays closed (its unlock state is unknown, so it is not trusted), and one that is
   * not recorded is open, so ordinary workspaces keep working offline. If the recorded ids are
   * present but unreadable, every workspace the list does not state is treated as closed. If they
   * were never recorded (a device that has not synced since this was added), nothing is known to
   * be protected and nothing is closed.
   */
  async function closedWorkspaceIds(store: MirrorReader): Promise<Set<string>> {
    const closed = new Set<string>();
    const stated = new Set<string>();
    try {
      const raw = await setting(store, WORKSPACES_SETTING);
      const parsed: unknown = raw === null ? [] : JSON.parse(raw);
      for (const entry of Array.isArray(parsed) ? parsed.filter(isRecord) : []) {
        const id = String(entry.id);
        stated.add(id);
        if (
          closedByPassword({
            passwordProtected: entry.passwordProtected === true,
            unlockedUntil: typeof entry.unlockedUntil === 'string' ? entry.unlockedUntil : null,
          })
        )
          closed.add(id);
      }
    } catch {
      /* An unreadable list states nothing; the recorded ids below decide. */
    }
    try {
      const recorded = await setting(store, PROTECTED_SETTING);
      if (recorded === null) return closed;
      const ids: unknown = JSON.parse(recorded);
      if (!Array.isArray(ids) || !ids.every((id): id is string => typeof id === 'string'))
        throw new Error('Invalid list of protected workspaces');
      for (const id of ids) if (!stated.has(id)) closed.add(id);
    } catch {
      for (const workspace of await store.readWorkspaceList())
        if (!stated.has(workspace.id)) closed.add(workspace.id);
    }
    return closed;
  }

  /** A closed workspace as the list shows it: its name and that it is locked, nothing else. */
  const closedEntry = (workspace: Json): Json => ({
    id: workspace.id,
    name: workspace.name,
    versionRetentionDays: 0,
    storageQuotaBytes: 0,
    createdAt: new Date(0).toISOString(),
    kind: workspace.kind === 'shared' ? 'shared' : 'personal',
    canRename: false,
    canManageMembers: false,
    canLeave: false,
    canUseDailyNotes: false,
    pendingInvitationId: null,
    lifecycleState:
      typeof workspace.lifecycleState === 'string' ? workspace.lifecycleState : 'active',
    archivedAt: null,
    membershipLocked: false,
    collaboration: false,
    passwordProtected: true,
    unlockedUntil: null,
  });

  async function cachedWorkspaces(store: MirrorReader): Promise<Json[]> {
    const closed = await closedWorkspaceIds(store);
    return (await readCachedWorkspaces(store)).map((workspace) =>
      closed.has(String(workspace.id)) ? closedEntry(workspace) : workspace,
    );
  }

  async function readCachedWorkspaces(store: MirrorReader): Promise<Json[]> {
    const listed = await store.readWorkspaceList();
    const missing = new Map(listed.map((workspace) => [workspace.id, workspace]));
    const raw = await store.getSetting(WORKSPACES_SETTING);
    let workspaces: Json[] = [];
    try {
      const parsed: unknown = raw === null ? [] : JSON.parse(raw);
      workspaces = Array.isArray(parsed) ? parsed.filter(isRecord) : [];
    } catch {
      /* An unreadable list falls back to the mirror's own names below. */
    }
    // Membership may have been refreshed just before a sync pass was interrupted. Old metadata
    // enriches only those workspaces that are still present, in its original order.
    const current = workspaces.filter((workspace) => missing.delete(String(workspace.id)));
    return [
      ...current,
      ...Array.from(missing.values(), (workspace) => ({
        id: workspace.id,
        name: workspace.name,
        versionRetentionDays: 0,
        storageQuotaBytes: 0,
        createdAt: new Date(0).toISOString(),
        kind: 'personal',
        canRename: false,
        canManageMembers: false,
        canLeave: false,
        canUseDailyNotes: false,
        pendingInvitationId: null,
        lifecycleState: 'active',
        archivedAt: null,
      })),
    ];
  }

  /** Resolve as Core does: nearer declarations override keys in place, and inherit:false stops the walk. */
  async function effectiveFields(
    store: MirrorReader,
    item: MirrorItem,
  ): Promise<Map<string, Json>> {
    const layers: Json[][] = [];
    const visited = new Set<string>();
    let current: MirrorItem | undefined = item;
    while (current !== undefined && !visited.has(current.id)) {
      visited.add(current.id);
      layers.push(definitions(current.schema));
      if (current.schema?.inherit === false) break;
      current =
        current.parentId === null ? undefined : (await store.readItems([current.parentId]))[0];
    }
    const fields = new Map<string, Json>();
    for (const layer of layers.reverse())
      for (const field of layer) fields.set(String(field.key), field);
    return fields;
  }

  /** `{ [key]: value }`, or nothing when the value is unknown (optional fields stay absent). */
  const withDefined = <K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> =>
    value === undefined ? {} : ({ [key]: value } as Record<K, V>);

  /** The caller's zone from the last preferences Core sent; undefined when never cached. */
  async function cachedTimeZone(store: MirrorReader): Promise<string | null | undefined> {
    const kept = await store.getSetting(rememberKey('/api/v1/me/preferences'));
    if (kept === null) return undefined;
    try {
      const zone = (JSON.parse(kept) as { timeZone?: unknown }).timeZone;
      return typeof zone === 'string' && zone !== '' ? zone : null;
    } catch {
      return undefined;
    }
  }

  /** Core's computed reads (queries, charts, calendar, habits), recalculated offline. */
  async function computed(store: MirrorReader, request: ViewRequest): Promise<Response | null> {
    // Checked first: every offline read comes through here, and the source below costs three
    // reads of the shell's store before a single route is tried.
    if (!isComputedView(request)) return null;
    const closed = await closedWorkspaceIds(store);
    const answered: ViewAnswer | null = await computeView(
      withQueuedRequests(
        {
          item: async (id) => {
            const found = (await store.readItems([id]))[0];
            return found?.lifecycleState === 'active' && !closed.has(found.workspaceId)
              ? found
              : undefined;
          },
          workspaceItems: async (workspaceId) =>
            closed.has(workspaceId)
              ? []
              : [...(await workspaceIndex(store, workspaceId)).byParent.values()].flat(),
          children: async (workspaceId, parentId) =>
            closed.has(workspaceId)
              ? []
              : ((await workspaceIndex(store, workspaceId)).byParent.get(parentId) ?? []),
          now: () => new Date(),
          ...withDefined('principalId', deps.principalId?.() ?? undefined),
          ...withDefined('timeZone', await cachedTimeZone(store)),
          workspaceIds: async () =>
            (await store.readWorkspaceList())
              .map((entry) => entry.id)
              .filter((id) => !closed.has(id)),
          workspaceComplete: async (id) => {
            if (closed.has(id)) return false;
            const checkpoint = await store.getCheckpoint(id);
            return !checkpoint.sealed && checkpoint.cursor !== null;
          },
          dailyNotesOnCalendar: async (id) => {
            const saved = await readDailySettings(store, id);
            return saved === null
              ? undefined
              : saved.settings.enabled && saved.settings.showOnCalendar;
          },
        },
        // Habit check-ins and completions still waiting to be sent show as Core will show them.
        async (workspaceId) =>
          (await store.listOutbox(workspaceId)).flatMap((operation) =>
            operation.kind === 'request'
              ? [
                  {
                    operationId: operation.operationId,
                    itemId: operation.itemId,
                    ...operation.payload,
                  },
                ]
              : [],
          ),
      ),
      request,
    );
    if (answered === null) return null;
    return 'body' in answered
      ? json(answered.body)
      : problem(answered.status, answered.code, answered.detail);
  }

  async function answer(store: MirrorReader, url: URL): Promise<Response | null> {
    const path = url.pathname;
    const query = url.searchParams;

    if (path === '/api/v1/search' && query.has('petWorkspaceId')) return null;

    const viewAnswer = await computed(store, { method: 'GET', url, body: null });
    if (viewAnswer !== null) return viewAnswer;

    if (REMEMBERED.has(path)) {
      const kept = await store.getSetting(rememberKey(path));
      return kept === null
        ? null
        : new Response(kept, { headers: { 'Content-Type': 'application/json' } });
    }
    if (path === '/api/v1/workspaces')
      return json({ items: await cachedWorkspaces(store), nextCursor: null });

    const workspaceMatch = /^\/api\/v1\/workspaces\/([^/]+)$/.exec(path);
    if (workspaceMatch?.[1] !== undefined) {
      const found = (await cachedWorkspaces(store)).find((entry) => entry.id === workspaceMatch[1]);
      return found === undefined
        ? problem(404, 'workspace.not_found', 'This workspace is not in the synced copy.')
        : json(found);
    }

    const closed = await closedWorkspaceIds(store);

    const dailyWorkspace = dailySettingsWorkspace(path);
    if (dailyWorkspace !== undefined) {
      if (
        closed.has(dailyWorkspace) ||
        !(await store.readWorkspaceList()).some((entry) => entry.id === dailyWorkspace)
      )
        return problem(404, 'workspaces.not_found', 'This workspace is unavailable.');
      const saved = await readDailySettings(store, dailyWorkspace);
      return saved === null ? null : json(saved.settings);
    }

    const listMatch = /^\/api\/v1\/workspaces\/([^/]+)\/items$/.exec(path);
    if (listMatch?.[1] !== undefined) {
      if (closed.has(listMatch[1]))
        return problem(404, 'workspaces.not_found', 'This workspace is locked.');
      const index = await workspaceIndex(store, listMatch[1]);
      const siblings = index.byParent.get(query.get('parentId') ?? null) ?? [];
      const limit = Math.max(1, Math.min(Number(query.get('limit') ?? 50), 200));
      // Core cursors carry the last sibling sequence. The previous page may have come from Core.
      const cursor = query.get('cursor')?.trim();
      const after = cursor && /^[+-]?\d+$/.test(cursor) ? BigInt(cursor) : null;
      const first = after === null ? 0 : siblings.findIndex((item) => seqOf(item) > after);
      const page = first < 0 ? [] : siblings.slice(first, first + limit);
      const last = page.at(-1);
      return json({
        items: page.map((item) => toItem(item, index)),
        nextCursor: last !== undefined && first + limit < siblings.length ? String(last.seq) : null,
      });
    }

    if (path === '/api/v1/search') {
      const needle = (query.get('q') ?? '').trim();
      const limit = Number(query.get('limit')) || 20;
      const hits: MirrorItem[] = [];
      if (needle.length >= 2)
        for (const workspace of await store.readWorkspaceList())
          if (!closed.has(workspace.id))
            hits.push(...(await store.searchItems(workspace.id, needle)));
      return json({
        query: query.get('q') ?? '',
        results: hits.slice(0, limit).map((item) => ({
          id: item.id,
          workspaceId: item.workspaceId,
          type: item.type,
          title: item.title,
          parentId: item.parentId,
          updatedAt: item.updatedAt ?? item.createdAt,
        })),
        limit,
        truncated: hits.length > limit,
      });
    }

    const itemMatch =
      /^\/api\/v1\/items\/([^/]+)(?:\/(schema|views|lock|file\/download|file\/thumbnail|file))?$/.exec(
        path,
      );
    if (itemMatch?.[1] === undefined) return null;
    const item = (await store.readItems([itemMatch[1]]))[0];
    if (item?.lifecycleState !== 'active' || closed.has(item.workspaceId))
      return problem(404, 'item.not_found', 'This item is not in the synced copy.');
    const part = itemMatch[2];

    if (part === undefined)
      return json(toItem(item, await workspaceIndex(store, item.workspaceId)));

    if (part === 'lock')
      return json({
        locked: item.locked,
        unlockedUntil: null,
        lockItemId: null,
        selfLocked: false,
      });

    if (part === 'schema') {
      // Core's rules (SchemaResolver): walk from the item outwards, nearer wins per key and keeps
      // the farther position, an item declaring `inherit: false` is the last to contribute.
      // shortcut: choice sources, formulas and rollups are passed through as stored, not
      // re-validated. Upgrade if offline forms look wrong.
      const own = definitions(item.schema);
      const inherit = !isRecord(item.schema) || item.schema.inherit !== false;
      const properties = await effectiveFields(store, item);
      return json({ properties: [...properties.values()], declared: own, inherit });
    }

    if (part === 'views') {
      const { views, hideDocument, mainView } = storedViews(item.views);
      const fields =
        views.length > 0 ? await effectiveFields(store, item) : new Map<string, Json>();
      return json({
        views,
        unrenderable: views.filter((view) => !canRender(view, fields)).map((view) => view.id),
        default: mainView?.id ?? 'document',
        hideDocument,
        version: item.viewsVersion ?? null,
      });
    }

    // file: the one version the copy holds, as Core's file record.
    if (part === 'file') {
      const stored = item.file;
      if (stored === null || item.locked)
        return problem(404, 'file.not_found', 'This file is not in the synced copy.');
      const version = {
        id: stored.versionId,
        // shortcut: only the current version is mirrored, so history reads as version 1.
        version: 1,
        fileName: stored.fileName,
        mediaType: stored.mediaType,
        byteLength: stored.byteLength,
        sha256: stored.sha256,
        previewable: isInlineType(stored.mediaType),
        pixelWidth: null,
        pixelHeight: null,
        createdAt: item.createdAt,
        current: true,
        thumbnail: null,
      };
      return json({
        itemId: item.id,
        workspaceId: item.workspaceId,
        current: version,
        versions: [version],
      });
    }

    // file/download and file/thumbnail: a capability whose url is a blob of the downloaded bytes.
    const file = item.file;
    const wanted = query.get('versionId');
    if (file === null || item.locked || (wanted !== null && wanted !== file.versionId))
      return problem(404, 'file.not_found', 'This file version is not in the synced copy.');
    // Only the full file is stored. An image stands in for its thumbnail; anything else has none,
    // which is Core's own answer for a file without one.
    if (
      part === 'file/thumbnail' &&
      !(file.mediaType.startsWith('image/') && isInlineType(file.mediaType))
    )
      return problem(404, 'file.not_found', 'This file has no thumbnail in the synced copy.');
    // shortcut: the shell hands a file over as one base64 message, so opening it costs several
    // times its size in memory and a large one would end the page. Serve it from the shell by URL
    // (a scheme handler) to lift this.
    if (file.byteLength > MAX_OFFLINE_OPEN_BYTES)
      return problem(
        503,
        'offline.unavailable',
        'This file is too large to open offline. Connect to open it.',
      );
    if (file.byteLength > MAX_OFFLINE_FILE_BYTES)
      return problem(
        503,
        'offline.unavailable',
        'This file is too large to keep offline. Connect to open it.',
      );
    const bytes = await deps.readFile(item.id, file.versionId);
    if (deps.store() !== store)
      return problem(404, 'file.not_found', 'This file version is not in the synced copy.');
    if (bytes === null)
      return problem(
        503,
        'offline.unavailable',
        'This file has not been downloaded to this device yet.',
      );
    // Core's download rule: the stored type and inline only for a preview of a previewable type;
    // anything else is an attachment, so an uploaded html file never becomes a document here.
    const inline =
      part === 'file/thumbnail' ||
      (query.get('preview') === 'true' && isInlineType(file.mediaType));
    const servedType = inline ? file.mediaType : 'application/octet-stream';
    const expires = Date.now() + 60_000;
    const blobUrl =
      deps.createBlobUrl?.(bytes, servedType) ??
      createOfflineFileUrl(new Blob([bytes.slice().buffer], { type: servedType }), expires);
    const expiresAt = new Date(expires).toISOString();
    // shortcut: the thumbnail's size is not known without decoding the image, and the app reads
    // only its bytes; give real dimensions if a screen ever lays out by them.
    if (part === 'file/thumbnail')
      return json({ url: blobUrl, expiresAt, width: 1, height: 1, byteLength: file.byteLength });
    return json({
      url: blobUrl,
      expiresAt,
      fileName: file.fileName,
      mediaType: servedType,
      byteLength: file.byteLength,
      sha256: file.sha256,
      inline,
      unscanned: true,
      noSniff: true,
    });
  }

  /** Queues a supported write for replay and answers with the item as Core would. */
  async function write(store: MirrorReader, plan: PlannedWrite): Promise<Response> {
    const { indexes } = storeCache(store);
    // A workspace a password has closed takes no new edits on this device either: nothing of it is
    // shown, so nothing should be typed into it. What is already queued stays queued.
    const closed = await closedWorkspaceIds(store);
    const target =
      plan.kind === 'create'
        ? plan.workspaceId
        : (await store.readItems([plan.itemId]))[0]?.workspaceId;
    if (target !== undefined && closed.has(target))
      return problem(
        423,
        'workspaces.locked',
        'This workspace is locked. Unlock it to make changes.',
      );
    const respondWith = async (itemId: string, status = 200): Promise<Response> => {
      indexes.clear();
      const found = (await store.readItems([itemId]))[0];
      return found === undefined
        ? problem(404, 'item.not_found', 'This item is not in the synced copy.')
        : new Response(
            JSON.stringify(toItem(found, await workspaceIndex(store, found.workspaceId))),
            {
              status,
              headers: { 'Content-Type': 'application/json' },
            },
          );
    };
    // A temporary id that has since been replaced by the server's resolves to the real item.
    const real = async (id: string | null): Promise<string | null> =>
      id === null ? null : ((await store.readItems([id]))[0]?.id ?? id);
    try {
      if (plan.kind === 'create') {
        const operationId = plan.key ?? crypto.randomUUID();
        const itemId = crypto.randomUUID();
        const payload = {
          type: plan.type,
          title: plan.title,
          parentId: await real(plan.parentId),
          ...(plan.properties === undefined ? {} : { properties: { ...plan.properties } }),
        };
        try {
          await store.enqueue(plan.workspaceId, { kind: 'create', operationId, itemId, payload });
        } catch (error) {
          // SQLite serializes concurrent retries. Only the matching creation may reuse its result.
          const queued = (await store.listOutbox(plan.workspaceId)).find(
            (entry) => entry.operationId === operationId,
          );
          if (queued === undefined) throw error;
          return queued.kind === 'create' &&
            creationInput(queued.payload) === creationInput(payload)
            ? await respondWith(queued.itemId, 201)
            : problem(
                409,
                'items.idempotency_conflict',
                'This request UUID belongs to a different creation.',
              );
        }
        return await respondWith(itemId, 201);
      }
      const item = (await store.readItems([plan.itemId]))[0];
      if (item === undefined)
        return problem(404, 'item.not_found', 'This item is not in the synced copy.');
      if (plan.kind === 'request') {
        await store.enqueue(item.workspaceId, {
          operationId: plan.operationId,
          itemId: item.id,
          expectedRevision: null,
          kind: 'request',
          payload: {
            method: plan.method,
            path: plan.path,
            ...(plan.body === undefined ? {} : { body: plan.body }),
          },
        });
        if ('reread' in plan.answer) {
          indexes.clear();
          return (
            (await answer(store, new URL(plan.answer.reread, globalThis.location.origin))) ??
            problem(404, 'item.not_found', 'This item is not in the synced copy.')
          );
        }
        return plan.answer.status === 204
          ? new Response(null, { status: 204 })
          : json(plan.answer.body);
      }
      const base = {
        operationId: crypto.randomUUID(),
        itemId: item.id,
        expectedRevision: item.revision,
      };
      if (plan.kind === 'rename')
        await store.enqueue(item.workspaceId, {
          ...base,
          kind: 'rename',
          payload: { title: plan.title },
        });
      else if (plan.kind === 'move')
        await store.enqueue(item.workspaceId, {
          ...base,
          kind: 'move',
          payload: { parentId: await real(plan.parentId), afterId: await real(plan.afterId) },
        });
      else if (plan.kind === 'properties')
        await store.enqueue(item.workspaceId, {
          ...base,
          kind: 'properties',
          payload: { changes: { ...plan.changes } },
        });
      else {
        await store.enqueue(item.workspaceId, { ...base, kind: 'archive', payload: {} });
        indexes.clear();
        return new Response(null, { status: 204 });
      }
      return await respondWith(item.id);
    } catch (error) {
      return problem(
        403,
        'offline.not_allowed',
        error instanceof Error && error.message !== ''
          ? `${error.message}. This change was not made offline.`
          : 'This change cannot be made offline.',
      );
    }
  }

  /** Local ids the server has since replaced, found in a request's path, query and body. */
  async function withServerIds(
    store: MirrorReader,
    url: URL,
    init: RequestInit | undefined,
  ): Promise<{ url: URL; init: RequestInit | undefined } | null> {
    const map = new Map<string, string>();
    const resolve = async (id: string | null): Promise<void> => {
      if (id === null || map.has(id) || !/^[0-9a-fA-F-]{36}$/.test(id)) return;
      const found = (await store.readItems([id]))[0];
      if (found !== undefined && found.id !== id) map.set(id, found.id);
    };
    const body = typeof init?.body === 'string' ? init.body : null;
    let parsed: Json | null = null;
    try {
      const value: unknown = body === null ? null : JSON.parse(body);
      parsed = isRecord(value) ? value : null;
    } catch {
      /* A body that is not JSON carries no ids of ours. */
    }
    for (const segment of url.pathname.split('/')) await resolve(segment);
    await resolve(url.searchParams.get('parentId'));
    for (const key of ['parentId', 'afterId'])
      await resolve(typeof parsed?.[key] === 'string' ? parsed[key] : null);
    if (map.size === 0) return null;
    const next = new URL(url);
    next.pathname = url.pathname
      .split('/')
      .map((segment) => map.get(segment) ?? segment)
      .join('/');
    const parent = map.get(url.searchParams.get('parentId') ?? '');
    if (parent !== undefined) next.searchParams.set('parentId', parent);
    if (parsed !== null && init !== undefined) {
      let changed = false;
      for (const key of ['parentId', 'afterId']) {
        const value = parsed[key];
        const id = typeof value === 'string' ? map.get(value) : undefined;
        if (id !== undefined) {
          parsed[key] = id;
          changed = true;
        }
      }
      if (changed) return { url: next, init: { ...init, body: JSON.stringify(parsed) } };
    }
    return { url: next, init };
  }

  function remember(store: MirrorReader, path: string, response: Response): void {
    if (!REMEMBERED.has(path) || !response.ok) return;
    void response
      .clone()
      .text()
      .then((text) =>
        text.length <= MAX_REMEMBERED_BYTES ? store.setSetting(rememberKey(path), text) : undefined,
      )
      .catch(() => undefined);
  }

  return async (input, sentInit) => {
    const headers = new Headers(
      sentInit?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    if (headers.has('X-Nix-Pet-Plan-Request'))
      return deps.isBootOffline()
        ? problem(503, 'offline.unavailable', 'This prepared change needs a connection.')
        : deps.inner(input, sentInit);
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      globalThis.location.origin,
    );
    const method = (
      sentInit?.method ?? (input instanceof Request ? input.method : 'GET')
    ).toUpperCase();
    const computedPost = method === 'POST' && isComputedView({ method, url });
    const init = withCreateKey(method, url, sentInit);
    if (url.origin !== globalThis.location.origin) return deps.inner(input, init);
    if (!url.pathname.startsWith('/api/v1/'))
      // Opened on the synced copy the session is a placeholder: nothing else may reach the network.
      return deps.isBootOffline()
        ? problem(503, 'offline.unavailable', 'This is not available offline.')
        : deps.inner(input, init);

    // An old parent id can yield a successful but empty list, so resolve it before either read.
    const parent = url.searchParams.get('parentId');
    if (method === 'GET' && parent !== null) {
      const workspace = /^\/api\/v1\/workspaces\/([^/]+)\/items$/.exec(url.pathname)?.[1];
      const store = deps.store();
      if (workspace !== undefined && store !== null) {
        const resolved = await store.resolveItemId(workspace, parent).catch(() => parent);
        if (resolved !== parent) {
          url.searchParams.set('parentId', resolved);
          input = input instanceof Request ? new Request(url, input) : url.href;
        }
      }
    }
    const daily = method === 'PUT' ? datedNoteRoute(url.pathname) : null;
    const settingsWorkspace = dailySettingsWorkspace(url.pathname);
    const settingsStore = settingsWorkspace === undefined ? null : deps.store();
    let unreachable: Response | null = null;
    if (!deps.isBootOffline()) {
      try {
        let response = await deps.inner(input, init);
        const store = deps.store();
        if (
          store !== null &&
          !(input instanceof Request) &&
          [400, 404, 409, 422].includes(response.status)
        ) {
          const swapped = await withServerIds(store, url, init).catch(() => null);
          if (swapped !== null) response = await deps.inner(swapped.url.href, swapped.init);
        }
        if (!(
          (method === 'GET' || daily !== null || computedPost) &&
          GATEWAY_DOWN.has(response.status) &&
          deps.store() !== null
        )) {
          deps.onReachability(true);
          const unlocked = /^\/api\/v1\/items\/([^/]+)\/unlock$/.exec(url.pathname)?.[1];
          if (method === 'POST' && response.ok && unlocked !== undefined)
            deps.onUnlocked?.(unlocked);
          if (
            method !== 'GET' &&
            response.ok &&
            /^\/api\/v1\/(items|workspaces)\//.test(url.pathname) &&
            !/\/query(\/aggregate)?$/.test(url.pathname)
          )
            deps.onWritten?.();
          const current = deps.store();
          if (
            settingsWorkspace !== undefined &&
            current !== null &&
            current === settingsStore &&
            (method === 'GET' || (method === 'PUT' && response.ok))
          )
            await rememberDailySettings(current, settingsWorkspace, response).catch(
              () => undefined,
            );
          if (current !== null && method === 'GET') remember(current, url.pathname, response);
          return response;
        }
        unreachable = response;
      } catch (error) {
        if (
          init?.signal?.aborted === true ||
          (error as { name?: unknown } | null)?.name === 'AbortError'
        )
          throw error;
        deps.onReachability(false);
        if (deps.store() === null) throw error;
      }
      if (unreachable !== null) deps.onReachability(false);
    }

    const store = deps.store();
    if (store === null) {
      return unreachable ?? problem(503, 'offline.unavailable', 'Nix cannot reach the server.');
    }
    if (daily !== null) {
      const workspace = (await cachedWorkspaces(store)).find(
        (entry) => entry.id === daily.workspace,
      );
      if (workspace?.canUseDailyNotes !== true || workspace.lifecycleState !== 'active')
        return problem(
          404,
          'workspaces.not_found',
          'Daily notes are unavailable in this workspace.',
        );
      if ((await readDailySettings(store, daily.workspace))?.settings.enabled === false)
        return problem(
          409,
          'workspaces.daily_notes_disabled',
          'Daily notes are switched off for this workspace.',
        );
      const found = await findDailyNote(
        (ids) => store.readItems(ids),
        daily.workspace,
        daily.day,
      ).catch(() => 'unavailable' as const);
      if (found === 'locked')
        return problem(
          423,
          'workspaces.daily_note_locked',
          'Unlock this daily note or its folder to open it.',
        );
      if (found === 'trash')
        return problem(
          409,
          'workspaces.daily_note_in_trash',
          'Restore this daily note or its folder from Trash to open it.',
        );
      if (found === 'unavailable')
        return problem(
          503,
          'offline.unavailable',
          'Connect to open this day. Its daily note is not available in the synced copy.',
        );
      return json({ itemId: found.itemId, created: false });
    }
    if (method !== 'GET') {
      let body: unknown = null;
      try {
        body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      } catch {
        /* An unreadable body is not a write we can queue. */
      }
      if (computedPost) {
        const read = await computed(store, { method: 'POST', url, body }).catch(() => null);
        return read ?? problem(503, 'offline.unavailable', 'This query needs a connection.');
      }
      const plan =
        planWrite(method, url.pathname, body) ??
        (await planViewWrite(store, method, url.pathname, body, async (path) => {
          const read = await computed(store, {
            method: 'GET',
            url: new URL(path, url.origin),
            body: null,
          });
          return read?.ok === true ? ((await read.json()) as unknown) : null;
        }).catch(() => null));
      return plan === null
        ? problem(
            503,
            'offline.read_only',
            'You are offline. This change needs a connection and was not made.',
          )
        : write(store, plan);
    }
    const local = await answer(store, url).catch(() => null);
    return (
      local ?? unreachable ?? problem(503, 'offline.unavailable', 'This is not available offline.')
    );
  };
}
