import { z } from 'zod';
import type { ActionRun } from '../action.js';
import { WorkspaceToolRefusal } from '../tool-args.js';
import { MAX_LOCK_CHECKS } from './locks.js';

const instant = z.iso.datetime({ offset: true });
const zone = z
  .string()
  .max(120)
  .regex(/^[A-Za-z0-9_+./-]+$/);
const slot = z
  .string()
  .regex(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})\[[A-Za-z0-9_+./-]+\]$/,
  );
const availability = z.object({
  timeZone: zone,
  durationMinutes: z.int().min(5).max(480),
  entriesTruncated: z.literal(false),
  slots: z.array(z.object({ start: slot, end: slot })).max(20),
  sourceItemIds: z.array(z.uuid()).max(MAX_LOCK_CHECKS),
});
// A rule's action bodies, instructions and notification text can contain personal information.
// Share the owner's schedule and status only. Every returned scope is checked again before disclosure.
const rule = z.object({
  id: z.uuid(),
  workspaceId: z.uuid(),
  scopeItemId: z.uuid().nullable(),
  name: z.string().max(200),
  enabled: z.boolean(),
  revision: z.int().nonnegative(),
  lastRunAt: instant.nullable(),
  consecutiveFailures: z.int().nonnegative(),
  trigger: z.object({
    type: z.string().regex(/^[a-z_]{1,64}$/),
    freq: z.enum(['daily', 'weekly', 'monthly']).nullish(),
    interval: z.int().nullish(),
    time: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .nullish(),
    timeZone: zone.nullish(),
    weekdays: z
      .array(z.enum(['mo', 'tu', 'we', 'th', 'fr', 'sa', 'su']))
      .max(7)
      .nullish(),
    startDate: z.iso.date().nullish(),
  }),
});
const runs = z.object({
  items: z.array(
    z.object({
      ruleId: z.uuid(),
      itemId: z.uuid().nullable(),
      status: z.string().regex(/^[a-zA-Z_]{1,64}$/),
      createdAt: instant,
    }),
  ),
  nextCursor: z.string().nullable(),
});

export interface BoundedActionRead {
  result: unknown;
  sources: (string | null)[];
}

/** Choose a reader before dispatch so only these four read operations can use item-level
 * checks. Every reader must strip unrelated fields and identify all contributing items. */
export function boundedActionReader(
  run: ActionRun,
  workspaceId: string,
): ((raw: unknown) => BoundedActionRead) | undefined {
  const refuse = () =>
    new WorkspaceToolRefusal(
      'Cannot verify the sources for this result. Request fewer rows or a shorter date range.',
    );
  const ruleId = run.call.path?.ruleId;
  switch (run.entry.id) {
    case 'GetWorkspaceFreeSlots':
      return (raw) => {
        const slots = availability.safeParse(raw);
        if (!slots.success) throw refuse();
        const { sourceItemIds, ...result } = slots.data;
        return {
          result: { ...result, basis: 'Visible timed events only. Suggestions do not book time.' },
          sources: sourceItemIds,
        };
      };
    case 'ListAutomations':
      return (raw) => {
        const list = z.object({ items: z.array(rule) }).safeParse(raw);
        if (!list.success || list.data.items.some((item) => item.workspaceId !== workspaceId))
          throw refuse();
        const items = list.data.items.slice(0, MAX_LOCK_CHECKS);
        return {
          result: { items, more: items.length < list.data.items.length },
          sources: items.map((item) => item.scopeItemId),
        };
      };
    case 'GetAutomation':
      return (raw) => {
        const read = rule.safeParse(raw);
        if (!read.success || read.data.workspaceId !== workspaceId || read.data.id !== ruleId)
          throw refuse();
        return { result: read.data, sources: [read.data.scopeItemId] };
      };
    case 'ListAutomationRuns':
      return (raw) => {
        const list = runs.safeParse(raw);
        if (
          !list.success ||
          run.ruleScopeId === undefined ||
          list.data.items.some((row) => row.ruleId !== ruleId)
        )
          throw refuse();
        const items = list.data.items.slice(0, MAX_LOCK_CHECKS - 1);
        const more = items.length < list.data.items.length || list.data.nextCursor !== null;
        return {
          result: { items, more },
          sources: [run.ruleScopeId, ...items.map((row) => row.itemId)],
        };
      };
    default:
      return undefined;
  }
}
