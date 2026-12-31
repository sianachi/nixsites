import * as editFields from './structure/edit-fields.js';
import { z } from 'zod';
import { destinationLabels, destinationPath, workspaceDestination } from './call-shortcuts.js';
import { batchReceipt } from './batch-receipt.js';
import { chatToolResult } from './call-results.js';
import { boundedActionReader } from './read/action.js';
import {
  type CommandEndpoint,
  items,
  NixApiError,
  type PropertyDefinition,
  petWeb,
  pets,
  search,
  structure,
  workspaces,
  workspaceQuery,
} from '@nix/api-client';
import {
  entriesSpecSchema,
  fieldsSpecSchema,
  formEditSpecSchema,
  recurrenceSpecSchema,
  structuredSpecSchema,
  validateSpec,
  viewSetupSpecSchema,
  removeViewSpecSchema,
  updateViewSpecSchema,
  blueprintSchema,
  validateBlueprint,
} from '@nix/structure-spec';
import type { CompanionPorts } from './ports.js';
import {
  actionParents,
  confineActionRun,
  findActions,
  compactGraph,
  compactActivity,
  hasWorkspaceResult,
  parseActionRun,
  runAction,
} from './action.js';
import { crossWorkspaceMove } from './move.js';
import { bodyEditOf, loadPreviewContext } from './context.js';
import {
  canReadOpaqueWorkspaceData,
  checkItem,
  hasProseBody,
  isPetItemWithheld,
  petSourceIds,
  requirePetItem,
  type StructureFingerprint,
} from './guards.js';
import { readStructure } from './structure/read-structure.js';
import { readView } from './structure/read-view.js';
import { boundedResultText } from './bounded-result.js';
import { boundedStructureRead } from './structure/read-output.js';
import * as updateView from './structure/update-view.js';
import { checkCustomProgram } from './custom-program.js';
import * as createStructured from './structure/create-structured.js';
import * as addView from './structure/add-view.js';
import * as createEntries from './structure/create-entries.js';
import * as addFields from './structure/add-fields.js';
import * as editForm from './structure/edit-form.js';
import * as setRecurrence from './structure/recurrence.js';
import {
  isReadCall,
  WebApprovalRequired,
  WorkspaceToolRefusal,
  workspaceToolSchema,
} from './tool-args.js';
import { MAX_WEB_READS_WITHOUT_CARD, webUrlKey } from './web-urls.js';
import { planBuild } from './blueprint/plan.js';
import { executeBuild } from './blueprint/build.js';
import {
  BULK_ROWS,
  aggregateListQuerySchema,
  emptyFieldLabels,
  fitNestedItems,
  listedRow,
  NEST_OPENS,
  NEST_ROWS,
  type ListedRow,
  bulkColumns,
  bulkListQuerySchema,
  listedItems,
} from './read/list-items.js';
import { anyUnderLock, MAX_LOCK_CHECKS, voiceRows } from './read/locks.js';
import { calendarRange, readCalendar } from './read/calendar.js';
import {
  prepareNoteScopedTool,
  checkNoteScopedItem,
  listNoteScopedItems,
  searchNoteScopedItems,
  type NoteToolScope,
} from './scope.js';
import {
  completedFlag,
  completeTask,
  planTaskCompletion,
  taskCompletionFingerprint,
} from './tasks/complete-task.js';

export { WorkspaceToolRefusal } from './tool-args.js';

// A call must leave room for the parent as well as every row it shares.
const VOICE_LIST_ROWS = MAX_LOCK_CHECKS - 1;

const SEARCH_STOP_WORDS = new Set([
  'the',
  'my',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'are',
]);

/** Core matches the whole query inside a title, so a natural phrase finds nothing. When it finds
 * nothing, search its longest words one by one and rank titles by how many words they hold. */
async function searchTitles(
  client: CompanionPorts['core'],
  query: string,
  workspaceId: string,
  requestOptions: { signal: AbortSignal; forceRefresh: boolean },
) {
  const found = await client.query(search.searchItems(query, 50, workspaceId), requestOptions);
  const words = [
    ...new Set(
      query
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((word) => word.length >= 3 && !SEARCH_STOP_WORDS.has(word)),
    ),
  ]
    .sort((a, b) => b.length - a.length)
    .slice(0, 3);
  if (found.results.length > 0 || words.length < 2) return found;
  const parts = await Promise.all(
    words.map((word) =>
      client.query(search.searchItems(word, 50, workspaceId), requestOptions).catch(() => null),
    ),
  );
  const merged = new Map<string, (typeof found.results)[number]>();
  for (const part of parts) for (const hit of part?.results ?? []) merged.set(hit.id, hit);
  const score = (title: string) =>
    words.filter((word) => title.toLowerCase().includes(word)).length;
  const results = [...merged.values()]
    .sort((a, b) => score(b.title ?? '') - score(a.title ?? ''))
    .slice(0, 20);
  return { ...found, results, truncated: found.truncated || parts.some((part) => part?.truncated) };
}

function parseJsonOrNull(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export interface RunOptions {
  /** Use bounded receipts for chat and plans, excluding unrelated workspace data. */
  chatReceipt?: boolean;
  toolId?: string;
  claimId?: string;
  fence?: StructureFingerprint;
  onProgress?: (completed: number, total: number) => void;
  scope?: NoteToolScope;
  /** The caller rechecks unbounded chart and aggregate contributors in Core before disclosure. */
  deferOpaqueViewSharingCheck?: boolean;
  /** Calls and shared MCP reads require complete sources for visibility and lock checks. */
  boundedVoiceRead?: boolean;
  /** Where a fact `remember` saves was learned, shown beside it in Settings > AI > Memory. */
  memorySource?: { kind: 'conversation' | 'message'; id: string; title: string; author: string };
  /** The owner approved this exact web search or page read on a card (a pet's own turn never sets it). */
  webApproved?: boolean;
  /** Addresses a read may take without a card (see knownWebUrls); absent means none, so every unapproved read is held. */
  webKnownUrls?: ReadonlySet<string>;
  /** Reads already run without a card in this turn. */
  webReadsWithoutCard?: number;
}

export interface WorkspaceToolOutcome {
  text: string;
  readOnly: boolean;
  touchedParents: (string | null)[];
  /** Whether this read returned anything from an item under a lock (its own or an ancestor's).
   * The web gate holds every later write in the same turn for the owner when it is true; writes
   * always report false. */
  lockedContent: boolean;
  /** A file read's picture, as a `data:image/...;base64` URL, sent beside `text`. */
  image?: string;
  sourceItemIds?: string[];
  unboundedSourceProvenance?: boolean;
}

/** The most memories the owner's settings hold; Core refuses more. */
const MAX_MEMORIES = 50;

/** Adds one fact to the owner's pet memory, the list Settings > AI > Memory shows and edits.
 * The settings document is saved at the revision just read, once more if another save won. */
async function remember(
  client: CompanionPorts['core'],
  fact: string,
  options: { signal: AbortSignal },
  source?: RunOptions['memorySource'],
): Promise<{ remembered: string; memoryId: string } | { remembered: string; alreadyKnown: true }> {
  const text = fact.trim().replace(/\s+/g, ' ');
  if (text.length > 280)
    throw new WorkspaceToolRefusal('A memory is one short sentence of at most 280 characters.');
  // Core refuses what the owner could not see in Settings; say why instead of failing the save.
  if (/[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Cn}\u2028\u2029]/u.test(text))
    throw new WorkspaceToolRefusal('A memory holds visible text only. Nothing was saved.');
  for (let attempt = 0; ; attempt += 1) {
    const { revision, settings } = await client.query(pets.settings(), options);
    if (settings.memoryMode === 'off')
      throw new WorkspaceToolRefusal(
        'The owner has turned memory off in Settings > AI. Nothing was saved.',
      );
    const known = settings.memories ?? [];
    if (known.some((memory) => memory.text.toLowerCase() === text.toLowerCase()))
      return { remembered: text, alreadyKnown: true };
    if (known.length >= MAX_MEMORIES)
      throw new WorkspaceToolRefusal(
        `Memory is full (${String(MAX_MEMORIES)} facts). Ask the owner to remove some in Settings > AI > Memory.`,
      );
    const memoryId = crypto.randomUUID();
    const memories = [
      ...known,
      {
        id: memoryId,
        text,
        createdAt: new Date().toISOString(),
        ...(source
          ? {
              source: {
                ...source,
                title: source.title.slice(0, 100),
                author: source.author.slice(0, 100),
              },
            }
          : {}),
      },
    ];
    try {
      await client.execute(pets.saveSettings(revision, { ...settings, memories }), options);
      return { remembered: text, memoryId };
    } catch (error) {
      if (attempt > 0 || !(error instanceof NixApiError) || error.status !== 409) throw error;
    }
  }
}

/** True when a read body carries no text, so the item's content is its children. */
function isBlankBody(body: unknown): boolean {
  const markdown = (body as { markdown?: unknown } | null)?.markdown;
  return typeof markdown === 'string' && markdown.trim() === '';
}

/** Execute only after the caller claims and approves this exact tool request. */
export async function runWorkspaceTool(
  ports: CompanionPorts,
  workspaceId: string,
  raw: string,
  signal: AbortSignal,
  options: RunOptions = {},
): Promise<WorkspaceToolOutcome> {
  const client = ports.core;
  const bodies = ports.bodies;
  if (raw.length > 40000) throw new Error('Tool arguments are too large.');
  const parsed = workspaceToolSchema.parse(JSON.parse(raw));
  const args = options.scope
    ? await prepareNoteScopedTool(ports, workspaceId, parsed, signal, options.scope)
    : parsed;

  const requestOptions = { signal, forceRefresh: true };
  let result: unknown;
  // The items a read returned content from, checked for a covering lock once the read is done.
  let unboundedReadProvenance = false;
  let opaqueViewRead = false;
  let readSourceIds: string[] = [];
  let contentSources: (string | null | undefined)[] = [];
  let image: string | undefined;
  let noteHref: string | undefined;
  let actionRead = false;
  const listedChildIds: string[] = [];
  let affectedItemIds: string[] = [];
  const check = (id: string) =>
    options.scope
      ? checkNoteScopedItem(ports, workspaceId, id, signal, options.scope)
      : checkItem(ports, workspaceId, id, signal);
  // A container with no body of its own: show what is inside so the model never calls it empty.
  const emptyBodyChildren = async (parentId: string) => {
    const schema = (await client.query(structure.effectiveSchema(parentId), requestOptions))
      .properties;
    const rows: ListedRow[] = [];
    let more = false;
    for await (const child of client.paginate(
      items.listItems(workspaceId, { parentId, pageSize: 50 }),
      requestOptions,
    )) {
      if (isPetItemWithheld(child)) continue;
      if (rows.length >= NEST_ROWS) {
        more = true;
        break;
      }
      listedChildIds.push(child.id);
      rows.push(listedRow(child, schema));
    }
    return { children: rows, ...(more ? { moreChildren: true } : {}) };
  };
  // A note with text and children: name the children so a fact the text lacks is looked for in them.
  const childFiles = async (parentId: string) => {
    const children: { id: string; title: string; type: string }[] = [];
    for await (const child of client.paginate(
      items.listItems(workspaceId, { parentId, pageSize: 50 }),
      requestOptions,
    )) {
      if (isPetItemWithheld(child)) continue;
      if (children.length >= NEST_ROWS) break;
      listedChildIds.push(child.id);
      children.push({ id: child.id, title: child.title, type: child.type });
    }
    return {
      children,
      childrenHint:
        'The note has children (see children). If the text lacks what was asked, read them.',
    };
  };
  // `total` and per-value `counts` for a listing, from Core's aggregate (never row counting).
  const listTally = async (
    parentId: string,
    fields: readonly PropertyDefinition[],
  ): Promise<{ total?: number; counts?: Record<string, Record<string, number>> }> => {
    if (!parentId) return {};
    try {
      if (!(await canReadOpaqueWorkspaceData(ports, workspaceId, signal))) return {};
      const run = (groupBy?: string) =>
        client.execute(
          workspaceQuery.aggregateWorkspaceQuery(workspaceId, {
            scope: { parentId, descendants: false },
            ...(groupBy ? { groupBy: { property: groupBy } } : {}),
            aggregate: { function: 'count' },
          }),
          requestOptions,
        );
      // shortcut: three choice fields per listing, more are read with an aggregate on request.
      const choice = fields.filter((f) => f.type === 'select' || f.type === 'checkbox').slice(0, 3);
      const [all, ...grouped] = await Promise.all([run(), ...choice.map((f) => run(f.key))]);
      const counts: Record<string, Record<string, number>> = {};
      choice.forEach((f, i) => {
        const groups = grouped[i]?.groups ?? [];
        if (groups.length > 0)
          counts[f.key] = Object.fromEntries(
            groups.map((g) => [g.label ?? g.key ?? 'none', g.count]),
          );
      });
      return {
        total: all.count,
        ...(Object.keys(counts).length > 0 ? { counts } : {}),
      };
    } catch {
      signal.throwIfAborted();
      return {};
    }
  };
  const rawSpec: unknown = args.specJson.trim() ? JSON.parse(args.specJson) : {};
  if (args.operation === 'build_blueprint') {
    const context = await loadPreviewContext(ports, workspaceId, args, signal, options.scope);
    if (options.fence === undefined || context.fingerprint !== options.fence)
      throw new WorkspaceToolRefusal(
        'The destination changed since you approved this. Review the design again before building.',
      );
    // Validate the raw spec before parsing it: validateBlueprint reports a wrong shape as
    // problems the model can fix, where blueprintSchema.parse would only throw.
    const report =
      context.blueprintReport ??
      validateBlueprint(rawSpec, {
        inheritedFields: context.inheritedFields,
        today: ports.clock.today(),
      });
    if (!report.ok)
      throw new WorkspaceToolRefusal(
        report.problems.map((problem) => `${problem.path}: ${problem.message}`).join('\n'),
      );
    const blueprint = blueprintSchema.parse(rawSpec);
    const plan = planBuild(blueprint, {
      parentId: args.parentId || null,
      sandboxExists: context.sandboxExists ?? false,
      clock: ports.clock,
      inheritedFields: context.inheritedFields,
    });
    const result = await executeBuild(ports, workspaceId, plan, signal, options.onProgress);
    return {
      text: JSON.stringify(result),
      readOnly: false,
      touchedParents: [args.parentId || null],
      lockedContent: false,
    };
  }
  // Scope guards supplement, never replace, permission checks in Core and collab. Check every
  // named item identity before loading schema, views, paths, or bodies.
  if (
    args.operation !== 'restore_item' &&
    ![
      'list_items',
      'search',
      'create_note',
      'create_structured',
      'create_entries',
      'add_fields',
      'edit_fields',
      'edit_form',
      'update_view',
      'remove_view',
      'workspace_link',
      'read_calendar',
      'remember',
      'find_action',
      'web_search',
      'web_read',
      'run_action',
    ].includes(args.operation)
  ) {
    await check(args.itemId);
  }
  // A move to another workspace names a parent there, which this workspace's check would refuse.
  const crossMove =
    args.operation === 'move_item'
      ? await crossWorkspaceMove(ports, workspaceId, args, signal)
      : undefined;
  if (args.parentId && !crossMove) await check(args.parentId);
  if (
    [
      'create_structured',
      'add_view',
      'create_entries',
      'add_fields',
      'edit_fields',
      'edit_form',
      'update_view',
      'remove_view',
      'set_recurrence',
    ].includes(args.operation)
  ) {
    const context = await loadPreviewContext(ports, workspaceId, args, signal, options.scope);
    if (options.fence === undefined || context.fingerprint !== options.fence)
      throw new WorkspaceToolRefusal(
        'The item changed since you approved this. Ask the companion to look again.',
      );
    if (context.problems.length > 0)
      throw new WorkspaceToolRefusal(context.problems.map((problem) => problem.message).join('\n'));
    if (args.operation === 'create_structured') {
      const report = validateSpec('create_structured', rawSpec, {
        inheritedFields: context.inheritedFields,
        today: ports.clock.today(),
      });
      if (!report.ok)
        throw new WorkspaceToolRefusal(
          report.problems.map((problem) => `${problem.path}: ${problem.message}`).join('\n'),
        );
      result = await createStructured.execute(
        ports,
        workspaceId,
        createStructured.compile(structuredSpecSchema.parse(rawSpec), {
          parentId: args.parentId || null,
          title: args.title,
          inheritedFields: context.inheritedFields,
        }),
        signal,
      );
    } else if (args.operation === 'add_view') {
      const existing = context.existing;
      if (existing === undefined) throw new Error('add_view preview context is missing.');
      const report = validateSpec('add_view', rawSpec, {
        inheritedFields: context.inheritedFields,
        existing,
        today: ports.clock.today(),
        checkProgram: checkCustomProgram,
      });
      if (!report.ok)
        throw new WorkspaceToolRefusal(
          report.problems.map((problem) => `${problem.path}: ${problem.message}`).join('\n'),
        );
      const steps = addView.compile(viewSetupSpecSchema.parse(rawSpec), {
        itemId: args.itemId,
        existing: {
          declared: existing.declared,
          effective: existing.effective,
          views: existing.views,
        },
      });
      result = await addView.execute(ports, steps, signal);
    } else if (args.operation === 'create_entries') {
      const spec = entriesSpecSchema.parse(rawSpec);
      // shortcut: first 50 children only and no allowDuplicates flag (the strict spec schema lives in structure-spec); a second copy needs a different title, move to a flag when that package can change.
      const doneKey = context.inheritedFields.find((field) => field.type === 'completion')?.key;
      // A key that must stay unique is filled by keyed upserts, so a re-read never duplicates a row.
      const uniqueKey = context.inheritedFields.find(
        (field) =>
          field.unique === true && spec.entries.some((entry) => entry.values?.[field.key] != null),
      )?.key;
      if (uniqueKey !== undefined)
        throw new WorkspaceToolRefusal(
          `'${uniqueKey}' must stay unique here, so add these rows with run_action BatchRecords, one row per entry as {"parentId","keyField":"${uniqueKey}","keyValue","title","properties"}: a row already there is updated, not duplicated. Nothing was added.`,
        );
      const wanted = new Set(spec.entries.map((entry) => entry.title.trim().toLowerCase()));
      for await (const child of client.paginate(
        items.listItems(workspaceId, { parentId: args.parentId, pageSize: 50 }),
        requestOptions,
      )) {
        const open = doneKey === undefined || child.properties[doneKey] !== true;
        if (isPetItemWithheld(child)) continue;
        if (open && wanted.has(child.title.trim().toLowerCase()))
          throw new WorkspaceToolRefusal(
            `${child.title} is already here (not done), so nothing was added. Tell the owner and ask before adding a second one; if they want two, give the new one a different title.`,
          );
      }
      result = await createEntries.execute(
        ports,
        workspaceId,
        args.parentId,
        spec,
        context.inheritedFields,
        signal,
      );
    } else if (args.operation === 'edit_fields') {
      if (!context.existing) throw new Error('edit_fields preview context is missing.');
      const report = validateSpec('edit_fields', rawSpec, {
        ...context,
        today: ports.clock.today(),
      });
      if (!report.ok)
        throw new WorkspaceToolRefusal(
          report.problems.map((problem) => problem.message).join('\n'),
        );
      const spec = fieldsSpecSchema.parse(rawSpec);
      result = await editFields.execute(
        ports,
        editFields.compile(spec, { itemId: args.itemId, existing: context.existing }),
        signal,
      );
    } else if (args.operation === 'add_fields') {
      const existing = context.existing;
      if (existing === undefined) throw new Error('add_fields preview context is missing.');
      const report = validateSpec('add_fields', rawSpec, {
        ...context,
        today: ports.clock.today(),
      });
      if (!report.ok)
        throw new WorkspaceToolRefusal(
          report.problems.map((p) => `${p.path}: ${p.message}`).join('\n'),
        );
      const spec = fieldsSpecSchema.parse(rawSpec);
      result = await addFields.execute(
        ports,
        addFields.compile(spec, { itemId: args.itemId, existing }),
        signal,
      );
    } else if (args.operation === 'update_view') {
      const existing = context.existing;
      if (existing === undefined) throw new Error('update_view preview context is missing.');
      const report = validateSpec('update_view', rawSpec, {
        ...context,
        today: ports.clock.today(),
        checkProgram: checkCustomProgram,
      });
      if (!report.ok)
        throw new WorkspaceToolRefusal(
          report.problems.map((p) => `${p.path}: ${p.message}`).join('\n'),
        );
      const spec = updateViewSpecSchema.parse(rawSpec);
      result = await updateView.execute(
        ports,
        updateView.compile(spec, { itemId: args.itemId, existing }),
        signal,
      );
    } else if (args.operation === 'remove_view') {
      const existing = context.existing;
      if (existing === undefined) throw new Error('remove_view preview context is missing.');
      const report = validateSpec('remove_view', rawSpec, {
        ...context,
        today: ports.clock.today(),
      });
      if (!report.ok)
        throw new WorkspaceToolRefusal(
          report.problems.map((p) => `${p.path}: ${p.message}`).join('\n'),
        );
      const spec = removeViewSpecSchema.parse(rawSpec);
      result = await updateView.execute(
        ports,
        updateView.compileRemove(spec, { itemId: args.itemId, existing }),
        signal,
      );
    } else if (args.operation === 'edit_form') {
      const existing = context.existing;
      if (existing === undefined) throw new Error('edit_form preview context is missing.');
      const report = validateSpec('edit_form', rawSpec, { ...context, today: ports.clock.today() });
      if (!report.ok)
        throw new WorkspaceToolRefusal(
          report.problems.map((p) => `${p.path}: ${p.message}`).join('\n'),
        );
      const spec = formEditSpecSchema.parse(rawSpec);
      const view = existing.views.find((candidate) => candidate.id === spec.viewId);
      if (view === undefined) throw new WorkspaceToolRefusal('The form view no longer exists.');
      result = await editForm.execute(
        ports,
        editForm.compile(spec, { itemId: args.itemId, existing, view }),
        signal,
      );
    } else {
      const existing = context.existing;
      if (existing === undefined) throw new Error('set_recurrence preview context is missing.');
      const report = validateSpec('set_recurrence', rawSpec, {
        ...context,
        today: ports.clock.today(),
      });
      if (!report.ok)
        throw new WorkspaceToolRefusal(
          report.problems.map((p) => `${p.path}: ${p.message}`).join('\n'),
        );
      const spec = recurrenceSpecSchema.parse(rawSpec);
      result = await setRecurrence.execute(ports, setRecurrence.compile(spec, args.itemId), signal);
    }
  }
  switch (args.operation) {
    case 'create_structured':
    case 'add_view':
    case 'create_entries':
    case 'edit_fields':
    case 'add_fields':
    case 'edit_form':
    case 'update_view':
    case 'remove_view':
    case 'set_recurrence':
      break;
    case 'restore_item': {
      // Ordinary item reads intentionally hide deleted rows. Establish the exact
      // target through Core's workspace-scoped trash query before restoring it.
      let found = false;
      let checked = 0;
      for await (const item of client.paginate(items.listTrash(workspaceId, 50), requestOptions)) {
        if (++checked > 500) break;
        if (item.id === args.itemId && item.workspaceId === workspaceId) {
          requirePetItem(item);
          found = true;
          break;
        }
      }
      if (!found)
        throw new WorkspaceToolRefusal(
          'The item was not found in this workspace’s first 500 trash entries. No restore was attempted.',
        );
      result = await client.execute(items.restoreItem(workspaceId, args.itemId), requestOptions);
      break;
    }
    case 'list_items': {
      const rawQuery = args.query.trim() ? parseJsonOrNull(args.query) : null;
      const aggregateQuery = aggregateListQuerySchema.safeParse(rawQuery);
      if (options.boundedVoiceRead && aggregateQuery.success && !aggregateQuery.data.list)
        throw new WorkspaceToolRefusal(
          'Calls cannot share totals without checking every contributing item. Ask to read the individual rows.',
        );
      const requestedSkip = z
        .int()
        .min(0)
        .max(100_000)
        .safeParse((rawQuery as { skip?: unknown } | null)?.skip ?? 0);
      if (!requestedSkip.success)
        throw new WorkspaceToolRefusal('Choose a whole number from 0 to 100000 for skip.');
      const offset = requestedSkip.data;
      if (options.scope) {
        if (
          options.boundedVoiceRead &&
          rawQuery !== null &&
          Object.keys(rawQuery as object).some((key) => key !== 'skip' && key !== 'depth')
        ) {
          throw new WorkspaceToolRefusal(
            'Calls can list the immediate children of a note without filters.',
          );
        }
        const scoped = await listNoteScopedItems(
          ports,
          workspaceId,
          args.parentId,
          signal,
          options.scope,
          { limit: options.boundedVoiceRead ? VOICE_LIST_ROWS : 50, skip: offset },
        );
        result = scoped.result;
        contentSources = [args.parentId, ...scoped.contentSources];
        break;
      }
      // `query` (JSON) asks for chosen columns only: a compact table, resumable with `skip`.
      let bulk;
      const rawDepth = (rawQuery as { depth?: unknown } | null)?.depth;
      let depth =
        typeof rawDepth === 'number' && rawDepth >= 2 ? Math.min(Math.floor(rawDepth), 3) : 1;
      const rawProps = (rawQuery as { properties?: unknown } | null)?.properties;
      // An empty column list means a plain listing, not an error.
      const depthOnly =
        rawQuery !== null &&
        Object.keys(rawQuery as object).every((key) => key === 'depth' || key === 'skip');
      if (rawQuery && !depthOnly && !(Array.isArray(rawProps) && rawProps.length === 0)) {
        if (aggregateQuery.success) {
          // An opaque total could count withheld items, so fail closed like read_view.
          if (!(await canReadOpaqueWorkspaceData(ports, workspaceId, signal)))
            throw new WorkspaceToolRefusal(
              'Nix could not verify that a total excludes withheld items. Read the rows instead.',
            );
          const { aggregate, filters, groupBy, descendants, list } = aggregateQuery.data;
          if (list) {
            // Filtered descendants may have one distinct container per row.
            const limit = options.boundedVoiceRead ? Math.floor(VOICE_LIST_ROWS / 2) : 100;
            const matched = await client
              .execute(
                workspaceQuery.runWorkspaceQuery(workspaceId, {
                  scope: { parentId: args.parentId, descendants },
                  ...(filters
                    ? { filters: filters.map((rule) => ({ ...rule, value: rule.value ?? null })) }
                    : {}),
                  limit,
                }),
                requestOptions,
              )
              .catch((reason: unknown) => {
                if (
                  reason instanceof NixApiError &&
                  (reason.status === 400 || reason.status === 422)
                )
                  throw new WorkspaceToolRefusal(
                    `Nix refused the query: ${reason.detail ?? reason.title ?? reason.message}`.slice(
                      0,
                      300,
                    ),
                  );
                throw reason;
              });
            const rows = options.boundedVoiceRead
              ? matched.results.slice(0, limit)
              : matched.results;
            const partial = matched.truncated || rows.length < matched.results.length;
            result = {
              columns: ['id', 'title', 'parentId'],
              rows: rows.map((r) => [r.id, r.title, r.containerId]),
              ...(partial ? { truncated: true } : {}),
              ...(partial && options.boundedVoiceRead
                ? {
                    hint: 'Narrow the filter to read more matching items without sharing unrelated rows.',
                  }
                : {}),
            };
            readSourceIds = rows.map((r) => r.id);
            contentSources = options.boundedVoiceRead
              ? [args.parentId, ...rows.map((r) => r.containerId)]
              : [args.parentId];
            break;
          }
          const folded = await client
            .execute(
              workspaceQuery.aggregateWorkspaceQuery(workspaceId, {
                scope: { parentId: args.parentId, descendants },
                ...(filters
                  ? { filters: filters.map((rule) => ({ ...rule, value: rule.value ?? null })) }
                  : {}),
                ...(groupBy ? { groupBy: { property: groupBy } } : {}),
                aggregate: {
                  function: aggregate.function,
                  ...(aggregate.property ? { property: aggregate.property } : {}),
                },
              }),
              requestOptions,
            )
            .catch((reason: unknown) => {
              if (reason instanceof NixApiError && (reason.status === 400 || reason.status === 422))
                throw new WorkspaceToolRefusal(
                  `Nix refused the aggregate: ${reason.detail ?? reason.title ?? reason.message}`.slice(
                    0,
                    300,
                  ),
                );
              throw reason;
            });
          result = {
            total: folded.total,
            count: folded.count,
            skipped: folded.skipped,
            groups: folded.groups.map(({ label, key, value, count }) => ({
              group: label ?? key,
              value,
              count,
            })),
            ...(folded.truncated ? { truncated: true } : {}),
          };
          contentSources = [args.parentId];
          break;
        }
        const parsedBulk = bulkListQuerySchema.safeParse(rawQuery);
        if (!parsedBulk.success)
          throw new WorkspaceToolRefusal(
            'list_items query must be JSON like {"properties":["key"],"skip":0} with 1 to 8 properties, or {"aggregate":{"function":"sum","property":"key"},"filters":[{"property":"status","operator":"not_equals","value":"Done"}],"groupBy":"key","descendants":true}.',
          );
        bulk = parsedBulk.data;
      }
      const skip = bulk?.skip ?? offset;
      const limit = options.boundedVoiceRead ? VOICE_LIST_ROWS : bulk ? BULK_ROWS : 50;
      const children = [];
      const positions: number[] = [];
      let truncated = false;
      let more = false;
      let scanned = 0;
      let withheld = 0;
      for await (const item of client.paginate(
        items.listItems(workspaceId, {
          parentId: args.parentId || undefined,
          pageSize: Math.min(50, limit),
        }),
        requestOptions,
      )) {
        if (scanned++ < skip) continue;
        if (scanned - skip > limit) {
          truncated = more = true;
          break;
        }
        if (!isPetItemWithheld(item)) {
          children.push(item);
          positions.push(scanned - 1);
        } else {
          truncated = true;
          withheld++;
        }
      }
      // Values are keyed by the container's effective schema; the workspace root has none, so
      // its rows carry identity only.
      const fields = args.parentId
        ? (await client.query(structure.effectiveSchema(args.parentId), requestOptions)).properties
        : [];
      readSourceIds = children.map((item) => item.id);
      // A container whose rows hold more rows is shown two levels deep at once, so the model does
      // not walk it one call at a time; an explicit depth (even 1) is respected.
      if (!bulk && rawDepth === undefined && args.parentId && children.some((c) => c.hasChildren))
        depth = 2;
      // Totals and per-value counts come from Core, so no pet counts rows by hand (best effort).
      const tally = bulk || options.boundedVoiceRead ? {} : await listTally(args.parentId, fields);
      if (!bulk && !options.boundedVoiceRead && depth > 1) {
        const opens = { left: NEST_OPENS };
        const nest = async (parent: string, levels: number): Promise<ListedRow[]> => {
          const schema = (await client.query(structure.effectiveSchema(parent), requestOptions))
            .properties;
          const rows: ListedRow[] = [];
          for await (const item of client.paginate(
            items.listItems(workspaceId, { parentId: parent, pageSize: 50 }),
            requestOptions,
          )) {
            if (rows.length >= NEST_ROWS) break;
            if (isPetItemWithheld(item)) continue;
            readSourceIds.push(item.id);
            const row = listedRow(item, schema);
            if (levels > 1 && item.hasChildren && opens.left-- > 0)
              row.children = await nest(item.id, levels - 1);
            rows.push(row);
          }
          return rows;
        };
        const rows = [];
        for (const item of children) {
          const row = listedRow(item, fields);
          if (item.hasChildren && opens.left-- > 0) row.children = await nest(item.id, depth - 1);
          rows.push(row);
        }
        const missing = emptyFieldLabels(children, fields);
        result = {
          ...fitNestedItems(rows, truncated),
          ...(more ? { nextSkip: skip + limit } : {}),
          ...tally,
          // A count only, so the pet can say some items are withheld without learning what they hold.
          ...(withheld > 0 ? { withheldFromPets: withheld } : {}),
          ...(missing.length > 0
            ? {
                fieldsWithoutValuesHere: missing,
                note: 'values are on deeper rows; list with depth 3',
              }
            : {}),
        };
        contentSources = [args.parentId];
        break;
      }
      result = bulk
        ? bulkColumns(
            children,
            positions,
            fields,
            bulk.properties,
            truncated,
            more ? skip + limit : undefined,
          )
        : {
            ...listedItems(children, fields, truncated),
            ...tally,
            ...(withheld > 0 && !options.boundedVoiceRead ? { withheldFromPets: withheld } : {}),
            ...(more ? { nextSkip: skip + limit } : {}),
          };
      contentSources = [args.parentId];
      break;
    }
    case 'remember': {
      result = await remember(client, args.markdown, requestOptions, options.memorySource);
      break;
    }
    case 'find_action':
      result = findActions(args.query);
      break;
    case 'web_search':
    case 'web_read': {
      const query = args.query.trim();
      const approved = options.webApproved === true;
      // A page address is a place the model can put workspace text, so an unapproved read goes only to an address
      // the conversation already holds, and only a few times a turn; anything else needs the owner's card.
      if (
        args.operation === 'web_read' &&
        !approved &&
        (!(
          options.webKnownUrls?.has(query) === true ||
          options.webKnownUrls?.has(webUrlKey(query)) === true
        ) ||
          (options.webReadsWithoutCard ?? 0) >= MAX_WEB_READS_WITHOUT_CARD)
      )
        throw new WebApprovalRequired();
      const endpoint: CommandEndpoint<Record<string, unknown>> =
        args.operation === 'web_read'
          ? petWeb.readWebPage(workspaceId, query, approved)
          : petWeb.searchWeb(workspaceId, query, approved);
      const page = await client.execute(endpoint, requestOptions).catch((reason: unknown) => {
        if (!(reason instanceof NixApiError)) throw reason;
        if (reason.status === 409) throw new WebApprovalRequired();
        if (reason.status === 403)
          throw new WorkspaceToolRefusal(
            'The owner has not let companions read the web in this workspace. Say so; do not try again.',
          );
        if (reason.status === 422 || reason.status === 502)
          throw new WorkspaceToolRefusal(
            `The web read failed: ${reason.detail ?? reason.title ?? reason.message}`.slice(0, 300),
          );
        throw reason;
      });
      // Whatever the web returned is outside content: marked as such, never a source Nix can vouch
      // for, so it counts as unbounded context (like run_action) and holds every later write in the turn.
      result = { untrustedExternalContent: true, ...page };
      actionRead = true;
      break;
    }
    case 'run_action': {
      const run = parseActionRun(args.query, args.specJson, workspaceId);
      await confineActionRun(client, run, workspaceId, check, signal);
      // A scoped MCP token cannot ask whether the entire workspace contains hidden items.
      // Limit it to results with complete evidence. Opaque actions still require the global check.
      const reader = isReadCall(args.operation, run.entry.id)
        ? boundedActionReader(run, workspaceId)
        : undefined;
      const opaqueAllowed =
        !(reader && options.boundedVoiceRead) &&
        (await canReadOpaqueWorkspaceData(ports, workspaceId, signal));
      if (!reader && !opaqueAllowed)
        throw new WorkspaceToolRefusal(
          'Nix could not verify that this action excludes withheld items. Use a specific item tool instead.',
        );
      if (!opaqueAllowed && run.entry.id === 'GetWorkspaceFreeSlots')
        run.call = { ...run.call, query: { ...run.call.query, includeSourceIds: true } };
      const response = await runAction(client, run, signal).catch((reason: unknown) => {
        // A 400/422 is a validation refusal, so nothing was written: say which field was wrong.
        // Core's reasons name fields and limits, never stored content. Other statuses stay uncertain.
        if (reason instanceof NixApiError && (reason.status === 400 || reason.status === 422)) {
          const fields = Object.entries(reason.validationErrors)
            .map(([field, messages]) => `${field}: ${messages.join(', ')}`)
            .join('; ');
          throw new WorkspaceToolRefusal(
            `Nix refused the request, so nothing was changed. ${[
              reason.detail ?? reason.title,
              fields,
            ]
              .filter(Boolean)
              .join(' ')}`.slice(0, 600),
          );
        }
        throw reason;
      });
      if (!opaqueAllowed && reader) {
        const bounded = reader(response);
        const sources = [...new Set(bounded.sources.filter((id): id is string => id !== null))];
        const visible = await Promise.allSettled(sources.map(check));
        signal.throwIfAborted();
        if (visible.some((item, i) => item.status !== 'fulfilled' || item.value.id !== sources[i]))
          throw new WorkspaceToolRefusal(
            'Nix could not verify that this result excludes withheld items. Try a smaller selection.',
          );
        result = bounded.result;
        contentSources = bounded.sources;
        break;
      }
      if (run.entry.id === 'BatchRecords') result = batchReceipt(run.call.body, response);
      else if (run.entry.id === 'UpsertRecord') {
        const saved = z
          .object({
            outcome: z.enum(['created', 'updated', 'unchanged']),
            item: z.object({ id: z.uuid() }),
          })
          .safeParse(response);
        result = saved.success
          ? { completed: true, id: saved.data.item.id, [saved.data.outcome]: 1 }
          : { complete: false, uncertain: true };
      } else
        result =
          hasWorkspaceResult(run) && (await canReadOpaqueWorkspaceData(ports, workspaceId, signal))
            ? run.entry.id === 'GetItemGraph'
              ? compactGraph(response)
              : run.entry.id === 'ListCollaborationActivity'
                ? compactActivity(workspaceId, response)
                : response
            : { completed: true, ...writeReceipt(response) };
      // An action cannot say which items its answer came from (POST queries and previews return
      // content too), so it is unbounded: Core re-checks the whole workspace before disclosure,
      // and the companion holds later writes (account.ts).
      actionRead = true;
      affectedItemIds = actionParents(run);
      break;
    }
    case 'workspace_link': {
      const destination = workspaceDestination.parse(args.query);
      const workspace = await client.query(workspaces.workspaceById(workspaceId), {
        signal,
        forceRefresh: true,
      });
      if (workspace.id !== workspaceId || workspace.lifecycleState !== 'active')
        throw new WorkspaceToolRefusal('The workspace is unavailable.');
      if (destination === 'daily' && !workspace.canUseDailyNotes)
        throw new WorkspaceToolRefusal(
          'Daily notes are unavailable here. Open your personal workspace and try again.',
        );
      result = {
        destination,
        ...(destination === 'daily'
          ? { notice: 'Opening this link creates today’s note if it does not exist.' }
          : {}),
        label: destinationLabels[destination],
        href: destinationPath(destination, workspaceId),
      };
      break;
    }
    case 'read_calendar': {
      const calendar = await readCalendar(
        ports,
        workspaceId,
        calendarRange(args.specJson),
        signal,
        options.boundedVoiceRead,
      );
      if (options.boundedVoiceRead) {
        contentSources = [
          ...calendar.containerIds,
          ...calendar.read.entries.map((entry) => entry.itemId),
        ];
      } else {
        contentSources = calendar.containerIds;
      }
      result = calendar.read;
      break;
    }
    case 'complete_task': {
      const plan = await planTaskCompletion(
        ports,
        workspaceId,
        args.itemId,
        completedFlag(args.specJson),
        signal,
      );
      if (options.fence === undefined || taskCompletionFingerprint(plan) !== options.fence)
        throw new WorkspaceToolRefusal(
          'The task changed since you approved this. Ask the companion to look again.',
        );
      result = await completeTask(ports, plan, signal);
      break;
    }
    case 'search': {
      if (options.scope) {
        const scoped = await searchNoteScopedItems(
          ports,
          workspaceId,
          args.query,
          signal,
          options.scope,
        );
        result = scoped.result;
        contentSources = scoped.contentSources;
        break;
      }
      if (!args.query.trim()) throw new Error('A search query is required.');
      if (z.uuid().safeParse(args.query.trim()).success) {
        const item = await check(args.query.trim());
        contentSources = [item.parentId];
        readSourceIds = [item.id];
        result = {
          results: [
            { id: item.id, workspaceId: item.workspaceId, title: item.title, type: item.type },
          ],
          truncated: false,
        };
        break;
      }
      // Items match a title or the words; passages also match by meaning, so a note that says
      // "holiday" answers a question about a trip.
      // A passage search that times out costs only its passages, never the item matches.
      const [found, passages] = await Promise.all([
        searchTitles(client, args.query, workspaceId, requestOptions),
        client
          .query(search.workspacePassages(args.query, workspaceId, 8), requestOptions)
          .catch((error: unknown) => {
            if (signal.aborted) throw error;
            return { passages: [] };
          }),
      ]);
      const workspaceHits = found.results.filter((item) => item.workspaceId === workspaceId);
      const sources = new Set<string>();
      const titles = options.boundedVoiceRead
        ? voiceRows(workspaceHits, (hit) => [hit.id, hit.parentId], sources)
        : workspaceHits;
      const parts = options.boundedVoiceRead
        ? voiceRows(passages.passages, (part) => [part.itemId], sources)
        : passages.passages;
      const visible = await petSourceIds(
        ports,
        workspaceId,
        [...titles.map((hit) => hit.id), ...parts.map((part) => part.itemId)],
        signal,
      );
      const hits = titles.filter((hit) => visible.has(hit.id));
      const excerpts = parts.filter((part) => visible.has(part.itemId));
      readSourceIds = hits.map((hit) => hit.id);
      contentSources = [
        ...hits.map((hit) => hit.parentId),
        ...excerpts.map((passage) => passage.itemId),
      ];
      result = {
        results: hits,
        truncated:
          found.truncated ||
          hits.length < workspaceHits.length ||
          parts.length < passages.passages.length,
        // shortcut: a count tied to the query lets a pet probe hidden titles, needs an owner decision and review.
        ...(!options.boundedVoiceRead && hits.length < workspaceHits.length
          ? { withheldFromPets: workspaceHits.length - hits.length }
          : {}),
        passages: excerpts,
      };
      break;
    }
    case 'create_note': {
      if (!args.title.trim()) throw new Error('A title is required.');
      const item = await client.execute(
        items.createItem(workspaceId, {
          type: 'note',
          title: args.title,
          parentId: args.parentId || null,
        }),
        requestOptions,
      );
      let appended: unknown;
      if (args.markdown) {
        try {
          appended = await bodies.append(item.id, args.markdown, signal);
        } catch {
          return {
            text: JSON.stringify({
              id: item.id,
              created: true,
              contentConfirmed: false,
              instruction:
                'Note created but content was not confirmed. Read this note before retrying. Do not create another note.',
            }),
            readOnly: false,
            touchedParents: [args.parentId || null],
            lockedContent: false,
          };
        }
      }
      const rawSyntaxNote = (appended as { rawSyntaxNote?: string } | undefined)?.rawSyntaxNote;
      result = {
        id: item.id,
        title: item.title,
        created: true,
        contentConfirmed: true,
        ...(rawSyntaxNote === undefined ? {} : { rawSyntaxNote }),
      };
      break;
    }
    default: {
      const item = await check(args.itemId);
      switch (args.operation) {
        case 'read_item':
          noteHref = `/w/${workspaceId}?item=${item.id}`;
          result = item;
          contentSources = [item.id];
          break;
        case 'read_canvas':
        case 'edit_canvas': {
          if (item.type !== 'canvas') throw new WorkspaceToolRefusal('This item is not a canvas.');
          if (ports.canvas === undefined) {
            // The canvas body lives in the collaboration service, which only server-side tools reach.
            result = {
              id: item.id,
              ...(args.operation === 'edit_canvas' ? { drawn: false } : {}),
              note: 'Drawing on a canvas needs server-side tools, which this install has not switched on. Nothing was changed. Say so, and offer to describe the drawing in words instead.',
            };
            break;
          }
          if (args.operation === 'read_canvas') {
            result = await ports.canvas.read(item.id, parseJsonOrNull(args.query) ?? {}, signal);
            contentSources = [item.id];
            break;
          }
          const done = await ports.canvas.edit(item.id, JSON.parse(args.specJson), signal);
          result = {
            id: item.id,
            drawn: true,
            summary: `Added ${String(done.added)}, changed ${String(done.changed)}, removed ${String(done.removed)} elements.`,
            receipt: { docId: done.docId, seq: done.seq },
          };
          break;
        }
        case 'look':
          // The renderer is Node-only, so only the companion's server tools take a picture.
          result = {
            id: item.id,
            picture: false,
            note: 'A picture is not available here. Read the structure with nix_read_structure or nix_read_view instead.',
          };
          break;
        case 'read_structure':
          result = await readStructure(ports, workspaceId, item.id, signal);
          contentSources = [item.id];
          break;
        case 'read_view': {
          const evidence = await readView(
            ports,
            workspaceId,
            item.id,
            args.query,
            signal,
            options.boundedVoiceRead,
            options.scope?.rootItemId,
          );
          result = evidence;
          contentSources = [
            item.id,
            ...evidence.results.flatMap((row) => [row.id, row.containerId]),
          ];
          unboundedReadProvenance = evidence.hasUnboundedProvenance;
          // Core must revalidate the unbounded workspace before external disclosure.
          // The result still carries the provenance flag so later writes need review.
          opaqueViewRead =
            options.deferOpaqueViewSharingCheck === true &&
            unboundedReadProvenance &&
            (evidence.source === 'chart' || evidence.totalCount !== null);
          break;
        }
        case 'search_note': {
          // Any root: a collection or folder has no body of its own but notes beneath it.
          const found = await client.query(
            search.notePassages(item.id, args.query, 8),
            requestOptions,
          );
          const visible = await petSourceIds(
            ports,
            workspaceId,
            found.passages.map((part) => part.itemId),
            signal,
          );
          const passages = found.passages.filter((part) => visible.has(part.itemId));
          result = { id: item.id, title: item.title, passages };
          contentSources = [item.id, ...passages.map((passage) => passage.itemId)];
          break;
        }
        case 'read_note':
        case 'append_note': {
          noteHref = `/w/${workspaceId}?item=${item.id}`;
          if (args.operation === 'read_note' && item.type === 'file') {
            if (!ports.files)
              throw new WorkspaceToolRefusal(
                'Files cannot be read here. Ask the owner to open it.',
              );
            const { image: picture, ...read } = await ports.files.read(item.id, signal);
            await check(item.id);
            result = { id: item.id, title: item.title, type: item.type, ...read };
            image = picture;
            contentSources = [item.id];
            break;
          }
          if (!hasProseBody(item.type))
            throw new Error('This operation supports note bodies only.');
          if (args.operation === 'read_note') {
            const body = await bodies.read(item.id, signal);
            // Notes that keep their data as fields (status, role, due date) have an empty body.
            const stored = (item as { properties?: Record<string, unknown> }).properties;
            result = {
              ...(body as object),
              ...(stored !== undefined && Object.keys(stored).length > 0
                ? { properties: stored }
                : {}),
              ...(item.hasChildren ? { hasChildren: true } : {}),
              ...(item.hasChildren
                ? isBlankBody(body)
                  ? await emptyBodyChildren(item.id)
                  : await childFiles(item.id)
                : {}),
            };
          } else result = await bodies.append(item.id, args.markdown, signal);
          if (args.operation === 'read_note') {
            await check(item.id);
            // Children named in the reply count as read, and under a note scope they are lock-checked like list_items rows.
            readSourceIds.push(...listedChildIds);
            contentSources = [item.id, ...(options.scope ? listedChildIds : [])];
          }
          break;
        }
        case 'replace_section':
        case 'replace_passage': {
          if (!hasProseBody(item.type))
            throw new WorkspaceToolRefusal(
              'Only a note body can be edited. No change was made.',
              'Only a note’s text can be edited this way, so nothing was edited.',
            );
          const edit = bodyEditOf(args);
          if (edit === undefined) throw new Error('A body edit is required.');
          if (!options.fence)
            throw new WorkspaceToolRefusal(
              'This edit has no approved preview. Review it again before editing.',
              'This edit had no approved preview, so nothing was edited.',
            );
          try {
            result = await bodies.applyEdit(item.id, edit, options.fence, signal);
          } catch (reason) {
            // A refusal can quote the note (the headings it has, how often a passage appears);
            // a successful edit returns counts only, so only a refusal needs the lock check.
            if (reason instanceof WorkspaceToolRefusal) {
              await check(item.id);
              reason.lockedContent = await anyUnderLock(ports, [item.id], signal);
            }
            throw reason;
          }
          break;
        }
        case 'rename_item':
          if (!args.title.trim()) throw new Error('A title is required.');
          result = await client.execute(
            items.renameItem(workspaceId, item.id, args.title),
            requestOptions,
          );
          break;
        case 'move_item':
          result = await client.execute(
            items.moveItem(workspaceId, item.id, {
              parentId: args.parentId || null,
              ...(crossMove ? { workspaceId: crossMove.workspaceId } : {}),
            }),
            requestOptions,
          );
          break;
        case 'set_properties': {
          if (item.parentId) affectedItemIds = [item.parentId];
          let review: structure.PropertyWriteReview | undefined = item.updatedAt
            ? { workspaceId, parentId: item.parentId, updatedAt: item.updatedAt }
            : undefined;
          if (args.specJson || options.fence) {
            const preview = await loadPreviewContext(
              ports,
              workspaceId,
              args,
              signal,
              options.scope,
            );
            if (!options.fence || !preview.propertyReview || preview.fingerprint !== options.fence)
              throw new WorkspaceToolRefusal(
                'The row or view changed. Read it again before applying the edit.',
              );
            review = preview.propertyReview;
          }
          const properties = z
            .record(z.string().max(160), z.unknown())
            .parse(JSON.parse(args.propertiesJson));
          try {
            result = await client.execute(
              structure.setItemProperties(
                item.id,
                properties,
                args.specJson ? true : undefined,
                review,
              ),
              requestOptions,
            );
          } catch (error) {
            if (
              error instanceof NixApiError &&
              error.status === 409 &&
              review &&
              ['items.properties_changed', 'views.version_conflict'].includes(error.code)
            )
              throw new WorkspaceToolRefusal(
                'The row or view changed. Nothing was saved. Read it again before applying the edit.',
              );
            throw error;
          }
          break;
        }
        case 'trash_item':
          await client.execute(items.deleteItem(workspaceId, item.id), requestOptions);
          result = { id: item.id, trashed: true };
          break;
      }
    }
  }
  const text =
    args.operation === 'read_structure' || args.operation === 'read_view'
      ? boundedStructureRead(args.operation, result)
      : boundedResultText(
          noteHref && typeof result === 'object' && result !== null
            ? { ...result, href: noteHref }
            : result,
        );
  const readOnly = isReadCall(args.operation, args.query);
  const lockedContent =
    readOnly &&
    ((unboundedReadProvenance && !opaqueViewRead) ||
      (await anyUnderLock(ports, contentSources, signal)));
  const sourceItemIds = [
    ...new Set([
      ...readSourceIds,
      ...contentSources.filter((id): id is string => typeof id === 'string'),
      ...affectedItemIds,
    ]),
  ];
  const outcome: WorkspaceToolOutcome = {
    lockedContent,
    sourceItemIds: sourceItemIds.slice(0, 128),
    unboundedSourceProvenance: unboundedReadProvenance || actionRead || sourceItemIds.length > 128,
    text,
    ...(image === undefined ? {} : { image }),
    readOnly,
    touchedParents: ['create_note', 'move_item', 'create_structured', 'create_entries'].includes(
      args.operation,
    )
      ? [args.parentId || null]
      : [
            'add_view',
            'update_view',
            'remove_view',
            'add_fields',
            'edit_fields',
            'edit_form',
            'set_recurrence',
          ].includes(args.operation)
        ? [args.itemId]
        : affectedItemIds,
  };
  if (options.chatReceipt) outcome.text = chatToolResult(args, outcome);
  return outcome;
}

/** Ids and counts the pet needs to chain a follow-up (create, then append); never a body or properties. */
function writeReceipt(response: unknown): Record<string, unknown> {
  if (typeof response !== 'object' || response === null) return {};
  const r = response as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of ['id', 'type', 'title', 'parentId', 'created', 'updated'])
    if (['string', 'number'].includes(typeof r[key])) out[key] = r[key];
  return out;
}
