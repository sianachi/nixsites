import type { ItemChart } from '@nix/api-client';
import { DateTime } from 'luxon';

import { addDays, dayFromText, dayText } from '@nix/web-collections/core/calendar-dates';
import {
  readPropertyText,
  sortItemsBy,
  type Item,
  type PropertyDefinition,
  type View,
} from '@nix/web-collections/core/container-model';
import { readDayValue, todayDay } from '@nix/web-collections/core/day-math';
import { applyRules, type RuleContext } from '@nix/web-collections/core/filter-rules';
import { isDateShaped } from '@nix/web-collections/core/property-types';
import { readerZone } from '@nix/web-collections/core/timestamps';
import { chartKindOf, inNaturalOrder, isChartPeriod, MAXIMUM_SERIES } from '../chart/chart-model';
import { compareRows, savedSort } from '../drive/drive-sort';

const TITLES = [
  'Draft launch email',
  'Check mobile layout',
  'Record demo',
  'Approve copy',
  'Publish guide',
  'Collect feedback',
];

export function exampleItems(view: View, fields: readonly PropertyDefinition[]): Item[] {
  const today = todayDay();
  const titles =
    view.kind === 'habit_tracker'
      ? ['Read', 'Walk', 'Practice piano']
      : view.kind === 'drive'
        ? ['Launch plan.pdf', 'Cover.jpg', 'Budget.xlsx', 'Meeting notes']
        : TITLES;
  return titles.map((title, i) => {
    function value(field: PropertyDefinition, index: number): unknown {
      if (field.type === 'checkbox' || field.type === 'completion') return (i + index) % 2 === 0;
      if (field.type === 'number' || field.type === 'estimate') return i + 1;
      if (isDateShaped(field.type)) {
        const period = view.chart?.period ?? null;
        if (view.kind === 'chart' && field.key === view.groupBy && isChartPeriod(period))
          return DateTime.now()
            .minus({ [period]: titles.length - 1 - i })
            .toISODate();
        const offset =
          field.key === view.endDateProperty ? 2 : field.key === view.dateProperty ? 0 : index;
        return i === titles.length - 1 ? null : dayText(addDays(today, i + offset - 2));
      }
      if (field.type === 'multi_select') return field.options.slice(0, 2);
      if (field.type === 'select') {
        const position = field.key === view.rowBy ? Math.floor(i / 2) : i + index;
        return field.options[position % Math.max(1, field.options.length)] ?? '';
      }
      if (field.type !== 'text') return null;
      return ['Ada', 'Sam', 'Jo'][i % 3];
    }
    const stamp = dayText(addDays(today, -i)) + 'T00:00:00Z';
    return {
      id: 'sample-' + String(i),
      workspaceId: 'sample',
      parentId: null,
      title,
      properties: Object.fromEntries(fields.map((field, j) => [field.key, value(field, j)])),
      hasChildren: false,
      type: view.kind === 'drive' && i < 3 ? 'file' : 'note',
      seq: i,
      lifecycleState: 'active',
      createdAt: stamp,
      updatedAt: stamp,
    };
  });
}

export function previewRows(
  items: readonly Item[],
  fields: readonly PropertyDefinition[],
  view: View,
  context: RuleContext,
): readonly Item[] {
  const matching = applyRules(items, view.filters, context);
  if (view.kind === 'drive') {
    const sort = savedSort(view);
    const info = new Map();
    return [...matching].sort((left, right) => compareRows(left, right, sort, info));
  }
  const sorts = view.sorts?.length
    ? view.sorts
    : view.sortBy === null
      ? []
      : [{ property: view.sortBy, descending: view.sortDescending }];
  return sortItemsBy(matching, sorts, fields);
}

// Preview only the records in the labelled sample. The saved chart uses Core's full aggregation.
export function previewChart(
  view: View,
  fields: readonly PropertyDefinition[],
  items: readonly Item[],
): ItemChart {
  const groupBy = view.groupBy ?? '';
  const chart = view.chart;
  const splitBy = chart?.splitBy ?? null;
  const period = isChartPeriod(chart?.period ?? null) ? (chart?.period ?? null) : null;
  const sum = view.measure === 'sum';
  const zone = readerZone();
  const startOf = (date: string) => {
    const day = DateTime.fromISO(date, { zone: 'utc' });
    return isChartPeriod(period) ? day.startOf(period) : day;
  };
  const valid = (value?: string | null) => (value && dayFromText(value) ? value : null);
  const windowEnd =
    chart?.lastPeriods != null && Number.isFinite(chart.lastPeriods)
      ? startOf(dayText(todayDay()))
      : null;
  const windowStart =
    windowEnd && period !== null
      ? windowEnd.minus({ [period]: Math.max(0, (chart?.lastPeriods ?? 1) - 1) }).toISODate()
      : valid(chart?.from);
  const until =
    windowEnd && isChartPeriod(period) ? windowEnd.endOf(period).toISODate() : valid(chart?.to);
  const key = (item: Item, property: string) =>
    property === '$type'
      ? item.type
      : typeof item.properties[property] === 'boolean'
        ? String(item.properties[property])
        : readPropertyText(item, property) || null;
  const groups = new Map<string | null, Item[]>();
  const split = new Map<string | null, Item[]>();
  let unplaced = 0;
  let outsideWindow = 0;
  function push(map: Map<string | null, Item[]>, value: string | null, item: Item) {
    const list = map.get(value);
    if (list === undefined) map.set(value, [item]);
    else list.push(item);
  }
  for (const item of items) {
    let value = key(item, groupBy);
    if (period !== null) {
      const date = readDayValue(item, groupBy, zone);
      if (!date || !dayFromText(date)) {
        unplaced++;
        continue;
      }
      if ((windowStart && date < windowStart) || (until && date > until)) {
        outsideWindow++;
        continue;
      }
      value = startOf(date).toISODate();
      if (!value) {
        unplaced++;
        continue;
      }
    }
    push(groups, value, item);
    if (splitBy !== null) push(split, key(item, splitBy), item);
  }
  function totals(rows: readonly Item[]) {
    return {
      children: rows.length,
      total: sum
        ? rows.reduce((acc, row) => {
            const amount = row.properties[view.measureProperty ?? ''];
            return acc + (typeof amount === 'number' ? amount : 0);
          }, 0)
        : null,
    };
  }
  const ranked = [...split].sort((a, b) => b[1].length - a[1].length);
  const series = ranked
    .slice(0, MAXIMUM_SERIES)
    .map(([value, rows]) => ({ value, other: false, ...totals(rows) }));
  const rest = ranked.slice(MAXIMUM_SERIES);
  const others = new Set(rest.map(([value]) => value));
  if (rest.length > 0)
    series.push({ value: null, other: true, ...totals(rest.flatMap(([, rows]) => rows)) });
  const maxBuckets = 24;
  let keys = [...groups.keys()];
  if (isChartPeriod(period)) {
    // Include gaps so a quiet month reads as zero, never a shortened time axis.
    keys.sort();
    const first = windowStart ?? keys[0],
      last = until ?? keys.at(-1);
    if (first && last) {
      let cursor = startOf(first);
      const end = startOf(last);
      keys = [];
      while (cursor <= end && keys.length <= maxBuckets) {
        keys.push(cursor.toISODate());
        cursor = cursor.plus({ [period]: 1 });
      }
    }
  }
  const buckets = keys.slice(0, maxBuckets).map((value) => {
    const rows = groups.get(value) ?? [];
    return {
      value,
      ...totals(rows),
      cells: series.map((s) =>
        totals(
          rows.filter((row) => {
            const v = key(row, splitBy ?? '');
            return s.other ? others.has(v) : s.value === v;
          }),
        ),
      ),
    };
  });
  return inNaturalOrder(
    {
      itemId: 'preview',
      viewId: view.id,
      groupBy,
      measure: view.measure ?? 'count',
      measureProperty: view.measureProperty ?? null,
      children: items.length,
      distinctValues: groups.size,
      truncated: keys.length > buckets.length,
      buckets,
      chartKind: chartKindOf(chart?.kind),
      period,
      splitBy,
      from: period ? (windowStart ?? buckets[0]?.value ?? null) : null,
      to: period
        ? keys.length > maxBuckets
          ? (buckets.at(-1)?.value ?? null)
          : (until ?? buckets.at(-1)?.value ?? null)
        : null,
      series,
      otherSeries: rest.length,
      stacked: chart?.stacked ?? false,
      cumulative: chart?.cumulative ?? false,
      rollingAverage: chart?.rollingAverage ?? false,
      outsideWindow,
      unplaced,
    },
    fields,
  );
}
