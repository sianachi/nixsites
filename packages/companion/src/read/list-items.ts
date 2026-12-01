import type { Item, PropertyDefinition } from '@nix/api-client';
import { z } from 'zod';

/** Longest string value a listed row carries; longer ones are cut, never dropped. */
export const LIST_VALUE_CHARS = 200;

/** The largest `nix_list_items` result, as JSON text, that still carries per-row `properties`.
 * Matches the 15,000-character preview `runWorkspaceTool` falls back to for any larger result, so
 * a list either fits whole or arrives without values, never as a cut-off fragment. */
export const LIST_RESULT_CHARS = 15_000;

/** Property types whose values never travel in a list: a long text is a body in all but name. */
const OMITTED_TYPES: ReadonlySet<string> = new Set(['long_text']);

/** The task fields a row surfaces under a fixed name, so the model never has to learn a
 * container's own keys to answer "what is due" or "what is done". Matched by type: each of these
 * types is a reserved, single-key task type in Core. */
const TASK_FIELDS: ReadonlyMap<string, 'dueDate' | 'startDate' | 'completed'> = new Map([
  ['due_date', 'dueDate'],
  ['start_date', 'startDate'],
  ['completion', 'completed'],
]);

export interface ListedRow {
  id: string;
  title: string;
  type: string;
  hasChildren: boolean;
  dueDate?: unknown;
  startDate?: unknown;
  completed?: boolean;
  properties?: Record<string, unknown>;
  /** Nested rows, present only when the listing asked for depth 2 or 3. */
  children?: ListedRow[];
}

export interface ListedItems {
  items: ListedRow[];
  truncated: boolean;
  /** Rows under the parent, not just the page; set from an aggregate so nobody counts by hand. */
  total?: number;
  /** Per select or checkbox field: how many rows hold each value, over the listed level. */
  counts?: Record<string, Record<string, number>>;
  propertiesOmitted?: true;
  hint?: string;
}

function cut(text: string): string {
  return text.length <= LIST_VALUE_CHARS ? text : `${text.slice(0, LIST_VALUE_CHARS - 1)}…`;
}

/** One stored value, bounded: strings cut, arrays cut item by item, any other object written as
 * cut JSON text. Undefined for an empty value, which the row then leaves out. */
function trimValue(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string') return value.trim() ? cut(value) : undefined;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    const entries = value
      .map((entry) => (typeof entry === 'string' ? cut(entry) : trimValue(entry)))
      .filter((entry) => entry !== undefined);
    return entries.length > 0 ? entries : undefined;
  }
  return cut(JSON.stringify(value));
}

/** One child as a list row: identity, the task fields when its container declares them, and the
 * rest of its values keyed as the container's effective schema keys them. A key the schema does
 * not name (a system `$` key, a value left behind by a removed field) never appears. */
export function listedRow(item: Item, fields: readonly PropertyDefinition[]): ListedRow {
  const row: ListedRow = {
    id: item.id,
    title: item.title,
    type: item.type,
    hasChildren: item.hasChildren,
  };
  const properties: Record<string, unknown> = {};
  for (const field of fields) {
    const raw = item.properties[field.key];
    const taskName = TASK_FIELDS.get(field.type);
    if (taskName === 'completed') {
      row.completed = raw === true;
      continue;
    }
    if (taskName !== undefined) {
      row[taskName] = trimValue(raw) ?? null;
      continue;
    }
    // The title is already the row's own field; a schema that also lists it adds nothing.
    if (OMITTED_TYPES.has(field.type) || field.key === 'title') continue;
    const value = trimValue(raw);
    if (value !== undefined) properties[field.key] = value;
  }
  if (Object.keys(properties).length > 0) row.properties = properties;
  return row;
}

/** The `nix_list_items` result. When the rows with their values would not fit in one tool result,
 * every row's `properties` is dropped (the task fields stay) and the result says so, rather than
 * the whole list arriving cut off mid-row. */
export function listedItems(
  children: readonly Item[],
  fields: readonly PropertyDefinition[],
  truncated: boolean,
): ListedItems {
  const rows = children.map((item) => listedRow(item, fields));
  const whole: ListedItems = { items: rows, truncated };
  if (JSON.stringify(whole).length <= LIST_RESULT_CHARS) return whole;
  return {
    items: rows.map(({ properties, ...rest }) => {
      void properties;
      return rest;
    }),
    truncated,
    propertiesOmitted: true,
    hint: 'Property values were left out to fit. Read one item with nix_read_item for its values.',
  };
}

/** Labels of the declared fields no listed row holds a value for: the values are on deeper rows. */
export function emptyFieldLabels(
  rows: readonly Item[],
  fields: readonly PropertyDefinition[],
): string[] {
  return fields
    .filter(
      (f) =>
        f.key !== 'title' &&
        !OMITTED_TYPES.has(f.type) &&
        !TASK_FIELDS.has(f.type) &&
        f.type !== 'rollup' &&
        f.type !== 'formula' &&
        rows.every((r) => trimValue(r.properties[f.key]) === undefined),
    )
    .map((f) => f.label);
}

/** Rows one nested level may carry, and containers a depth listing may open in all. */
export const NEST_ROWS = 20;
export const NEST_OPENS = 30;

function stripProperties(rows: ListedRow[]): ListedRow[] {
  return rows.map(({ properties, children, ...rest }) => {
    void properties;
    return children ? { ...rest, children: stripProperties(children) } : rest;
  });
}

function stripDeepest(rows: ListedRow[]): { rows: ListedRow[]; changed: boolean } {
  let changed = false;
  const out = rows.map((row) => {
    if (!row.children) return row;
    if (row.children.every((c) => !c.children)) {
      const { children, ...rest } = row;
      void children;
      changed = true;
      return rest;
    }
    const inner = stripDeepest(row.children);
    changed ||= inner.changed;
    return { ...row, children: inner.rows };
  });
  return { rows: out, changed };
}

/** A depth listing, bounded like a flat one: over the limit, drop every `properties` first, then
 * the deepest level one at a time, and say so. */
export function fitNestedItems(rows: ListedRow[], truncated: boolean): ListedItems {
  let current = rows;
  const out: ListedItems = { items: current, truncated };
  if (JSON.stringify(out).length <= LIST_RESULT_CHARS) return out;
  current = stripProperties(current);
  out.propertiesOmitted = true;
  out.truncated = true;
  out.hint = 'Values and deeper levels were left out to fit. List one subgroup for its values.';
  for (;;) {
    out.items = current;
    if (JSON.stringify(out).length <= LIST_RESULT_CHARS) return out;
    const next = stripDeepest(current);
    if (!next.changed) return out;
    current = next.rows;
  }
}

/** Rows one bulk extraction call may scan past `skip`; a 200-row table is two calls. */
export const BULK_ROWS = 100;

/** `nix_list_items` `query` for extraction: the columns wanted (property keys or labels) and where to resume. */
export const bulkListQuerySchema = z.strictObject({
  properties: z.array(z.string().min(1).max(160)).min(1).max(8),
  skip: z.int().min(0).max(100_000).default(0),
});
/** `nix_list_items` `query` for a total: a count, sum, mean, least or greatest, computed by Core. */
export const aggregateListQuerySchema = z.strictObject({
  aggregate: z.strictObject({
    function: z.enum(['count', 'sum', 'avg', 'min', 'max']),
    property: z.string().min(1).max(160).optional(),
  }),
  filters: z
    .array(
      z.strictObject({
        property: z.string().min(1).max(160),
        operator: z.string().min(1).max(40),
        value: z.string().max(200).nullable().optional(),
      }),
    )
    .max(5)
    .optional(),
  groupBy: z.string().min(1).max(160).optional(),
  descendants: z.boolean().default(false),
  /** Return [id, title, parentId] of the matching rows instead of a fold, for "every Done task". */
  list: z.boolean().optional(),
});

export type BulkListQuery = z.infer<typeof bulkListQuerySchema>;

export interface BulkColumns {
  columns: string[];
  /** One array per row: id, title, then one value per column (null when empty). */
  rows: unknown[][];
  /** Ids of rows that hold items of their own: open them before calling a container empty. */
  withChildren?: string[];
  truncated: boolean;
  nextSkip?: number;
  unknownProperties?: string[];
}

/** Selected columns of a container's children in one compact result. `scanned[i]` is the position
 * of `children[i]` among the container's children, so `nextSkip` resumes exactly after the last
 * row that fit even when withheld rows were skipped. Cut values end in an ellipsis. */
export function bulkColumns(
  children: readonly Item[],
  scanned: readonly number[],
  fields: readonly PropertyDefinition[],
  wanted: readonly string[],
  truncated: boolean,
  nextScan: number | undefined,
): BulkColumns {
  const unknown: string[] = [];
  const keys: string[] = [];
  for (const name of wanted) {
    const field = fields.find(
      (f) => f.key === name || f.label.toLowerCase() === name.toLowerCase(),
    );
    if (field) keys.push(field.key);
    else unknown.push(name);
  }
  const out: BulkColumns = { columns: keys, rows: [], truncated };
  if (unknown.length > 0) out.unknownProperties = unknown;
  let last = nextScan;
  let cut = false;
  for (const [i, item] of children.entries()) {
    const row = [
      item.id,
      item.title,
      ...keys.map((key) =>
        key === 'title' ? item.title : (trimValue(item.properties[key]) ?? null),
      ),
    ];
    out.rows.push(row);
    if (JSON.stringify(out).length > LIST_RESULT_CHARS) {
      out.rows.pop();
      out.truncated = true;
      last = scanned[i] ?? last;
      cut = true;
      break;
    }
  }
  const kept = new Set(out.rows.map((row) => row[0]));
  const withChildren = children.filter((c) => c.hasChildren && kept.has(c.id)).map((c) => c.id);
  if (withChildren.length > 0) out.withChildren = withChildren;
  if ((cut || nextScan !== undefined) && last !== undefined) out.nextSkip = last;
  return out;
}
