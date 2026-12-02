import { aggregateMicros, microsNumber } from '../shared/aggregate-number';
import { type Row, groupComparator, groupKey } from './run';
import { jsonType, textOf } from './text';

const VALUE_BOUND = 1e15; // NumberSql.ValueBound
const MAXIMUM_GROUPS = 100;

interface Tally {
  count: number;
  skipped: number;
  values: number[];
}

function fold(fn: string, tally: Tally): number | null {
  const { values } = tally;
  if (fn === 'count') return tally.count;
  if (values.length === 0) return null;
  if (fn === 'min' || fn === 'max') {
    const pick = fn === 'min' ? Math.min : Math.max;
    return microsNumber(aggregateMicros([values.reduce((a, b) => pick(a, b))]));
  }
  return microsNumber(aggregateMicros(values, fn === 'avg'));
}

function add(tally: Tally, row: Row, fn: string, property: string | null): void {
  tally.count++;
  if (fn === 'count' || property === null) return;
  const value = Object.hasOwn(row.props, property) ? row.props[property] : undefined;
  const type = jsonType(value);
  const bounded =
    type === 'number' && Math.abs(value as number) <= VALUE_BOUND ? (value as number) : null;
  if (bounded !== null) tally.values.push(bounded);
  else if (type !== undefined && type !== 'null' && textOf(value) !== '') tally.skipped++;
}

/** `QuerySql.CompileAggregate`: totals over every match, and per group in display order. */
export function aggregate(
  matched: readonly Row[],
  fn: string,
  property: string | null,
  grouping: { readonly key: string; readonly order: readonly string[] } | undefined,
): {
  groups: unknown[];
  total: number | null;
  count: number;
  skipped: number;
  groupCount: number;
  truncated: boolean;
} {
  const all: Tally = { count: 0, skipped: 0, values: [] };
  const byGroup = new Map<string | null, Tally>();
  for (const row of matched) {
    add(all, row, fn, property);
    if (grouping === undefined) continue;
    const key = groupKey(row, grouping.key);
    let tally = byGroup.get(key);
    if (tally === undefined) byGroup.set(key, (tally = { count: 0, skipped: 0, values: [] }));
    add(tally, row, fn, property);
  }

  // count(distinct group_key) + 1 when some row has no group; with no grouping every key is null.
  const keys =
    grouping === undefined
      ? new Set<string | null>(matched.length > 0 ? [null] : [])
      : new Set(byGroup.keys());
  const ordered =
    grouping === undefined
      ? []
      : [...byGroup.entries()].sort(([a], [b]) => groupComparator(grouping.order)(a, b));
  const groups = ordered.slice(0, MAXIMUM_GROUPS).map(([key, tally]) => ({
    key,
    label: key,
    value: fold(fn, tally),
    count: tally.count,
    skipped: tally.skipped,
  }));
  return {
    groups,
    total: fold(fn, all),
    count: all.count,
    skipped: all.skipped,
    groupCount: keys.size,
    // Core derives it as GroupCount > Groups.Count, so an ungrouped aggregate over rows reports true.
    truncated: keys.size > groups.length,
  };
}
