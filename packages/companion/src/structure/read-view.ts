import {
  itemChart,
  structure,
  views,
  workspaceQuery,
  type ItemChart,
  type QueryGroup,
  type WorkspaceQueryResults,
  type WorkspaceAggregate,
  type WorkspaceAggregateQuery,
  type WorkspaceQueryMatch,
} from '@nix/api-client';
import { isComputedType, SORTED_VIEW_KINDS } from '@nix/structure-spec';
import { z } from 'zod';
import { canReadOpaqueWorkspaceData, checkItem, petSourceIds } from '../guards.js';
import type { CompanionPorts } from '../ports.js';
import { MAX_LOCK_CHECKS, voiceRows } from '../read/locks.js';
import { WorkspaceToolRefusal } from '../tool-args.js';
import { describeView, type ReadStructureView } from './read-structure.js';

export const MAX_VIEW_SAMPLE = 25;
const MAX_AGGREGATES = 4;
/** Core's six named series and its possible Other series. */
const MAX_CHART_SERIES = 7;

export const readViewQuerySchema = z
  .strictObject({
    viewId: z.string().min(1).max(128),
    rowId: z.uuid().optional(),
    rowTitle: z
      .string()
      .trim()
      .min(1)
      .max(240)
      .refine((title) => !title.includes('\0'))
      .optional(),
    rowMatch: z
      .strictObject({
        key: z.string().min(1).max(128),
        value: z
          .string()
          .min(1)
          .max(240)
          .refine((value) => !!value.trim() && !value.includes('\0')),
      })
      .optional(),
    pageSize: z.int().min(1).max(MAX_VIEW_SAMPLE).default(MAX_VIEW_SAMPLE),
    cursor: z.string().max(1024).optional(),
  })
  .refine((query) => (!query.rowId || !query.rowTitle) && (!query.rowMatch || !!query.rowTitle));

function normalizedTitle(title: string) {
  return title.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

export interface ReadViewResult {
  item: { id: string; title: string; type: string };
  view: ReadStructureView;
  viewVersion?: string;
  /** Generated from the authorized item and saved view, never from a model URL. */
  href?: string;
  source: 'workspace_query' | 'chart' | 'configuration_only';
  today: string;
  timeZone: string;
  /** Whether the saved filter rules were applied to these rows by Core. */
  appliedViewRules: boolean;
  results: (WorkspaceQueryResults['results'][number] & { eventHref?: string })[];
  returned: number;
  totalCount: number | null;
  truncated: boolean;
  /** No cursor is manufactured: the current Core query contracts expose limits, not pages. */
  nextCursor: null;
  limits: string[];
  /** Aggregate contributors and matches beyond the sample cannot all be lock-probed without
   * unbounded reads. The executor uses this flag to hold later writes for owner review. */
  hasUnboundedProvenance: boolean;
  groups?: QueryGroup[];
  aggregates?: WorkspaceAggregate[];
  chart?: ItemChart;
  chartSampleTruncated?: boolean;
}

async function visibleRows<Row extends WorkspaceQueryResults['results'][number]>(
  ports: CompanionPorts,
  workspaceId: string,
  rows: readonly Row[],
  signal: AbortSignal,
  noteRoot?: string,
): Promise<Row[]> {
  const invalidChild = () =>
    new WorkspaceToolRefusal(
      'I could not verify the direct children of this note. Refresh the view and try again.',
    );
  if (noteRoot && rows.some((row) => row.containerId !== noteRoot || row.id === noteRoot))
    throw invalidChild();
  const allowed = await petSourceIds(
    ports,
    workspaceId,
    rows.flatMap(({ id, containerId }) => [id, containerId]),
    signal,
    noteRoot,
  );
  // A row can move after Core's query. Verify its live parent again before
  // disclosing its contents, and never return a partial scoped result on failure.
  if (
    noteRoot &&
    rows.length &&
    (!allowed.has(noteRoot) || rows.some((row) => !allowed.has(row.id)))
  )
    throw invalidChild();
  return rows.flatMap((row) => {
    if (!allowed.has(row.id)) return [];
    if (row.containerId === null || allowed.has(row.containerId)) return [row];
    return [{ ...row, containerId: null, containerTitle: null }];
  });
}

/** Reads saved configuration before its data. All row selection and folds run in Core, so a
 * sampling limit is spent on visible matching rows rather than a first page filtered afterwards.
 * Specialty renderers and transient browser rules are explicitly outside this stored read. */
export async function readView(
  ports: CompanionPorts,
  workspaceId: string,
  itemId: string,
  queryJson: string,
  signal: AbortSignal,
  boundedVoiceRead = false,
  noteRoot?: string,
): Promise<ReadViewResult> {
  if (noteRoot && itemId !== noteRoot)
    throw new WorkspaceToolRefusal('Only views of this note are available.');
  const bounded = boundedVoiceRead || !!noteRoot;
  let raw: unknown;
  try {
    raw = JSON.parse(queryJson) as unknown;
  } catch {
    throw new WorkspaceToolRefusal(
      'read_view query must be JSON with viewId and optional pageSize (1 to 25).',
    );
  }
  const parsed = readViewQuerySchema.safeParse(raw);
  if (!parsed.success)
    throw new WorkspaceToolRefusal(
      'read_view requires viewId. Pass either rowId or rowTitle to check one row. Only rowTitle can include rowMatch with an exact key and value. Optional pageSize is 1 to 25. No additional rules are accepted.',
    );
  const request = parsed.data;
  if (request.cursor)
    throw new WorkspaceToolRefusal(
      'Core view reads do not support cursors. This tool returns a bounded sample, not a page that can be continued.',
    );

  const item = await checkItem(ports, workspaceId, itemId, signal);
  const options = { signal, forceRefresh: true };
  const [configuration, schema] = await Promise.all([
    ports.core.query(views.containerViewConfigurations(itemId), options),
    ports.core.query(structure.effectiveSchema(itemId), options),
  ]);
  const rawView = configuration.views.find((candidate) => candidate.id === request.viewId);
  if (rawView === undefined)
    throw new WorkspaceToolRefusal('This view was not found on the item. No result was read.');
  const view = describeView(
    rawView,
    configuration,
    new Map(schema.properties.map((property) => [property.key, property.label])),
  );
  const base: ReadViewResult = {
    item: { id: item.id, title: item.title, type: item.type },
    view,
    ...(configuration.version ? { viewVersion: configuration.version } : {}),
    ...(view.canRender && /^[a-zA-Z0-9_-]{1,128}$/.test(view.id)
      ? { href: `/w/${workspaceId}?item=${item.id}&view=${view.id}` }
      : {}),
    source: 'configuration_only',
    today: ports.clock.today(),
    timeZone: ports.clock.timeZone(),
    appliedViewRules: false,
    results: [],
    returned: 0,
    totalCount: null,
    truncated: false,
    nextCursor: null,
    limits: [
      'This read uses saved configuration. Temporary browser filters, personally hidden items and collapsed groups are not reproduced.',
    ],
    hasUnboundedProvenance: false,
  };
  if (!view.canRender)
    throw new WorkspaceToolRefusal(
      'Core marks this view as unrenderable. Inspect read_structure for its configured fields and types. No data result was attempted; this is not an empty view.',
    );
  if (noteRoot && !(SORTED_VIEW_KINDS as readonly string[]).includes(view.kind))
    throw new WorkspaceToolRefusal('This note chat can only inspect views of its direct children.');
  if (
    (request.rowId || request.rowTitle) &&
    !(SORTED_VIEW_KINDS as readonly string[]).includes(view.kind)
  )
    throw new WorkspaceToolRefusal(
      'Row matching needs a saved view with supported filters. Read its structure first.',
    );
  if (view.kind === 'chart') {
    const showWithholdingMessage = () =>
      new WorkspaceToolRefusal(
        'Nix could not verify that this chart excludes withheld items. Read individual items instead.',
      );
    if (!(await canReadOpaqueWorkspaceData(ports, workspaceId, signal)))
      throw showWithholdingMessage();
    const chart = await ports.core.query(itemChart.itemChart(itemId, view.id), options);
    if (!(await canReadOpaqueWorkspaceData(ports, workspaceId, signal)))
      throw showWithholdingMessage();
    const sampleTruncated =
      chart.buckets.length > request.pageSize ||
      chart.series.length > MAX_CHART_SERIES ||
      chart.buckets.some((bucket) => bucket.cells.length > MAX_CHART_SERIES);
    base.limits.push(
      'Chart buckets and totals are computed by Core over the chart source. This is aggregate evidence, not item rows; the bucket sample may omit buckets.',
    );
    if (view.filters.length > 0)
      base.limits.push(
        "The current Core chart endpoint does not apply this view's saved filters. These chart totals must not be described as filtered.",
      );
    return {
      ...base,
      source: 'chart',
      appliedViewRules: view.filters.length === 0,
      totalCount: chart.children,
      returned: Math.min(chart.buckets.length, request.pageSize),
      truncated: chart.truncated || sampleTruncated,
      chart: {
        ...chart,
        series: chart.series.slice(0, MAX_CHART_SERIES),
        buckets: chart.buckets.slice(0, request.pageSize).map((bucket) => ({
          ...bucket,
          cells: bucket.cells.slice(0, MAX_CHART_SERIES),
        })),
      },
      chartSampleTruncated: sampleTruncated,
      hasUnboundedProvenance: true,
    };
  }

  // Stored formulas and rollups have no matching values in Core's ad-hoc query source. A query
  // over those keys would look exact while disagreeing with the computed values on screen.
  const computed = new Set(
    schema.properties
      .filter((property) => isComputedType(property.type))
      .map((property) => property.key),
  );
  const appliesSavedRules = (SORTED_VIEW_KINDS as readonly string[]).includes(view.kind);
  const filterKeys = view.filters.flatMap(
    (rule) => rule.any?.map((condition) => condition.property) ?? [rule.property],
  );
  if (appliesSavedRules && filterKeys.some((key) => key !== null && computed.has(key))) {
    base.limits.push(
      'A saved filter names a computed field. Core workspace queries match stored values, so they cannot faithfully evaluate this view. No data result was attempted; this is not an empty view.',
    );
    return base;
  }

  const match: WorkspaceQueryMatch = {
    scope: { parentId: itemId, descendants: false },
    filters: appliesSavedRules ? view.filters : [],
    today: base.today,
    ...(!appliesSavedRules || view.groupBy === null
      ? {}
      : { groupBy: { property: view.groupBy, order: view.groupOrder } }),
  };
  const sort = !appliesSavedRules
    ? undefined
    : (view.sorts[0] ??
      (view.sortBy === null
        ? undefined
        : { property: view.sortBy, descending: view.sortDescending }));
  function withEventLink(row: WorkspaceQueryResults['results'][number]) {
    const date = view.dateProperty ? row.properties[view.dateProperty] : undefined;
    return view.kind === 'calendar' &&
      typeof date === 'string' &&
      /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(date) &&
      base.href &&
      row.containerId === itemId &&
      z.uuid().safeParse(row.id).success
      ? { ...row, eventHref: base.href + '&event=' + row.id }
      : row;
  }
  // Let Core match the target and saved rules before limiting the results.
  // A second title match is enough to refuse an ambiguous edit. Never disclose
  // other rows, counts or group labels while verifying an individual match.
  if (request.rowId || request.rowTitle) {
    const extra = request.rowMatch;
    // A distinguishing field may only narrow the saved match. Use a declared
    // string value, never a computed, structural, internal or arbitrary key.
    if (
      extra &&
      !schema.properties.some(
        (property) =>
          property.key === extra.key &&
          !property.key.startsWith('$') &&
          ['text', 'select', 'date', 'datetime'].includes(property.type),
      )
    )
      throw new WorkspaceToolRefusal(
        'Use an exact text, select, date or datetime field key from read_structure to distinguish rows.',
      );
    const { results, truncated } = await ports.core.execute(
      workspaceQuery.runWorkspaceQuery(workspaceId, {
        scope: {
          parentId: itemId,
          descendants: false,
          ...(request.rowTitle
            ? { rowTitle: request.rowTitle }
            : request.rowId
              ? { rowId: request.rowId }
              : {}),
        },
        filters: extra
          ? [...view.filters, { property: extra.key, operator: 'equals', value: extra.value }]
          : view.filters,
        today: base.today,
        limit: request.rowId ? 1 : 2,
      }),
      { signal },
    );
    const title = request.rowTitle && normalizedTitle(request.rowTitle);
    const selected = results.filter(
      (row) =>
        row.workspaceId === workspaceId &&
        row.containerId === itemId &&
        (!extra ||
          (Object.hasOwn(row.properties, extra.key) &&
            row.properties[extra.key] === extra.value)) &&
        (title ? normalizedTitle(row.title ?? '') === title : row.id === request.rowId),
    );
    // A partial result cannot establish uniqueness. Do not disclose whether a
    // title has a second match, is withheld, or simply was not found.
    const candidates = selected.length === 1 && (!title || !truncated) ? selected : [];
    const visible = await visibleRows(ports, workspaceId, candidates, signal, noteRoot);
    return {
      ...base,
      source: 'workspace_query',
      appliedViewRules: true,
      results: visible.map((row) => withEventLink({ ...row, group: null })),
      returned: visible.length,
      truncated,
      limits: [
        ...base.limits,
        title
          ? 'Only a unique match for the title and any specified field within the saved view can be returned. Without a match, ask for an identifying detail before editing.'
          : 'Only the requested row was checked against the saved view. No result does not prove absence. Do not edit without a verified match.',
      ],
    };
  }
  // Keep room for the view owner when checking every row before a call can share it.
  const limit = bounded ? Math.min(request.pageSize, MAX_LOCK_CHECKS - 1) : request.pageSize;
  const queryMatch = {
    ...match,
    ...(sort === undefined || computed.has(sort.property) ? {} : { sort }),
    limit,
  };
  const summariesPermitted =
    !bounded && (await canReadOpaqueWorkspaceData(ports, workspaceId, signal));
  const result = await ports.core.execute(
    workspaceQuery.runWorkspaceQuery(workspaceId, queryMatch),
    { signal },
  );
  const rows = result.results.slice(0, limit);
  const sample = bounded
    ? voiceRows(rows, (row) => [row.id, row.containerId], new Set([itemId]))
    : rows;
  const visible = await visibleRows(ports, workspaceId, sample, signal, noteRoot);
  const configuredAggregates = appliesSavedRules ? view.aggregates : [];
  const noRedactions =
    visible.length === sample.length && visible.every((row, index) => row === sample[index]);
  // Core's row query returns group counts from the same SQL result. When all contributors
  // are available, use their count instead of an aggregate from a separate snapshot.
  const complete =
    !result.truncated &&
    result.results.length === sample.length &&
    noRedactions &&
    configuredAggregates.length === 0;
  const readOpaqueSummaries = !complete && noRedactions && summariesPermitted;
  const count = readOpaqueSummaries
    ? await ports.core.execute(
        workspaceQuery.aggregateWorkspaceQuery(workspaceId, {
          ...match,
          aggregate: { function: 'count' },
        }),
        { signal },
      )
    : null;
  const aggregates: WorkspaceAggregate[] = [];
  for (const aggregate of (readOpaqueSummaries ? configuredAggregates : []).slice(
    0,
    MAX_AGGREGATES,
  )) {
    const fold = aggregate.function;
    if (!['count', 'sum', 'avg', 'min', 'max'].includes(fold) || computed.has(aggregate.property)) {
      base.limits.push(
        `The ${fold} summary of ${aggregate.property} is not supported by Core's stored-value aggregate read.`,
      );
      continue;
    }
    aggregates.push(
      await ports.core.execute(
        workspaceQuery.aggregateWorkspaceQuery(workspaceId, {
          ...match,
          aggregate: {
            function: fold as WorkspaceAggregateQuery['aggregate']['function'],
            property: aggregate.property,
          },
        }),
        { signal },
      ),
    );
  }
  if (view.aggregates.length > MAX_AGGREGATES)
    base.limits.push(`At most ${String(MAX_AGGREGATES)} configured summaries are read per call.`);
  base.limits.push(
    'The sample uses Core stored-value filter semantics and query ordering. It does not reproduce type-aware UI ordering, computed columns, per-group display limits or nested outline descendants.',
  );
  if (view.sorts.length > 1)
    base.limits.push('Core currently accepts one sort key; only the first saved sort key is used.');
  if (sort !== undefined && computed.has(sort.property))
    base.limits.push(
      'The saved sort names a computed field, so Core default query ordering is used.',
    );
  if (['form', 'interactive_form', 'habit_tracker', 'drive'].includes(view.kind))
    base.limits.push(
      'This result samples matching child items. Specialized submissions, habit check-ins and file previews are not read by this operation.',
    );
  if (!appliesSavedRules)
    base.limits.push(
      'This renderer does not apply saved filters or sorting. The read ignores those settings and samples direct children in Core default query order; its count describes children, not the specialized display.',
    );
  const summariesAllowed =
    (!noteRoot && complete) ||
    (readOpaqueSummaries && (await canReadOpaqueWorkspaceData(ports, workspaceId, signal)));
  if (noteRoot)
    base.limits.push(
      'This note chat shows verified direct children only. Counts, grouping and summaries are omitted.',
    );
  else if (!summariesAllowed)
    base.limits.push(
      'Counts, groups and summaries are unavailable because their contributing items could not be verified.',
    );
  if (summariesAllowed && !complete)
    base.limits.push(
      'Rows, counts and configured summaries are separate Core reads; concurrent changes can make their snapshots differ.',
    );
  if (summariesAllowed && result.groups.length > request.pageSize)
    base.limits.push(
      'Only the first groups fit in this bounded sample. Group counts come from Core, and more groups may exist.',
    );
  return {
    ...base,
    source: 'workspace_query',
    appliedViewRules: appliesSavedRules,
    results: visible.map((row) => withEventLink(summariesAllowed ? row : { ...row, group: null })),
    returned: visible.length,
    totalCount:
      !noteRoot && complete ? visible.length : summariesAllowed ? (count?.count ?? null) : null,
    truncated: result.truncated || result.results.length > visible.length,
    ...(summariesAllowed ? { groups: result.groups.slice(0, request.pageSize), aggregates } : {}),
    // A partial voice read sends only the verified sample, with no out-of-sample
    // summaries or group labels. A failed source check must still hold the call.
    hasUnboundedProvenance: !complete && (!bounded || !noRedactions),
  };
}
