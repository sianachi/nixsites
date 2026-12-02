import type { MirrorItem } from '@nix/sync-core/mirror';

import { dailyRootIds } from '../daily-note-ids';
import { formatDay, parseDay } from '../recurrence/days';
import { mergeOccurrences, type Series } from '../recurrence/expand';
import { readRule } from '../recurrence/rule';
import { syncedWorkspaceItems, type ViewAnswer, type ViewCompute, type ViewSource } from '../types';

// Core's GetWorkspaceCalendarHandler ceilings.
const MAXIMUM_ENTRIES = 2_000;
const MAXIMUM_WINDOW_DAYS = 400;
const MAXIMUM_RECURRING_ITEMS = 500;
const DUE_DATE = 'due_date';
const DAILY_DAY = /^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/;

interface Entry {
  readonly itemId: string;
  readonly title: string | null;
  readonly containerId: string;
  readonly containerTitle: string | null;
  readonly dateProperty: string;
  readonly value: string;
  readonly kind: 'date' | 'timestamp';
  readonly generated: boolean;
  readonly completed: boolean | null;
  readonly endProperty: string | null;
  readonly endValue: string | null;
}

interface Unplaceable {
  readonly containerId: string;
  readonly containerTitle: string | null;
  readonly reason: string;
  readonly itemId: string | null;
  readonly itemTitle: string | null;
}

const invalidWindow = (detail: string): ViewAnswer => ({
  status: 400,
  code: 'calendar.invalid_window',
  detail,
});

/** Postgres `jsonb ->> key`: the text of a scalar, null for absent, JSON null or a container. */
const text = (value: unknown): string | null =>
  typeof value === 'string'
    ? value
    : typeof value === 'number' || typeof value === 'boolean'
      ? String(value)
      : null;

const bag = (item: MirrorItem): Record<string, unknown> => item.properties;
const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The calendar view a container places by: the first `calendar` entry, as the array stores it. */
function calendarView(item: MirrorItem): Record<string, unknown> | null {
  const views = item.views?.views;
  if (!Array.isArray(views)) return null;
  const found = (views as unknown[]).find(
    (entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      (entry as { kind?: unknown }).kind === 'calendar',
  );
  return (found ?? null) as Record<string, unknown> | null;
}

/** Core includes dated notes under the provisioned roots, through any year/month folders. */
async function dailyEntries(
  source: ViewSource,
  workspaceId: string,
  items: readonly MirrorItem[],
  placed: ReadonlySet<string>,
  from: string,
  to: string,
): Promise<{ child: MirrorItem; entry: Entry }[] | null> {
  const marked = items.flatMap((child) => {
    const day = text(bag(child).$daily);
    return day !== null && DAILY_DAY.test(day) && day >= from && day <= to && !placed.has(child.id)
      ? [{ child, day }]
      : [];
  });
  if (marked.length === 0) return [];
  const enabled = await source.dailyNotesOnCalendar?.(workspaceId);
  if (enabled === false) return [];
  const roots = new Set(await dailyRootIds(workspaceId));
  const byId = new Map(items.map((item) => [item.id, item]));
  const result: { child: MirrorItem; entry: Entry }[] = [];
  for (const { child, day } of marked) {
    const parent = child.parentId === null ? undefined : byId.get(child.parentId);
    let ancestor = parent;
    const seen = new Set<string>();
    while (ancestor !== undefined && !roots.has(ancestor.id) && !seen.has(ancestor.id)) {
      seen.add(ancestor.id);
      ancestor = ancestor.parentId === null ? undefined : byId.get(ancestor.parentId);
    }
    if (parent === undefined || ancestor === undefined || !roots.has(ancestor.id)) continue;
    if (enabled === undefined) return null;
    result.push({
      child,
      entry: {
        itemId: child.id,
        title: child.title,
        containerId: parent.id,
        containerTitle: parent.title,
        dateProperty: '$daily',
        value: day,
        kind: 'date',
        generated: false,
        completed: null,
        endProperty: null,
        endValue: null,
      },
    });
  }
  return result;
}

export const computeCalendar: ViewCompute = async (source, request, match) => {
  const from = request.url.searchParams.get('from');
  const to = request.url.searchParams.get('to');
  if (from === null || from === '' || to === null || to === '')
    return invalidWindow("Both 'from' and 'to' are required, as yyyy-MM-dd.");

  const first = parseDay(from);
  if (first === null)
    return invalidWindow(`'${from}' is not a date. Windows are given as yyyy-MM-dd.`);
  const last = parseDay(to);
  if (last === null)
    return invalidWindow(`'${to}' is not a date. Windows are given as yyyy-MM-dd.`);
  if (last < first) return invalidWindow(`The window ends (${to}) before it begins (${from}).`);
  if (last - first + 1 > MAXIMUM_WINDOW_DAYS)
    return invalidWindow(
      `The window covers ${String(last - first + 1)} days, and the most one read may cover is ${String(MAXIMUM_WINDOW_DAYS)}.`,
    );

  const workspaceId = (match[1] ?? '').toLowerCase();
  const synced = await syncedWorkspaceItems(source, workspaceId);
  if (synced === null) return null;
  const items = synced.filter((item) => item.lifecycleState === 'active');

  const children = new Map<string, MirrorItem[]>();
  for (const item of items) {
    if (item.parentId === null) continue;
    const siblings = children.get(item.parentId);
    if (siblings === undefined) children.set(item.parentId, [item]);
    else siblings.push(item);
  }

  // A lock's withheld metadata (views, recurrence) cannot be told from "none"; never guess.
  if (items.some((item) => item.locked && children.has(item.id))) return null;

  const chosen = items.flatMap((container) => {
    const view = calendarView(container);
    return view === null || container.locked
      ? []
      : [
          {
            container,
            dateProperty: text(view.dateProperty),
            endProperty: text(view.endDateProperty),
          },
        ];
  });

  const unplaceableContainers: Unplaceable[] = chosen
    .filter((entry) => entry.dateProperty === null)
    .map(({ container }) => ({
      containerId: container.id,
      containerTitle: container.title,
      reason: 'no_date_property',
      itemId: null,
      itemTitle: null,
    }));

  const dated = chosen.flatMap((entry) =>
    entry.dateProperty === null ? [] : [{ ...entry, dateProperty: entry.dateProperty }],
  );
  // A locked child hides its own recurrence rule, which Core still reads.
  if (
    dated.some(
      ({ container }) => children.get(container.id)?.some((child) => child.locked) === true,
    )
  )
    return null;

  // Concrete entries: the earliest MAXIMUM_ENTRIES by (value, seq, id), then listed by (value, id).
  const placed = dated.flatMap(({ container, dateProperty, endProperty }) =>
    (children.get(container.id) ?? []).flatMap((child) => {
      const value = text(bag(child)[dateProperty]);
      const day = value?.slice(0, 10);
      return value === null || day === undefined || day < from || day > to
        ? []
        : [
            {
              child,
              entry: {
                itemId: child.id,
                title: child.title,
                containerId: container.id,
                containerTitle: container.title,
                dateProperty,
                value,
                kind: value.length === 10 ? 'date' : 'timestamp',
                generated: false,
                completed: null,
                endProperty,
                endValue: endProperty === null ? null : text(bag(child)[endProperty]),
              } satisfies Entry,
            },
          ];
    }),
  );
  const daily = await dailyEntries(
    source,
    workspaceId,
    items,
    new Set(placed.map(({ child }) => child.id)),
    from,
    to,
  );
  if (daily === null) return null;
  const concrete = [...placed, ...daily]
    .sort(
      (a, b) =>
        order(a.entry.value, b.entry.value) ||
        Number(BigInt(a.child.seq) - BigInt(b.child.seq)) ||
        order(a.child.id, b.child.id),
    )
    .slice(0, MAXIMUM_ENTRIES)
    .map(({ entry }) => entry)
    .sort((a, b) => order(a.value, b.value) || order(a.itemId, b.itemId));

  // Recurring candidates: the container's chosen property, the item's own rule and due date.
  const candidates = dated
    .flatMap(({ container, dateProperty }) =>
      (children.get(container.id) ?? [])
        .filter((child) => {
          if (child.recurrence === null) return false;
          const dueDay = text(bag(child).due_date)?.slice(0, 10) ?? null;
          const until = text(child.recurrence.until);
          return (dueDay === null || dueDay <= to) && (until === null || until >= from);
        })
        .map((child) => ({ container, dateProperty, child })),
    )
    .sort(
      (a, b) => Number(BigInt(a.child.seq) - BigInt(b.child.seq)) || order(a.child.id, b.child.id),
    )
    .slice(0, MAXIMUM_RECURRING_ITEMS);

  const drawable: Series<(typeof candidates)[number]>[] = [];
  const unplaceableCandidates: Unplaceable[] = [];
  for (const candidate of candidates) {
    const anchor = parseDay(text(bag(candidate.child).due_date)?.slice(0, 10));
    const rule = readRule(candidate.child.recurrence);
    const reason =
      candidate.dateProperty !== DUE_DATE
        ? 'calendar_not_by_due_date'
        : anchor === null
          ? 'no_due_date'
          : rule === null
            ? 'unreadable_rule'
            : null;
    if (reason !== null || anchor === null || rule === null)
      unplaceableCandidates.push({
        containerId: candidate.container.id,
        containerTitle: candidate.container.title,
        reason: reason ?? 'unreadable_rule',
        itemId: candidate.child.id,
        itemTitle: candidate.child.title,
      });
    else drawable.push({ owner: candidate, rule, anchor });
  }

  const merge = mergeOccurrences(
    drawable,
    first,
    last,
    Math.max(0, MAXIMUM_ENTRIES - concrete.length),
  );

  // Both lists are sorted by value; ties keep the stored entry first.
  const rows: Entry[] = [];
  let next = 0;
  for (const occurrence of merge.occurrences) {
    const value = formatDay(occurrence.day);
    let stored = concrete[next];
    while (stored !== undefined && order(stored.value, value) <= 0) {
      rows.push(stored);
      stored = concrete[++next];
    }
    const { child, container, dateProperty } = occurrence.owner;
    rows.push({
      itemId: child.id,
      title: child.title,
      containerId: container.id,
      containerTitle: container.title,
      dateProperty,
      value,
      kind: 'date',
      generated: true,
      completed: occurrence.completed,
      endProperty: null,
      endValue: null,
    });
  }
  rows.push(...concrete.slice(next));

  return {
    status: 200,
    body: {
      workspaceId,
      from,
      to,
      entries: rows,
      unplaceable: [...unplaceableContainers, ...unplaceableCandidates],
      entryLimit: MAXIMUM_ENTRIES,
      entriesTruncated: rows.length >= MAXIMUM_ENTRIES,
      seriesTruncated: candidates.length >= MAXIMUM_RECURRING_ITEMS || merge.truncated,
    },
  };
};
