import { items, locks, type Item, type NixClient } from '@nix/api-client';
import type { WorkspaceToolOutcome } from '@nix/companion';
import { workspaceToolSchema, type WorkspaceToolArgs } from '@nix/companion/tool-args';
import { z } from 'zod';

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
}

/** A write can return item bodies, field values or titles. Forward only its execution receipt. */
export function workspaceWriteReceipt(
  args: WorkspaceToolArgs,
  outcome: WorkspaceToolOutcome,
  ownerEdited: boolean,
): WriteReceipt {
  const { operation } = args;
  try {
    const raw: unknown = JSON.parse(outcome.text);
    const parsed = receipt.safeParse(raw);
    if (!parsed.success || outcome.readOnly) return { outcome: 'uncertain' };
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

/** A request has no assignments until its receipt confirms the actual write. */
export type WriteAssignment = ReadonlyMap<string, string> | undefined;

/** A confirmed change to any of the assigned fields supersedes an old value. A move
 * to Doing may also set a date, and a later move back may only set the status. */
export function rememberAssignment(
  history: Map<string, WriteAssignment>,
  intent: string,
  args: WorkspaceToolArgs,
): void {
  const target = args.operation + ':' + args.itemId;
  const fields = new Map<string, string>();
  switch (args.operation) {
    case 'rename_item':
      fields.set(target, args.title.trim());
      break;
    case 'complete_task':
      fields.set(target, String(task.parse(JSON.parse(args.specJson)).completed));
      break;
    case 'set_properties':
      for (const [key, value] of Object.entries(properties.parse(JSON.parse(args.propertiesJson))))
        fields.set(target + ':' + key, JSON.stringify(value));
      break;
    default:
      return;
  }
  for (const [earlier, confirmed] of history) {
    if (!confirmed) continue;
    for (const [field, value] of fields) {
      if (confirmed.has(field) && confirmed.get(field) !== value) {
        history.delete(earlier);
        break;
      }
    }
  }
  history.set(intent, fields);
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

function stableRequestJson(raw: string): unknown {
  if (!raw) return raw;
  try {
    return JSON.stringify(JSON.parse(raw), (_key, value: unknown): unknown => {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
      const entries = Object.entries(value as Record<string, unknown>);
      return Object.fromEntries(entries.sort(([left], [right]) => left.localeCompare(right)));
    });
  } catch {
    return raw;
  }
}

export function writeIntent(workspaceId: string, args: WorkspaceToolArgs): string {
  return JSON.stringify([
    workspaceId,
    args.operation,
    args.itemId,
    args.parentId,
    args.operation === 'rename_item' ? args.title.trim() : args.title.trim().toLowerCase(),
    args.operation === 'create_note' ? '' : args.markdown,
    args.query,
    stableRequestJson(args.propertiesJson),
    stableRequestJson(args.specJson),
  ]);
}
