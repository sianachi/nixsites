import { structure, type NixClient } from '@nix/api-client';
import type { PreviewContext } from '@nix/companion';
import { workspaceToolSchema, type WorkspaceToolArgs } from '@nix/companion/tool-args';
import { entriesSpecSchema, valueShapeOf } from '@nix/structure-spec';
import { readTimestampValue, writeTimestampValue } from '@nix/web-collections/core/timestamps';
import { z } from 'zod';

const local = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/;
const columns = z.record(z.string(), z.unknown());

/** The same local clock the calendar uses for drag and drop. Never silently move a time
 * through a daylight-saving gap or choose between two occurrences of the same hour. */
export function callTimestamp(value: string, zone: string): string | null {
  if (!local.test(value)) return null;
  const stored = writeTimestampValue(value, zone)?.replace('Z[', '+00:00[');
  if (!stored?.startsWith(value)) return null;
  const moment = readTimestampValue({ stored }, 'stored');
  return moment?.at.getPossibleOffsets().length === 1 ? stored : null;
}

/** Run only after loadPreviewContext has checked the destination. Normalise before
 * approval so the caller sees exactly the values that Core will receive. */
export async function resolveCallTimes(
  client: NixClient,
  args: WorkspaceToolArgs,
  context: PreviewContext,
  zone: string,
  signal: AbortSignal,
): Promise<WorkspaceToolArgs> {
  if (args.operation !== 'set_properties' && args.operation !== 'create_entries') return args;
  const batch = args.operation === 'create_entries';
  const raw = batch ? args.specJson : args.propertiesJson;
  if (!/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw)) return args;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return args;
  }
  const entries = batch ? entriesSpecSchema.safeParse(parsed).data : undefined;
  const values: Record<string, unknown>[] = batch
    ? (entries?.entries.flatMap((entry) => (entry.values ? [entry.values] : [])) ?? [])
    : [columns.parse(parsed)];
  if (!values.length) return args;
  const fields = batch
    ? context.inheritedFields
    : (await client.query(structure.effectiveSchema(args.itemId), { signal, forceRefresh: true }))
        .properties;
  let changed = false;
  for (const row of values) {
    for (const [key, value] of Object.entries(row)) {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) continue;
      const field = fields.find((candidate) => candidate.key === key);
      if (!field) continue;
      const shape = valueShapeOf(field.type);
      if (shape === 'date') {
        context.problems.push({
          path: 'date',
          code: 'date_only',
          message: 'This date-only field cannot store a time.',
        });
        return args;
      }
      if ((shape !== 'datetime' && shape !== 'timestamp') || !local.test(value)) continue;
      const stored = callTimestamp(value, zone);
      if (!stored) {
        context.problems.push({
          path: 'date',
          code: 'local_time',
          message:
            'This local time is missing or ambiguous. Choose a different time or specify the offset.',
        });
        return args;
      }
      row[key] = stored;
      changed = true;
    }
  }
  if (!changed) return args;
  return workspaceToolSchema.parse(
    batch
      ? { ...args, specJson: JSON.stringify(entries) }
      : { ...args, propertiesJson: JSON.stringify(values[0]) },
  );
}
