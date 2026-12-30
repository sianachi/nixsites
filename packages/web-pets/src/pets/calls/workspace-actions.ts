import type { WorkspaceToolArgs } from '@nix/companion/tool-args';
import { z } from 'zod';
export * from '@nix/companion/call-results';
const properties = z.record(z.string(), z.unknown());
const task = z.object({ completed: z.boolean() });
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
