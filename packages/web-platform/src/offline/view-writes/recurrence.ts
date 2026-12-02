import { completeRecurrence, withCompletions } from '@nix/view-compute';

import type { PlanViewWrite } from '../mirror-writes';

const COMPLETION = /^\/api\/v1\/items\/([0-9a-fA-F-]{36})\/recurrence\/completions$/;

/**
 * Offline completion of one occurrence of a repeating item, queued as the request itself: it
 * rewrites the item's `recurrence` rule, which no plain item write carries. Setting or clearing
 * the rule stays online-only. Both the immediate response and the calendar include earlier
 * queued completions until Core acknowledges them.
 */
export const planRecurrenceWrite: PlanViewWrite = async (store, method, path, body) => {
  const itemId = COMPLETION.exec(path)?.[1];
  const day =
    typeof body === 'object' && body !== null
      ? (body as { occurredOn?: unknown }).occurredOn
      : null;
  if (
    itemId === undefined ||
    method !== 'POST' ||
    typeof day !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(day)
  )
    return null;
  const item = (await store.readItems([itemId]))[0];
  if (
    item?.id !== itemId ||
    item.recurrence === null ||
    item.revision === '0' ||
    item.lifecycleState !== 'active' ||
    item.locked ||
    !item.canWrite
  )
    return null;
  const queued = (await store.listOutbox(item.workspaceId)).flatMap((op) =>
    op.kind === 'request' && op.itemId === itemId
      ? [{ operationId: op.operationId, itemId, ...op.payload }]
      : [],
  );
  const rule = completeRecurrence(withCompletions(item, queued), day)?.recurrence;
  if (!rule) return null;
  return {
    kind: 'request',
    operationId: crypto.randomUUID(),
    itemId,
    method,
    path,
    body: { occurredOn: day },
    answer: {
      status: 200,
      body: {
        rule: {
          freq: rule.freq,
          interval: rule.interval,
          weekdays: rule.weekdays ?? [],
          until: rule.until ?? null,
          completedThrough: rule.completedThrough ?? null,
          completed: rule.completed ?? [],
        },
        occurredOn: day,
      },
    },
  };
};
