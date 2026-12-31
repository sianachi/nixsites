import { checkUndo } from '../core/property-undo';
import { useCompactCollection } from '@nix/web-foundation/layout/zen-presentation';
import type { ItemChart } from '@nix/api-client';
import type { Item } from '@nix/web-collections/core/container-model';
import { Button, Segmented, Select, Text, cn, focusRing, useUndo } from '@nix/ui';
import { publishNotice } from '@nix/web-foundation/lib/notices';
import { saveFile } from '@nix/web-foundation/lib/save-file';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

import {
  EmptyPanel,
  ErrorPanel,
  LoadingPanel,
} from '@nix/web-foundation/components/states/status-panels';
import {
  readPropertyText,
  type PropertyDefinition,
  type View,
} from '@nix/web-collections/core/container-model';
import type { ViewRendererProps } from '../core/view-kinds';
import { Drawing } from './chart-drawing';
import {
  bucketKey,
  bucketLabel,
  CHART_KIND_LABELS,
  chartCaption,
  chartKindOf,
  chartCsv,
  chartLabels,
  CHART_PERIOD_LABELS,
  inChosenOrder,
  inNaturalOrder,
  countOf,
  formatDay,
  isChartPeriod,
  type ChartKind,
  type ChartLabels,
} from './chart-model';
import { ChartControls, type ConfigureChart } from './chart-controls';
import { EMPTY_CHART_OPTIONS, normalizeChartView, offeredChartKinds } from './chart-options';
import { readChartPreferences, writeChartPreferences } from './chart-preferences';
import { Notices } from './chart-notices';
import {
  pickedItems,
  samePick,
  validPick,
  type ChartPick,
  type ChartPicking,
} from './chart-selection';
import { useChart } from './use-chart';

/**
 * The chart view: a container's children summarised into bars, columns, a pie, lines, areas or a
 * year grid.
 *
 * **The third kind whose data is not the loaded children.** Its buckets come from
 * `GET /items/{id}/chart`, computed over every child rather than over the page the container
 * happens to hold - a chart tallied in the browser from the first two hundred of three thousand
 * would be a picture of the first page presented as a picture of the whole. `container.children` is
 * deliberately ignored, and so is `useViewChrome`, whose filter and sort branches are statements
 * about children this view does not draw.
 *
 * **One source for every option.** The chart's type, period, split, window and line options are all
 * read from the server's payload - the stored configuration the buckets were computed from - never
 * mixed with the client's copy of the view, which may already be newer. A change to the stored view
 * changes its fingerprint, and the chart is read again.
 *
 * **Every type is a table that happens to be drawn.** The numbers are text in the markup and the
 * drawing is `aria-hidden` decoration over them, so a screen reader gets the figures rather than a
 * description of a picture, and a copy-paste gets data. Bars keep the oldest form of that rule - the
 * bar sits behind its own row - and every other type draws above a table of the same figures. The
 * year grid's days carry their sentences, with the full table behind a disclosure because a year of
 * days is a long table.
 *
 * **Unset is a bar, and undated and out-of-window are said.** A container half of whose children
 * have no status is mostly a container of unset things, and dropping that bucket would misreport
 * every proportion beside it. On a time axis an item with no date, or one outside the window, has
 * no period to sit in, so it is counted and the chart says how many rather than quietly shrinking.
 */
export function ChartView(props: ViewRendererProps): ReactNode {
  const { container, view } = props;
  const fields = container.schema?.properties ?? [];

  // What the stored configuration is, so a saved change is read again rather than left drawn.
  const fingerprint = JSON.stringify([
    view.groupBy,
    view.measure ?? null,
    view.measureProperty ?? null,
    view.chart ?? null,
  ]);
  const run = useChart(container.itemId ?? '', view.id, fingerprint);
  const undo = useUndo();
  const latest = useRef(container);
  useEffect(() => {
    latest.current = container;
  });

  // Writes the stored view as the view's settings do, then offers Undo from the shared history. The
  // undo puts back this view's chart settings as they were and leaves every other edit alone.
  const configure: ConfigureChart = (label, change) => {
    const stored = container.views?.views ?? [];
    const before = stored.find((candidate) => candidate.id === view.id);
    if (before === undefined) {
      publishNotice({
        key: 'chart-configure',
        message: 'This view is no longer available. Reload it first.',
      });
      return;
    }
    void container
      .setViews(
        stored.map((candidate) => (candidate.id === before.id ? change(candidate) : candidate)),
      )
      .then((refusal) => {
        if (refusal !== null) {
          publishNotice({ key: 'chart-configure', message: refusal });
          return;
        }
        undo.push(label, async () => {
          const { groupBy, measure, measureProperty, chart } = before;
          const failure = await latest.current.setViews(
            (latest.current.views?.views ?? []).map((candidate) =>
              candidate.id === before.id
                ? ({
                    ...candidate,
                    groupBy,
                    ...(measure !== undefined && { measure }),
                    ...(measureProperty !== undefined && { measureProperty }),
                    ...(chart !== undefined && { chart }),
                  } satisfies View)
                : candidate,
            ),
          );
          checkUndo(failure);
        });
      });
  };

  if (run.status === 'loading') {
    return <LoadingPanel label="this chart" />;
  }

  if (run.status === 'error' || run.chart === null) {
    // Retrying cannot finish a configuration or unlock an item, so only a failure that a second
    // attempt could fix offers one.
    const retryable = run.failure === 'unavailable' || run.failure === null;
    return (
      <ErrorPanel
        title="This chart could not be drawn"
        detail={run.error ?? 'The chart could not be read.'}
        action={
          retryable ? (
            <Button
              variant="secondary"
              onClick={() => {
                void run.reload();
              }}
            >
              Try again
            </Button>
          ) : undefined
        }
      />
    );
  }

  return (
    <ChartBody
      chart={run.chart}
      fields={fields}
      items={container.children}
      partial={container.truncated}
      onOpen={props.onOpen}
      viewId={view.id}
      onConfigure={configure}
    />
  );
}

export interface ChartBodyProps {
  readonly chart: ItemChart;
  /** The container's property definitions, which name the keys and values the payload carries. */
  readonly fields?: readonly PropertyDefinition[] | undefined;
  /** The loaded children. When given, a mark can be picked to list the items behind it. */
  readonly items?: readonly Item[] | undefined;
  /** Whether `items` is only the first pages of a larger container. */
  readonly partial?: boolean | undefined;
  readonly onOpen?: ((itemId: string) => void) | undefined;
  /** The view, which keeps this device's order and value-label choices. Without it they are not kept. */
  readonly viewId?: string | undefined;
  /** Writes the stored view (type, grouping, measure). Without it those controls are not offered. */
  readonly onConfigure?: ConfigureChart | undefined;
}

const PICK_NOUN: Record<ChartKind, string> = {
  bar: 'a bar',
  column: 'a column',
  pie: 'a slice',
  line: 'a point',
  area: 'a point',
  year: 'a day',
};

/**
 * A loaded chart, drawn as its type says. Separate from {@link ChartView} so stories and tests can
 * hand it a payload without a server.
 *
 * **What the person does here.** The type, grouping and measure are written to the stored view, as
 * the view's settings write them, with Undo; only the types the payload's period can draw are
 * offered. Order and value labels are this device's own. A bar, column, slice, point or day can be
 * picked to list the items behind it beside the chart (below it on a phone), which writes nothing.
 */
export function ChartBody({
  chart: loaded,
  fields = [],
  items,
  partial = false,
  onOpen,
  viewId,
  onConfigure,
}: ChartBodyProps): ReactNode {
  const compact = useCompactCollection();
  const panel = useRef<HTMLElement>(null);
  // Tied to the stored type it was chosen over: once the saved type changes (this choice saved, or
  // undone) the stored one speaks again.
  const [chosen, setChosen] = useState<{ kind: ChartKind; over: string } | null>(null);
  const [chosenPick, setChosenPick] = useState<ChartPick | null>(null);
  const [preferences, setPreferences] = useState(() =>
    viewId === undefined
      ? { sort: 'natural' as const, values: false }
      : readChartPreferences(viewId),
  );

  const natural = inNaturalOrder(loaded, fields);
  const labels = chartLabels(fields);
  const timeAxis = isChartPeriod(loaded.period);
  const offered = offeredChartKinds(timeAxis, loaded.period).filter(
    (offer) => offer !== 'year' || loaded.period === 'day',
  );
  const stored = chartKindOf(loaded.chartKind);
  const kind =
    chosen !== null && chosen.over === natural.chartKind && offered.includes(chosen.kind)
      ? chosen.kind
      : stored;
  const chart =
    kind === 'bar' || kind === 'column'
      ? inChosenOrder(natural, preferences.sort, labels)
      : natural;
  const caption = chartCaption(chart, labels);
  const pick = validPick(chart, chosenPick);
  const pickId = pick === null ? '' : `${pick.keys.join('|')}#${String(pick.series)}`;

  // Bring the list into view when something is picked (it sits below the chart on a phone).
  useEffect(() => {
    const element = panel.current;
    if (pickId !== '' && element !== null && typeof element.scrollIntoView === 'function') {
      element.scrollIntoView({ block: 'nearest' });
    }
  }, [pickId]);

  if (
    chart.buckets.length === 0 &&
    chart.children === 0 &&
    chart.unplaced === 0 &&
    chart.outsideWindow === 0
  ) {
    return (
      <EmptyPanel
        title="Nothing to summarise yet"
        detail={`This chart groups the items inside this one by "${labels.property(chart.groupBy)}". Add some and it fills in.`}
      />
    );
  }

  function changeKind(next: ChartKind): void {
    if (next === kind) return;
    setChosen({ kind: next, over: loaded.chartKind });
    onConfigure?.(`Chart type: ${CHART_KIND_LABELS[next].toLowerCase()}`, (view: View) =>
      normalizeChartView(
        { ...view, chart: { ...(view.chart ?? EMPTY_CHART_OPTIONS), kind: next } },
        fields,
      ),
    );
  }

  function prefer(next: Partial<typeof preferences>): void {
    const merged = { ...preferences, ...next };
    setPreferences(merged);
    if (viewId !== undefined) writeChartPreferences(viewId, merged);
  }

  const rowHeader = isChartPeriod(chart.period)
    ? CHART_PERIOD_LABELS[chart.period]
    : labels.property(chart.groupBy);

  function copyData(): void {
    const failed = (): void => {
      publishNotice({ key: 'chart-export', message: 'Could not copy the figures.' });
    };
    if (!('clipboard' in navigator)) {
      failed();
      return;
    }
    navigator.clipboard.writeText(chartCsv(chart, labels, rowHeader)).then(() => {
      publishNotice({
        key: 'chart-export',
        message: `Copied ${countOf(chart.buckets.length, 'row')} as CSV.`,
      });
    }, failed);
  }

  function downloadData(): void {
    const name = `chart-${chart.groupBy}.csv`;
    void saveFile(new Blob([chartCsv(chart, labels, rowHeader)], { type: 'text/csv' }), name).then(
      () => {
        publishNotice({ key: 'chart-export', message: `Downloaded ${name}.` });
      },
    );
  }

  function setPick(next: ChartPick | null): void {
    setChosenPick(next);
  }

  const picking: ChartPicking | undefined =
    items === undefined
      ? undefined
      : {
          toggle: (keys, series) => {
            const next = { keys, series: series ?? null };
            setPick(samePick(pick, next) ? null : next);
          },
          isOn: (keys, series) => samePick(pick, { keys, series: series ?? null }),
        };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (
      event.key === 'Escape' &&
      pick !== null &&
      !/^(SELECT|INPUT|TEXTAREA)$/.test(target.tagName)
    ) {
      setPick(null);
    }
  };

  const picked = pick === null || items === undefined ? [] : pickedItems(chart, items, pick);

  return (
    // The key handler is Escape-to-clear for the selection; every pick also has a visible Clear.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      className={cn(
        'grid min-w-0 gap-4 lg:items-start',
        (!compact || pick !== null) && 'lg:grid-cols-[minmax(0,1fr)_calc(var(--spacing)*80)]',
      )}
      onKeyDown={onKeyDown}
    >
      <div className="flex min-w-0 flex-col gap-3">
        <Text as="h3" variant="h6">
          {caption}
        </Text>

        <Notices chart={chart} labels={labels} />

        {compact ? (
          <Select
            aria-label="Chart type"
            className="w-auto self-start"
            value={kind}
            onChange={(event) => {
              const next = offered.find((option) => option === event.target.value);
              if (next !== undefined) changeKind(next);
            }}
          >
            {offered.map((option) => (
              <option key={option} value={option}>
                {CHART_KIND_LABELS[option]}
              </option>
            ))}
          </Select>
        ) : (
          <Segmented
            label="Chart type"
            options={offered.map((offer) => ({ value: offer, label: CHART_KIND_LABELS[offer] }))}
            value={kind}
            onChange={changeKind}
          />
        )}
        <span role="status" className="sr-only">
          {`Showing ${CHART_KIND_LABELS[kind].toLowerCase()}`}
        </span>

        <ChartControls
          chart={chart}
          fields={fields}
          kind={kind}
          sort={preferences.sort}
          values={preferences.values}
          onConfigure={onConfigure}
          onSort={(sort) => {
            prefer({ sort });
          }}
          onValues={(values) => {
            prefer({ values });
          }}
          onCopy={copyData}
          onDownload={typeof URL.createObjectURL === 'function' ? downloadData : undefined}
        />

        {chart.buckets.length === 0 ? (
          <Text variant="bodySmall" tone="muted">
            {timeAxis && chart.from !== null && chart.to !== null
              ? `Nothing between ${formatDay(chart.from)} and ${formatDay(chart.to)}.`
              : timeAxis && chart.from !== null
                ? `Nothing since ${formatDay(chart.from)}.`
                : 'There is nothing to draw.'}
          </Text>
        ) : (
          <div
            key={kind}
            data-enter=""
            className="rounded-md border border-accent/20 bg-surface-raised p-3 shadow-sm"
          >
            <Drawing
              chart={chart}
              kind={kind}
              labels={labels}
              caption={caption}
              picking={picking}
              values={preferences.values}
            />
          </div>
        )}

        <Text variant="note" tone="muted">
          {`${chart.measure === 'sum' ? 'Totalled' : 'Counted'} across ${chart.children === 1 ? 'the 1 item' : `all ${countOf(chart.children, 'item')}`} inside this one${timeAxis ? ' that fall in these periods' : ''}.`}
        </Text>
      </div>

      {picking === undefined || (compact && pick === null) ? null : (
        <aside
          ref={panel}
          aria-label="Items"
          aria-live="polite"
          className="flex min-h-18 flex-col gap-2 rounded-md border border-accent/20 bg-surface bg-linear-to-b from-accent/8 to-transparent p-3 lg:sticky lg:top-4 lg:max-h-[80vh] lg:overflow-auto"
        >
          {pick === null ? (
            <Text variant="bodySmall" tone="muted">
              {`Click or tap ${PICK_NOUN[kind]} to list the items in it.${kind === 'year' ? '' : ' With a keyboard, choose a row in the table.'}`}
            </Text>
          ) : (
            <div
              key={pick.keys.join('|') + String(pick.series)}
              data-enter=""
              className="flex flex-col gap-2"
            >
              <div className="flex items-start justify-between gap-2">
                <Text as="h4" variant="h6">
                  {`${describe(chart, labels, pick)} · ${countOf(picked.length, 'item')}`}
                </Text>
                <Button
                  variant="secondary"
                  aria-label="Clear selection"
                  title="Clear selection (Esc)"
                  onClick={() => {
                    setPick(null);
                  }}
                >
                  Clear
                </Button>
              </div>
              {partial ? (
                <Text variant="note" tone="muted">
                  Only the items loaded so far are listed, so this can be fewer than the figure.
                </Text>
              ) : null}
              {picked.length === 0 ? (
                <Text variant="bodySmall" tone="muted">
                  No items in this one.
                </Text>
              ) : (
                <ul className="flex flex-col">
                  {picked.map((item) => (
                    <li key={item.id} className="flex flex-col border-t border-divider py-2">
                      <button
                        type="button"
                        onClick={() => onOpen?.(item.id)}
                        className={cn(
                          'rounded-sm text-left hover:underline any-pointer-coarse:min-h-(--control-lg)',
                          focusRing,
                        )}
                      >
                        <Text as="span" variant="bodySmall">
                          {item.title === '' ? 'Untitled' : item.title}
                        </Text>
                      </button>
                      <Text variant="caption" tone="muted">
                        {metaOf(item, fields, chart)}
                      </Text>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </aside>
      )}
    </div>
  );
}

/** What a pick is, in words: the bucket (or Other) and the series, if any. */
function describe(chart: ItemChart, labels: ChartLabels, pick: ChartPick): string {
  const [first] = pick.keys;
  const bucket = chart.buckets.find((candidate) => bucketKey(candidate) === first);
  const name =
    pick.keys.length > 1 || bucket === undefined
      ? `Other (${countOf(pick.keys.length, 'value')})`
      : bucketLabel(bucket.value, chart.period, labels, chart.groupBy);
  const series = pick.series === null ? undefined : chart.series[pick.series];
  return series === undefined
    ? name
    : `${name} · ${series.other ? 'Other' : labels.value(chart.splitBy, series.value)}`;
}

/** The first few things worth knowing about an item that the chart is not already saying. */
function metaOf(item: Item, fields: readonly PropertyDefinition[], chart: ItemChart): string {
  return fields
    .filter((field) => field.key !== chart.groupBy && field.key !== chart.splitBy)
    .map((field) => readPropertyText(item, field.key))
    .filter((text) => text !== '')
    .slice(0, 3)
    .join(' · ');
}
