import {
  containerViewsSchema,
  effectiveSchemaSchema,
  items,
  locks,
  setRecurrenceResultSchema,
  type Item,
  type NixClient,
} from '@nix/api-client';
import {
  fieldsSpecSchema,
  recurrenceSpecSchema,
  removeViewSpecSchema,
  updateViewSpecSchema,
} from '@nix/structure-spec';
import { weekdayName } from './structure/recurrence.js';
import type { WorkspaceToolOutcome } from './run.js';
import { workspaceToolSchema, type WorkspaceToolArgs } from './tool-args.js';
import { z } from 'zod';
import { batchSummary } from './batch-receipt.js';

export function parseWorkspaceCall(raw: string): WorkspaceToolArgs | null {
  if (raw.length > 40_000) return null;
  try {
    const result = workspaceToolSchema.safeParse(JSON.parse(raw));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export function isWebRead(args: WorkspaceToolArgs): boolean {
  return args.operation === 'web_search' || args.operation === 'web_read';
}

export function boundedCallResult(text: string): string {
  const safe = text.replaceAll('\0', '');
  if (safe.length <= 32_000) return safe;
  const notice = '\n[Result truncated. Request a smaller result for the remaining data.]';
  const end = 32_000 - notice.length;
  const last = safe.charCodeAt(end - 1);
  return safe.slice(0, last >= 0xd800 && last <= 0xdbff ? end - 1 : end) + notice;
}

const boundedList = z.object({
  total: z.never().optional(),
  count: z.never().optional(),
  counts: z.never().optional(),
  groups: z.never().optional(),
  skipped: z.never().optional(),
});

/** Voice can speak its results in public. A browser unlock never authorizes that disclosure. */
export async function canShareRead(
  client: NixClient,
  workspaceId: string,
  args: WorkspaceToolArgs,
  outcome: WorkspaceToolOutcome,
  signal: AbortSignal,
  readScopedItem?: (id: string) => Promise<Item>,
): Promise<boolean> {
  if (outcome.lockedContent) return false;
  // A person approved the exact outbound query or URL. It does not read workspace items.
  if (isWebRead(args)) return true;
  // Without all contributors we cannot establish that the result excluded protected rows.
  if (outcome.unboundedSourceProvenance !== false || outcome.sourceItemIds === undefined)
    return false;
  const sources = [
    ...new Set([...outcome.sourceItemIds, args.itemId, args.parentId].filter(Boolean)),
  ];
  // This matches the executor's bound for checking sources under item locks.
  if (sources.length > 25) return false;
  const options = { signal, forceRefresh: true };
  try {
    if (args.operation === 'list_items' && !boundedList.safeParse(JSON.parse(outcome.text)).success)
      return false;
    const current = await Promise.all(
      sources.map(async (id) => {
        const [item, lock] = await Promise.all([
          readScopedItem ? readScopedItem(id) : client.query(items.itemById(id), options),
          client.query(locks.getItemLock(id), options),
        ]);
        return (
          item.id === id &&
          item.workspaceId === workspaceId &&
          !item.settings.withholdFromPets &&
          !item.withheldFromPets &&
          !lock.locked
        );
      }),
    );
    return current.every(Boolean);
  } catch {
    signal.throwIfAborted();
    return false;
  }
}

const id = z.uuid();
const receipt = z.object({
  id: id.optional(),
  item: z.object({ id }).optional(),
  rootId: id.nullable().optional(),
  viewId: z
    .string()
    .regex(/^[a-z0-9_-]{1,128}$/i)
    .optional(),
  created: z.union([z.boolean(), z.number(), z.array(z.object({ index: z.int(), id }))]).optional(),
  updated: z.union([z.boolean(), z.number()]).optional(),
  unchanged: z.int().nonnegative().optional(),
  appended: z.boolean().optional(),
  replaced: z.boolean().optional(),
  completed: z.boolean().optional(),
  complete: z.boolean().optional(),
  drawn: z.boolean().optional(),
  trashed: z.boolean().optional(),
  restored: z.boolean().optional(),
  contentConfirmed: z.boolean().optional(),
  notAttempted: z.array(z.unknown()).optional(),
  failed: z.unknown().optional(),
  ledger: z
    .array(z.object({ status: z.enum(['done', 'failed', 'skipped']), itemId: id.optional() }))
    .optional(),
});

interface WriteReceipt {
  readonly outcome: 'confirmed' | 'uncertain' | 'declined';
  readonly result?: string;
  readonly progress?: string;
}

/** A mutation can return the entire item, including unrelated views or properties.
 * Acknowledge the write separately from a fresh, permission-checked read of its result. */
export function chatToolResult(args: WorkspaceToolArgs, outcome: WorkspaceToolOutcome): string {
  const { operation, itemId } = args;
  let verification: string;
  switch (operation) {
    case 'set_properties':
      verification =
        'For a requested readback, check the saved fields with nix_read_item by itemId. The row may have left the filtered view.';
      break;
    case 'add_view':
    case 'update_view':
    case 'remove_view':
      verification =
        'Check the saved views and their order with nix_read_structure.' +
        (operation === 'remove_view'
          ? ''
          : ' Then inspect the changed view with nix_read_view using its saved ID.');
      break;
    default:
      return outcome.text;
  }
  const receipt = workspaceWriteReceipt(args, outcome, false);
  return JSON.stringify({
    operation,
    itemId,
    outcome: receipt.outcome,
    verification:
      (receipt.outcome === 'confirmed'
        ? 'This is a write receipt. '
        : 'The write could not be confirmed. Do not repeat it. ') + verification,
  });
}

/** A write can return item bodies, field values or titles. Forward only its execution receipt. */
export function workspaceWriteReceipt(
  args: WorkspaceToolArgs,
  outcome: WorkspaceToolOutcome,
  ownerEdited: boolean,
): WriteReceipt {
  const { operation } = args;
  try {
    if (outcome.readOnly) return { outcome: 'uncertain' };
    const raw: unknown = JSON.parse(outcome.text);
    if (['set_recurrence', 'edit_fields', 'update_view', 'remove_view'].includes(operation)) {
      const saved = savedStructure(args, raw);
      if (!saved) return { outcome: 'uncertain' };
      return {
        outcome: 'confirmed',
        result: JSON.stringify({
          operation,
          id: id.parse(args.itemId),
          ...saved,
          ...(ownerEdited ? { ownerEdited: true } : {}),
        }),
      };
    }
    const actionId = operation === 'run_action' ? args.query.trim() : undefined;
    if (actionId === 'CreateAutomation' || actionId === 'UpdateAutomation') {
      const input = z.object({ enabled: z.boolean(), scopeItemId: id.nullable().optional() });
      const request =
        actionId === 'UpdateAutomation'
          ? z
              .object({ path: z.object({ ruleId: id }), body: z.object({ rule: input }) })
              .parse(JSON.parse(args.specJson))
          : z.object({ body: input }).parse(JSON.parse(args.specJson));
      const rule = 'rule' in request.body ? request.body.rule : request.body;
      const saved = z
        .object({
          id,
          enabled: z.boolean(),
          scopeItemId: id.nullable(),
          revision: z.int().nonnegative(),
        })
        .parse(raw);
      if (
        saved.enabled !== rule.enabled ||
        saved.scopeItemId !== (rule.scopeItemId ?? null) ||
        ('path' in request && request.path.ruleId !== saved.id)
      )
        return { outcome: 'uncertain' };
      return {
        outcome: 'confirmed',
        result: JSON.stringify({
          operation,
          actionId,
          id: saved.id,
          enabled: saved.enabled,
          revision: saved.revision,
          ...(ownerEdited ? { ownerEdited: true } : {}),
        }),
      };
    }
    if (actionId === 'BatchRecords') {
      const batch = batchSummary.safeParse(raw);
      if (!batch.success) return { outcome: 'uncertain' };
      const { created, updated, unchanged, failed, complete } = batch.data;
      const progress = `${String(created + updated + unchanged)} of ${String(created + updated + unchanged + failed)} rows confirmed. ${String(failed)} failed.`;
      return {
        outcome: complete ? 'confirmed' : 'uncertain',
        progress,
        result: JSON.stringify({
          operation,
          actionId: 'BatchRecords',
          ...batch.data,
          ...(ownerEdited ? { ownerEdited: true } : {}),
          ...(!complete
            ? { notice: 'Verify saved rows. Correct only the failed indexes, starting at zero.' }
            : {}),
        }),
      };
    }
    const parsed = receipt.safeParse(raw);
    if (!parsed.success) return { outcome: 'uncertain' };
    const { failed, notAttempted, ledger, item, ...safe } = parsed.data;
    const result = JSON.stringify({
      operation,
      ...(ownerEdited ? { ownerEdited: true } : {}),
      ...safe,
      ...(item?.id === args.itemId ? { id: item.id } : {}),
      ...(ledger?.length
        ? {
            stepsCompleted: ledger.filter((entry) => entry.status === 'done').length,
            items: ledger.flatMap((entry) => (entry.itemId ? [entry.itemId] : [])),
          }
        : {}),
    });
    if (operation === 'edit_canvas' && safe.drawn !== true)
      return { outcome: 'declined', result: 'No canvas change was made.' };
    if (
      safe.contentConfirmed === false ||
      safe.complete === false ||
      failed != null ||
      (notAttempted?.length ?? 0) > 0 ||
      (operation === 'create_note' &&
        (!safe.id || safe.created !== true || safe.contentConfirmed !== true)) ||
      (operation === 'create_structured' && (!safe.id || safe.created !== true)) ||
      (['add_view', 'add_fields', 'edit_form'].includes(operation) && item?.id !== args.itemId) ||
      (['rename_item', 'move_item'].includes(operation) && safe.id !== args.itemId) ||
      (operation === 'trash_item' && (safe.id !== args.itemId || !safe.trashed)) ||
      (operation === 'append_note' && (safe.id !== args.itemId || !safe.appended)) ||
      ((operation === 'replace_passage' || operation === 'replace_section') &&
        (safe.id !== args.itemId || !safe.replaced)) ||
      (operation === 'complete_task' &&
        (safe.id !== args.itemId ||
          safe.completed !== task.parse(JSON.parse(args.specJson)).completed)) ||
      (operation === 'set_properties' &&
        (safe.id !== args.itemId || !propertiesMatch(raw, args.propertiesJson))) ||
      (operation === 'create_entries' &&
        (!notAttempted || !entriesMatch(safe.created, args.specJson))) ||
      (operation === 'build_blueprint' && safe.complete !== true)
    )
      return { outcome: 'uncertain', result };
    return { outcome: 'confirmed', result };
  } catch {
    return { outcome: 'uncertain' };
  }
}

/** Core returns the whole schema, view list or recurrence history. Only echo facts from
 * the reviewed request that the saved state confirms. */
function savedStructure(args: WorkspaceToolArgs, raw: unknown) {
  const spec: unknown = JSON.parse(args.specJson);
  switch (args.operation) {
    case 'set_recurrence': {
      const requested = recurrenceSpecSchema.parse(spec);
      const { rule } = setRecurrenceResultSchema.parse(raw);
      const weekdays = requested.weekdays?.map(weekdayName) ?? [];
      if (
        rule?.freq !== requested.frequency ||
        Number(rule.interval) !== requested.interval ||
        rule.until !== (requested.until ?? null) ||
        weekdays.length !== rule.weekdays.length ||
        !weekdays.every((day) => rule.weekdays.includes(day))
      )
        return null;
      return {
        rule: { freq: rule.freq, interval: requested.interval, weekdays, until: rule.until },
      };
    }
    case 'edit_fields': {
      const { fields } = fieldsSpecSchema.parse(spec);
      const { declared } = effectiveSchemaSchema.parse(raw);
      for (const field of fields) {
        const saved = declared.find((entry) => entry.key === field.key);
        if (
          saved?.label !== field.label ||
          saved.type !== field.type ||
          saved.required !== (field.required ?? false) ||
          JSON.stringify(saved.options) !== JSON.stringify(field.options ?? [])
        )
          return null;
      }
      return { updated: fields.length };
    }
    case 'remove_view': {
      const { viewId } = removeViewSpecSchema.parse(spec);
      const saved = containerViewsSchema.parse(raw);
      if (
        saved.views.length === 0 ||
        saved.default === viewId ||
        saved.views.some((view) => view.id === viewId)
      )
        return null;
      return { removed: true };
    }
    case 'update_view': {
      const { viewId, patch } = updateViewSpecSchema.parse(spec);
      const saved = containerViewsSchema.parse(raw);
      const index = saved.views.findIndex((view) => view.id === viewId);
      if (
        index < 0 ||
        (patch.name !== undefined && saved.views[index]?.name !== patch.name) ||
        (patch.makeDefault && saved.default !== viewId) ||
        (patch.hideDocument !== undefined && patch.hideDocument !== saved.hideDocument) ||
        (patch.position !== undefined && patch.position !== index)
      )
        return null;
      return { updated: true };
    }
    default:
      return null;
  }
}

const properties = z.record(z.string(), z.unknown());
const task = z.object({ completed: z.boolean() });

function propertiesMatch(result: unknown, requested: string) {
  const current = z.object({ properties }).safeParse(result);
  if (!current.success) return false;
  return Object.entries(properties.parse(JSON.parse(requested))).every(([key, value]) => {
    const actual = current.data.properties[key];
    return (
      actual === value ||
      (value === null && actual === undefined) ||
      (Array.isArray(value) && JSON.stringify(actual) === JSON.stringify(value))
    );
  });
}

function entriesMatch(created: z.infer<typeof receipt>['created'], specJson: string): boolean {
  const spec = z.object({ entries: z.array(z.unknown()).min(1) }).safeParse(JSON.parse(specJson));
  return (
    spec.success &&
    Array.isArray(created) &&
    created.length === spec.data.entries.length &&
    created.every((entry, index) => entry.index === index) &&
    new Set(created.map((entry) => entry.id)).size === created.length
  );
}
