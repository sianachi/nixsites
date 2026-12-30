import { workspaceDestination } from './call-shortcuts.js';
import { z } from 'zod';
import { READ_ONLY_OPERATION_NAMES, WORKSPACE_OPERATIONS } from '@nix/structure-spec';

export const viewTargetSchema = z.strictObject({
  view: z.strictObject({ containerId: z.uuid(), viewId: z.string().trim().min(1).max(128) }),
});

const optionalId = z.union([z.literal(''), z.uuid()]);
export const workspaceToolSchema = z
  .object({
    // Sourced from @nix/structure-spec's WORKSPACE_OPERATIONS (packages/structure-spec/src/
    // catalog/tables.ts), which is also what the pet's typed nix_<operation> tools
    // (buildPetTools) is built from, so this flat enum cannot drift out of step with it.
    operation: z.enum(WORKSPACE_OPERATIONS),
    itemId: optionalId,
    parentId: optionalId,
    title: z.string().max(240),
    markdown: z.string().max(16000),
    query: z.string().max(240),
    propertiesJson: z.string().max(8000),
    specJson: z.string().max(24000).default(''),
  })
  .strict()
  .superRefine((args, context) => {
    const required = (
      field: 'itemId' | 'parentId' | 'title' | 'markdown' | 'query' | 'specJson',
    ) => {
      if (!args[field].trim())
        context.addIssue({
          code: 'custom',
          path: [field],
          message: `${field} is required for ${args.operation}.`,
        });
    };
    const NO_ITEM_ID_REQUIRED = [
      'create_note',
      'list_items',
      'search',
      'create_structured',
      'create_entries',
      'build_blueprint',
      'workspace_link',
      'read_calendar',
      'remember',
      'find_action',
      'run_action',
      'web_search',
      'web_read',
    ];
    if (!NO_ITEM_ID_REQUIRED.includes(args.operation)) required('itemId');
    if (['create_note', 'rename_item', 'create_structured'].includes(args.operation))
      required('title');
    if (args.operation === 'append_note' || args.operation === 'remember') required('markdown');
    // Body edits: `query` carries the heading (replace_section) or the passage to find
    // (replace_passage); `markdown` carries the new section or the replacement text, which may be
    // empty for a passage (deleting a phrase) but never for a section.
    if (args.operation === 'replace_section' || args.operation === 'replace_passage')
      required('query');
    if (args.operation === 'replace_section') required('markdown');
    if (
      args.operation === 'search' ||
      args.operation === 'find_action' ||
      args.operation === 'run_action' ||
      args.operation === 'search_note' ||
      args.operation === 'web_search' ||
      // shortcut: the address travels in the 240-character query field, so a longer one is refused, upgrade with a url field when real pages need it.
      args.operation === 'web_read' ||
      args.operation === 'read_view'
    )
      required('query');
    if (args.operation === 'create_entries') required('parentId');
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
        'edit_canvas',
        'set_recurrence',
        'build_blueprint',
      ].includes(args.operation)
    ) {
      if (!args.specJson.trim()) {
        required('specJson');
      } else {
        try {
          const parsed: unknown = JSON.parse(args.specJson);
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
            throw new Error('specJson must be a JSON object.');
        } catch {
          context.addIssue({
            code: 'custom',
            path: ['specJson'],
            message: 'Provide a JSON object in specJson.',
          });
        }
      }
    }
    if (args.specJson.trim() && args.markdown.trim()) {
      context.addIssue({
        code: 'custom',
        path: ['markdown'],
        message: 'markdown must be empty when specJson is used.',
      });
    }
    if (args.operation === 'workspace_link' && !workspaceDestination.safeParse(args.query).success)
      context.addIssue({
        code: 'custom',
        path: ['query'],
        message: 'Choose a supported workspace page.',
      });
    if (args.operation === 'read_calendar') {
      const range = readSpecObject(args.specJson);
      if (!range || !isDay(range.from) || !isDay(range.to))
        context.addIssue({
          code: 'custom',
          path: ['specJson'],
          message: 'read_calendar needs from and to as yyyy-MM-dd days.',
        });
    }
    if (args.operation === 'move_item' && args.specJson.trim()) {
      if (!z.uuid().safeParse(readSpecObject(args.specJson)?.destinationWorkspaceId).success)
        context.addIssue({
          code: 'custom',
          path: ['specJson'],
          message: 'destinationWorkspaceId must be a workspace UUID.',
        });
    }
    if (args.operation === 'complete_task') {
      const task = readSpecObject(args.specJson);
      if (typeof task?.completed !== 'boolean')
        context.addIssue({
          code: 'custom',
          path: ['specJson'],
          message: 'complete_task needs completed as true or false.',
        });
    }
    if (args.operation === 'set_properties') {
      if (args.specJson && !viewTargetSchema.safeParse(readSpecObject(args.specJson)).success)
        context.addIssue({
          code: 'custom',
          path: ['specJson'],
          message: 'Provide a view with its containerId and viewId.',
        });
      try {
        z.record(z.string().max(160), z.unknown()).parse(JSON.parse(args.propertiesJson));
      } catch {
        context.addIssue({
          code: 'custom',
          path: ['propertiesJson'],
          message: 'Provide a JSON object of property values.',
        });
      }
    }
  });

export type WorkspaceToolArgs = z.infer<typeof workspaceToolSchema>;

/** The `specJson` object a scalar-parameter tool (`read_calendar`, `complete_task`) carries, or
 * undefined when it is missing, not JSON, or not an object. */
function readSpecObject(specJson: string): Record<string, unknown> | undefined {
  if (!specJson.trim()) return undefined;
  try {
    const parsed: unknown = JSON.parse(specJson);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A real `yyyy-MM-dd` calendar day: the shape, and a date that round-trips (no 2026-02-30). */
export function isDay(value: unknown): value is string {
  if (typeof value !== 'string' || !DAY.test(value)) return false;
  const instant = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(instant.getTime()) && instant.toISOString().slice(0, 10) === value;
}

/** A local preflight refusal with safe copy, before any mutation is attempted. `message` goes
 * back to the model and may name tools; `ownerMessage`, when given, is the plain sentence the
 * owner reads instead, with no tool names. */
export class WorkspaceToolRefusal extends Error {
  /** Whether `message` may quote text read from under a lock (a body edit's refusal lists the
   * note's headings). Reported with the tool result like a read's `lockedContent`. */
  lockedContent = false;

  constructor(
    message: string,
    readonly ownerMessage?: string,
  ) {
    super(message);
  }
}

/** A web read the workspace allows only with the owner's approval: the app shows a card with the query or address, then runs it with `webApproved`. */
export class WebApprovalRequired extends WorkspaceToolRefusal {
  constructor() {
    super(
      'The owner must approve this web read first (a card in the app), because the workspace asks before reads or the address was not in the conversation. Tell the owner you need to read it and wait for them to approve the card.',
    );
  }
}

/** The operations the executor never writes through. `runWorkspaceTool`'s
 * `WorkspaceToolOutcome.readOnly` is derived from this set. Sourced from @nix/structure-spec's
 * READ_ONLY_OPERATION_NAMES, the same list `buildPetTools`' tool descriptions read. */
export const READ_ONLY_OPERATIONS: ReadonlySet<WorkspaceToolArgs['operation']> = new Set(
  READ_ONLY_OPERATION_NAMES,
);

/** New operations need an explicit subtree check before becoming available to note chats. */
export const NOTE_SCOPED_OPERATIONS: ReadonlySet<string> = new Set([
  'list_items',
  'search',
  'read_item',
  'read_note',
  'search_note',
  'read_structure',
  'read_view',
  'create_note',
  'append_note',
  'replace_section',
  'replace_passage',
  'rename_item',
  'move_item',
  'set_properties',
  'trash_item',
  'create_structured',
  'add_view',
  'update_view',
  'remove_view',
  'create_entries',
  'add_fields',
  'edit_fields',
  'edit_form',
  'set_recurrence',
] satisfies WorkspaceToolArgs['operation'][]);

/** The root's own saved views can only select direct children. A view on
 * the parent of the root could disclose its siblings, even on a plain read. */
export function withinNoteView(
  root: string,
  operation: string,
  itemId: unknown,
  specJson: unknown,
): boolean {
  if (operation === 'read_view') return itemId === root;
  if (operation !== 'set_properties' || specJson === '' || specJson === undefined) return true;
  if (typeof specJson !== 'string' || itemId === root) return false;
  const target = viewTargetSchema.safeParse(readSpecObject(specJson));
  return target.success && target.data.view.containerId === root;
}

/** Catalog actions a `run_action` may run without an approval card: GET-only reads whose answers
 * are bound to the conversation's workspace (`hasWorkspaceResult`). Ids only, so the web bundle
 * stays free of the operation catalog; a test pins each one to a GET entry. The model supplies
 * nothing but the id, so no argument can turn one into a write. */
export const READ_ACTIONS: ReadonlySet<string> = new Set([
  'GetItem',
  'GetWorkspace',
  'ListItems',
  'ListCollaborationActivity',
  'ListTrash',
  'GetWorkspaceCalendar',
  'GetWorkspaceFreeSlots',
  'RunItemChart',
  'GetItemGraph',
  'ListItemReferences',
  'ListAutomations',
  'GetAutomation',
  'ListAutomationRuns',
]);

/** Whether a call never writes: a read operation, or a `run_action` of a `READ_ACTIONS` id. */
export function isReadCall(operation: string, actionId: unknown): boolean {
  return (
    READ_ONLY_OPERATIONS.has(operation as WorkspaceToolArgs['operation']) ||
    (operation === 'run_action' &&
      typeof actionId === 'string' &&
      READ_ACTIONS.has(actionId.trim()))
  );
}
