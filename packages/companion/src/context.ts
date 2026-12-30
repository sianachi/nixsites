import { structure, views, type Item } from '@nix/api-client';
import type {
  Problem,
  StructureProperty,
  StructureView,
  ValidationReport,
} from '@nix/structure-spec';
import { parseStructureView } from './structure/view-configuration.js';
import type { BodyEdit, BodyEditPlan, CompanionPorts } from './ports.js';
import type { WorkspaceToolArgs } from './tool-args.js';
import {
  checkItem,
  hasProseBody,
  structureFingerprint,
  type StructureFingerprint,
} from './guards.js';
import { viewTargetSchema, WorkspaceToolRefusal } from './tool-args.js';
import { readView } from './structure/read-view.js';
import {
  automationForPreview,
  confineActionRun,
  parseActionRun,
  type ActionRun,
} from './action.js';
import { crossWorkspaceMove, type CrossWorkspaceMove } from './move.js';
import { prepareNoteScopedTool, checkNoteScopedItem, type NoteToolScope } from './scope.js';
import { validateBlueprint } from '@nix/structure-spec';
import { findSandbox, SANDBOX_TITLE } from './blueprint/sandbox.js';
import { anyUnderLock } from './read/locks.js';
import {
  completedFlag,
  planTaskCompletion,
  taskCompletionFingerprint,
  type TaskCompletionPlan,
} from './tasks/complete-task.js';

/** How far up the tree the destination path is walked before it is simply truncated: enough for
 * a preview to read as a breadcrumb, never a full-workspace crawl. */
const MAX_DESTINATION_DEPTH = 8;

export interface PreviewDestination {
  title: string;
  /** Ancestor titles only, root-most first, stopping at `MAX_DESTINATION_DEPTH`. */
  path: string[];
}

export interface PreviewExisting {
  declared: StructureProperty[];
  inherit: boolean;
  effective: StructureProperty[];
  views: StructureView[];
  defaultViewId?: string;
  hideDocument?: boolean;
  version?: string;
}

/** Everything a card (or `run.ts`, recomputing the same thing at execution time) needs to
 * preview or fence a structure write, gathered from fresh, `forceRefresh: true` reads made with
 * the caller's own client - never sent to the model (architecture 1.2). */
export interface PreviewContext {
  destination: PreviewDestination;
  viewName?: string;
  /** Owner preview of the exact row. Excludes unrelated columns and system metadata. */
  previousProperties?: Record<string, unknown>;
  propertyReview?: structure.PropertyWriteReview;
  existing?: PreviewExisting;
  itemValues?: Record<string, unknown>;
  inheritedFields: StructureProperty[];
  fingerprint: StructureFingerprint;
  problems: Problem[];
  warnings?: Problem[];
  blueprintReport?: ValidationReport;
  sandboxExists?: boolean;
  /** For a body edit (`replace_section`, `replace_passage`): what it would change. Absent when the
   * edit cannot be placed, in which case `problems` says why. */
  bodyEdit?: BodyEditPlan;
  /** A body edit the preview refused, whose problem text quotes a note under a lock (its
   * headings, say). The card reports it with the declined result, as a read would. */
  refusalQuotesLockedContent?: boolean;
  /** What a `complete_task` write will do, decided from the same reads the executor repeats. */
  taskCompletion?: TaskCompletionPlan;
  /** The request a `run_action` call would send, once it passed every check. */
  actionRun?: ActionRun;
  /** Set when a `move_item` leaves this workspace. */
  moveTo?: CrossWorkspaceMove;
}

/** The body edit a `replace_section` or `replace_passage` call names, from its flat arguments:
 * `query` is the heading or the text to find, `markdown` the new section or replacement text. */
export function bodyEditOf(args: WorkspaceToolArgs): BodyEdit | undefined {
  if (args.operation === 'replace_section')
    return { kind: 'section', heading: args.query, markdown: args.markdown };
  if (args.operation === 'replace_passage')
    return { kind: 'passage', find: args.query, replace: args.markdown };
  return undefined;
}

/** The fields this item inherits from its ancestors alone, backed out of the effective schema by
 * removing whatever the item declares itself - `EffectiveSchema` only carries the merged result
 * and the item's own declared set, not the inherited-only remainder `ValidationContext` wants. */
function inheritedOnly(
  effective: readonly StructureProperty[],
  declared: readonly StructureProperty[],
): StructureProperty[] {
  const declaredKeys = new Set(declared.map((property) => property.key));
  return effective.filter((property) => !declaredKeys.has(property.key));
}

async function destinationPath(
  ports: CompanionPorts,
  workspaceId: string,
  parentId: string,
  signal: AbortSignal,
  scope?: NoteToolScope,
): Promise<PreviewDestination> {
  const titles: string[] = [];
  let current: string | null = parentId;
  for (let depth = 0; depth < MAX_DESTINATION_DEPTH && current; depth += 1) {
    const item: Item = scope
      ? await checkNoteScopedItem(ports, workspaceId, current, signal, scope)
      : await checkItem(ports, workspaceId, current, signal);
    titles.unshift(item.title);
    if (item.id === scope?.rootItemId) break;
    current = item.parentId;
  }
  return { title: titles.at(-1) ?? 'Workspace root', path: titles };
}

async function itemDestination(
  ports: CompanionPorts,
  workspaceId: string,
  itemId: string,
  signal: AbortSignal,
  scope?: NoteToolScope,
): Promise<PreviewDestination> {
  const item = scope
    ? await checkNoteScopedItem(ports, workspaceId, itemId, signal, scope)
    : await checkItem(ports, workspaceId, itemId, signal);
  const parent =
    item.parentId && item.id !== scope?.rootItemId
      ? await destinationPath(ports, workspaceId, item.parentId, signal, scope)
      : { title: 'Workspace root', path: [] };
  return { title: item.title, path: [...parent.path, item.title] };
}

/**
 * Loads the fresh, browser-only context a structure operation is previewed or fenced against:
 * the target's or destination's current schema and views. Check each named item against
 * `workspaceId` before reading any associated data.
 *
 * Called twice for one write: once by the card before approval, to render the preview, and once
 * more by `run.ts` at execution time, to compare the fresh `fingerprint` against the one the
 * preview rendered (the `fence` in `RunOptions`).
 */
export async function loadPreviewContext(
  ports: CompanionPorts,
  workspaceId: string,
  args: WorkspaceToolArgs,
  signal: AbortSignal,
  scope?: NoteToolScope,
): Promise<PreviewContext> {
  if (scope) args = await prepareNoteScopedTool(ports, workspaceId, args, signal, scope);
  const requestOptions = { signal, forceRefresh: true };
  const check = (id: string) =>
    scope
      ? checkNoteScopedItem(ports, workspaceId, id, signal, scope)
      : checkItem(ports, workspaceId, id, signal);

  if (args.operation === 'build_blueprint') {
    const parent = args.parentId ? await check(args.parentId) : null;
    const sandbox = parent === null ? await findSandbox(ports, workspaceId, signal) : null;
    const destination = parent
      ? await destinationPath(ports, workspaceId, parent.id, signal, scope)
      : sandbox
        ? await destinationPath(ports, workspaceId, sandbox.id, signal, scope)
        : { title: SANDBOX_TITLE, path: [SANDBOX_TITLE] };
    const schema = parent
      ? await ports.core.query(structure.effectiveSchema(parent.id), requestOptions)
      : {
          properties: [] as StructureProperty[],
          declared: [] as StructureProperty[],
          inherit: true,
        };
    const spec: unknown = args.specJson ? JSON.parse(args.specJson) : {};
    const report = validateBlueprint(spec, {
      inheritedFields: schema.properties,
      today: ports.clock.today(),
    });
    return {
      destination,
      inheritedFields: schema.properties,
      // A same-title sandbox can be deleted and replaced between preview and approval.
      // Bind the fence to its item identity as well as the destination's schema.
      fingerprint: JSON.stringify([
        parent?.id ?? sandbox?.id ?? null,
        structureFingerprint({ declared: schema.properties }, []),
      ]),
      problems: report.problems,
      warnings: report.warnings,
      blueprintReport: report,
      sandboxExists: sandbox !== null,
    };
  }

  const edit = bodyEditOf(args);
  if (edit !== undefined) {
    const item = await check(args.itemId);
    const destination = await itemDestination(ports, workspaceId, item.id, signal, scope);
    const refused = (path: string, message: string, modelMessage: string): PreviewContext => ({
      destination,
      inheritedFields: [],
      fingerprint: '',
      problems: [{ path, code: 'body_edit_refused', message, modelMessage }],
    });
    if (!hasProseBody(item.type))
      return refused(
        'itemId',
        'Only a note’s text can be edited this way.',
        'Only a note body can be edited.',
      );
    try {
      const plan = await ports.bodies.planEdit(item.id, edit, signal);
      return {
        destination,
        inheritedFields: [],
        fingerprint: plan.fingerprint,
        problems: [],
        bodyEdit: plan,
      };
    } catch (error) {
      if (error instanceof WorkspaceToolRefusal)
        return {
          ...refused(
            edit.kind === 'section' ? 'heading' : 'find',
            error.ownerMessage ?? error.message,
            error.message,
          ),
          refusalQuotesLockedContent: await anyUnderLock(ports, [item.id], signal),
        };
      throw error;
    }
  }

  if (args.operation === 'create_structured' || args.operation === 'create_entries') {
    const destination = args.parentId
      ? await destinationPath(ports, workspaceId, args.parentId, signal, scope)
      : { title: 'Workspace root', path: [] };
    const parentSchema = args.parentId
      ? await ports.core.query(structure.effectiveSchema(args.parentId), requestOptions)
      : {
          properties: [] as StructureProperty[],
          declared: [] as StructureProperty[],
          inherit: true,
        };
    return {
      destination,
      inheritedFields: parentSchema.properties,
      fingerprint: structureFingerprint({ declared: parentSchema.properties }, []),
      problems: [],
    };
  }

  if (args.operation === 'run_action') {
    const root = { title: 'Workspace root', path: [] };
    try {
      const run = parseActionRun(args.query, args.specJson, workspaceId);
      await confineActionRun(ports.core, run, workspaceId, check, signal);
      const first = run.itemIds[0] ?? automationForPreview(run)?.scopeItemId;
      return {
        destination:
          first == null ? root : await itemDestination(ports, workspaceId, first, signal, scope),
        inheritedFields: [],
        fingerprint: 'action',
        problems: [],
        actionRun: run,
      };
    } catch (reason) {
      if (!(reason instanceof WorkspaceToolRefusal)) throw reason;
      return {
        destination: root,
        inheritedFields: [],
        fingerprint: 'action:refused',
        problems: [{ path: 'actionId', code: 'action_refused', message: reason.message }],
      };
    }
  }

  if (args.operation === 'complete_task') {
    const destination = await itemDestination(ports, workspaceId, args.itemId, signal, scope);
    try {
      const plan = await planTaskCompletion(
        ports,
        workspaceId,
        args.itemId,
        completedFlag(args.specJson),
        signal,
      );
      return {
        destination,
        inheritedFields: [],
        fingerprint: taskCompletionFingerprint(plan),
        problems: [],
        taskCompletion: plan,
      };
    } catch (reason) {
      // A refusal (no completion field, a series the pet cannot complete) is the request's own
      // problem, shown on the card and sent back to the pet, never an unexplained failed preview.
      if (!(reason instanceof WorkspaceToolRefusal)) throw reason;
      return {
        destination,
        inheritedFields: [],
        fingerprint: 'task:refused',
        problems: [{ path: 'itemId', code: 'task_refused', message: reason.message }],
      };
    }
  }

  if (args.operation === 'set_properties') {
    const row = await check(args.itemId);
    const propertyReview: structure.PropertyWriteReview = {
      workspaceId,
      parentId: row.parentId,
      updatedAt: row.updatedAt,
    };
    const changes = JSON.parse(args.propertiesJson) as Record<string, unknown>;
    const values = row.properties;
    const previousProperties = Object.fromEntries(
      Object.keys(changes)
        .filter((key) => !key.startsWith('$'))
        .map((key) => [key, Object.hasOwn(values, key) ? values[key] : null]),
    );
    if (!args.specJson)
      return {
        destination: await itemDestination(ports, workspaceId, row.id, signal, scope),
        inheritedFields: [],
        propertyReview,
        previousProperties,
        fingerprint: JSON.stringify([row.id, propertyReview]),
        problems: [],
      };
    const { view } = viewTargetSchema.parse(JSON.parse(args.specJson));
    if (row.parentId !== view.containerId)
      throw new WorkspaceToolRefusal(
        'That row does not belong to this view’s container. Read the view again.',
      );
    // Note conversations can bind only a direct child to the root's own view.
    const evidence = await readView(
      ports,
      workspaceId,
      view.containerId,
      JSON.stringify({ viewId: view.viewId, rowId: row.id }),
      signal,
      true,
      scope?.rootItemId,
    );
    if (
      !evidence.view.canRender ||
      !evidence.appliedViewRules ||
      !evidence.results.some((entry) => entry.id === row.id)
    )
      throw new WorkspaceToolRefusal(
        'I could not verify this row in the saved view. Refresh the view and choose a visible row.',
      );
    if (!evidence.viewVersion || !row.updatedAt)
      throw new WorkspaceToolRefusal(
        'This server did not supply the versions needed for a reviewed view edit.',
      );
    const review = { ...propertyReview, viewId: view.viewId, viewVersion: evidence.viewVersion };
    return {
      destination: await itemDestination(ports, workspaceId, row.id, signal, scope),
      viewName: evidence.view.name,
      previousProperties,
      inheritedFields: [],
      propertyReview: review,
      fingerprint: JSON.stringify([row.id, review]),
      problems: [],
    };
  }

  // Legacy item operations are workspace-checked here and intentionally receive no structure
  // reads. This prevents a newly supported or future legacy operation from falling through into
  // schema/view access with a cross-workspace id.
  if (
    ![
      'add_view',
      'read_structure',
      'read_view',
      'add_fields',
      'edit_fields',
      'edit_form',
      'update_view',
      'remove_view',
      'set_recurrence',
    ].includes(args.operation)
  ) {
    if (args.itemId && args.operation !== 'restore_item') await check(args.itemId);
    let moveTo: CrossWorkspaceMove | undefined;
    if (args.operation === 'move_item') {
      try {
        moveTo = await crossWorkspaceMove(ports, workspaceId, args, signal);
      } catch (reason) {
        if (!(reason instanceof WorkspaceToolRefusal)) throw reason;
        return {
          destination: { title: 'Workspace root', path: [] },
          inheritedFields: [],
          fingerprint: 'move:refused',
          problems: [{ path: 'specJson', code: 'move_refused', message: reason.message }],
        };
      }
    }
    const destination = moveTo
      ? {
          title: moveTo.parentTitle ?? moveTo.workspaceName,
          path: [moveTo.workspaceName, ...(moveTo.parentTitle ? [moveTo.parentTitle] : [])],
        }
      : args.parentId
        ? await destinationPath(ports, workspaceId, args.parentId, signal, scope)
        : args.operation !== 'move_item' && args.itemId && args.operation !== 'restore_item'
          ? await itemDestination(ports, workspaceId, args.itemId, signal, scope)
          : { title: 'Workspace root', path: [] };
    return {
      destination,
      inheritedFields: [],
      fingerprint: structureFingerprint({ declared: [] }, []),
      problems: [],
      ...(moveTo ? { moveTo } : {}),
    };
  }

  // Item structure operations: an existing item's own schema, views, and values.
  const destination = await itemDestination(ports, workspaceId, args.itemId, signal, scope);
  const [item, schema, containerViews] = await Promise.all([
    check(args.itemId),
    ports.core.query(structure.effectiveSchema(args.itemId), requestOptions),
    ports.core.query(views.containerViewConfigurations(args.itemId), requestOptions),
  ]);
  const existingViews = containerViews.views.map((view) => parseStructureView(view));
  return {
    destination,
    existing: {
      declared: schema.declared,
      inherit: schema.inherit,
      effective: schema.properties,
      views: existingViews,
      defaultViewId: containerViews.default,
      hideDocument: containerViews.hideDocument,
      ...(containerViews.version === null ? {} : { version: containerViews.version }),
    },
    itemValues: item.properties,
    inheritedFields: inheritedOnly(schema.properties, schema.declared),
    fingerprint: structureFingerprint(
      {
        declared: schema.declared,
        effective: schema.properties,
        inherit: schema.inherit,
        defaultViewId: containerViews.default,
        hideDocument: containerViews.hideDocument,
        ...(containerViews.version === null ? {} : { version: containerViews.version }),
      },
      existingViews,
    ),
    problems:
      (args.operation === 'update_view' || args.operation === 'remove_view') &&
      !containerViews.version
        ? [
            {
              path: 'itemId',
              code: 'version_required',
              message:
                'The server cannot yet protect this view update from concurrent changes. Update Core before approving this refinement.',
            },
          ]
        : [],
  };
}
