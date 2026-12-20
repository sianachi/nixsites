import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Item } from '@nix/api-client';
import { createNixClient, itemChartSchema, NixApiError } from '@nix/api-client';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

import { ChartBody, ChartView } from '../../../chart/chart-view';
import { aContainer } from '@nix/web-collections/testing/container-fixture';
import { aView } from '@nix/web-collections/testing/view-fixture';
import { onNotice, type Notice } from '@nix/web-foundation/lib/notices';
import { views as aViewSet } from '@nix/web-collections/testing/container-fixture';

/**
 * The chart view: bars over every child, not over the loaded page.
 *
 * The assertions that matter are the honest-state ones. A chart is a summary, and a summary that
 * quietly leaves something out is worse than no summary: the unset bucket has to be drawn, a
 * truncated chart has to say so, and the numbers have to be readable as text rather than only as
 * lengths.
 */

const query = vi.hoisted(() => vi.fn());

// One client for the whole run, as the provider gives in the app: a new object per render would
// make every render look like a new client and read the chart again.
const client = vi.hoisted((): { current: unknown } => ({ current: null }));
const cache = createNixClient({
  baseUrl: 'http://localhost',
  tokens: {
    getAccessToken: () => Promise.resolve(null),
    refreshAccessToken: () => Promise.resolve(null),
  },
}).cache;

vi.mock('@nix/web-platform/api/api-client-provider', () => ({
  useApiClient: () => (client.current ??= { query, cache }),
}));

function chartOf(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    itemId: '11111111-1111-4111-8111-111111111111',
    viewId: 'v1',
    groupBy: 'status',
    measure: 'count',
    measureProperty: null,
    buckets: [
      { value: 'Todo', children: 6, total: null },
      { value: 'Done', children: 3, total: null },
      { value: null, children: 1, total: null },
    ],
    children: 10,
    distinctValues: 3,
    truncated: false,
    ...over,
  };
}

function answer(body: unknown, ok = true, status = 200): void {
  if (ok) {
    // Parsed as the real client parses it, so the defaults a server from before chart types omits
    // are filled exactly as they are in production.
    query.mockResolvedValue(itemChartSchema.parse(body));
    return;
  }

  query.mockRejectedValue(
    status === 404
      ? NixApiError.fromStatus(status)
      : NixApiError.fromProblemDetails(status, body as { code: string }),
  );
}

function renderChart(): void {
  render(
    <ChartView
      container={aContainer({ itemId: '11111111-1111-4111-8111-111111111111' })}
      view={aView({ id: 'v1', kind: 'chart', groupBy: 'status' })}
      onOpen={vi.fn()}
    />,
  );
}

beforeEach(() => {
  query.mockReset();
  answer(chartOf());
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the chart view', () => {
  it('draws a row per bucket with the figure as text', async () => {
    renderChart();

    const todo = await screen.findByRole('row', { name: /todo/i });
    expect(within(todo).getByText('6')).toBeVisible();
  });

  it('draws the children with no value as their own bucket', async () => {
    // A container half of whose children have no status is mostly a container of unset things.
    // Dropping that bucket would misreport every proportion drawn beside it.
    renderChart();

    const unset = await screen.findByRole('row', { name: /unset/i });
    expect(within(unset).getByText('1')).toBeVisible();
  });

  it('says how many items it summarised, so the figures have a denominator', async () => {
    renderChart();

    expect(await screen.findByText(/Counted across all 10 items inside this one/)).toBeVisible();
  });

  it('says so when more groups exist than it drew', async () => {
    answer(chartOf({ truncated: true, distinctValues: 42 }));
    renderChart();

    expect(await screen.findByText(/largest 3 of 42 groups/i)).toBeVisible();
  });

  it('says a container with nothing in it has nothing to summarise', async () => {
    answer(chartOf({ buckets: [], children: 0, distinctValues: 0 }));
    renderChart();

    expect(await screen.findByText(/Nothing to summarise yet/i)).toBeVisible();
  });

  it('says an unfinished chart is unfinished rather than drawing nothing', async () => {
    // An empty chart sends somebody looking for their missing items; the refusal sends them to the
    // configuration that is actually incomplete.
    answer({ code: 'chart.not_configured' }, false, 422);
    renderChart();

    expect(await screen.findByText(/needs a property to group by/i)).toBeVisible();
  });

  it('offers a retry when the chart could not be read at all', async () => {
    answer({ code: 'items.not_found' }, false, 404);
    renderChart();

    expect(await screen.findByRole('button', { name: /try again/i })).toBeVisible();
  });

  it('names the totalled property when the bars total one', async () => {
    answer(
      chartOf({
        measure: 'sum',
        measureProperty: 'estimate',
        buckets: [{ value: 'Todo', children: 6, total: 18 }],
        distinctValues: 1,
      }),
    );
    renderChart();

    await waitFor(() => {
      expect(screen.getByRole('columnheader', { name: 'estimate' })).toBeVisible();
    });
    expect(screen.getByText('18')).toBeVisible();
  });

  it('names the items a time axis could not place rather than dropping them', async () => {
    answer(
      chartOf({
        chartKind: 'line',
        period: 'month',
        buckets: [
          { value: '2026-01-01', children: 2, total: null },
          { value: '2026-02-01', children: 0, total: null },
        ],
        children: 2,
        distinctValues: 2,
        unplaced: 3,
      }),
    );
    renderChart();

    expect(await screen.findByText(/3 items have no date in "status"/)).toBeVisible();
  });

  it('says how many series values were folded into Other', async () => {
    answer(
      chartOf({
        chartKind: 'column',
        splitBy: 'owner',
        buckets: [
          {
            value: 'Todo',
            children: 6,
            total: null,
            cells: [
              { children: 4, total: null },
              { children: 2, total: null },
            ],
          },
        ],
        series: [
          { value: 'Ada', other: false, children: 4, total: null },
          { value: null, other: true, children: 2, total: null },
        ],
        otherSeries: 5,
        children: 6,
        distinctValues: 1,
      }),
    );
    renderChart();

    expect(await screen.findByText(/the other 5 share one series, Other/)).toBeVisible();
    expect(screen.getByRole('columnheader', { name: 'Other (5 values)' })).toBeVisible();
  });

  it('reads the chart again past the cache when its saved configuration changes', async () => {
    const container = aContainer({ itemId: '11111111-1111-4111-8111-111111111111' });
    const before = aView({ id: 'v1', kind: 'chart', groupBy: 'status' });
    const { rerender } = render(<ChartView container={container} view={before} onOpen={vi.fn()} />);
    await screen.findByRole('row', { name: /todo/i });

    answer(chartOf({ chartKind: 'pie' }));
    rerender(
      <ChartView
        container={container}
        view={{
          ...before,
          chart: {
            kind: 'pie',
            period: null,
            splitBy: null,
            lastPeriods: null,
            from: null,
            to: null,
            cumulative: null,
            rollingAverage: null,
            stacked: null,
          },
        }}
        onOpen={vi.fn()}
      />,
    );

    expect(await screen.findByRole('columnheader', { name: 'Share (%)' })).toBeVisible();
    expect(query).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ forceRefresh: true }),
    );
  });

  it('points an unfinished chart at its settings instead of offering a retry', async () => {
    answer({ code: 'chart.not_configured' }, false, 422);
    renderChart();

    expect(await screen.findByText(/Finish it in the settings for this view/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
  });
});

describe('a chart grouped by a priority or a checkbox', () => {
  const field = (key: string, type: string) =>
    [{ key, label: key, type }] as unknown as Parameters<typeof ChartBody>[0]['fields'];
  const rowNames = () => screen.getAllByRole('rowheader').map((header) => header.textContent);

  it('names priority levels and lists them 1 to 4, with no value last', () => {
    const chart = itemChartSchema.parse(
      chartOf({
        groupBy: 'priority',
        buckets: [
          { value: null, children: 5, total: null },
          { value: '3', children: 4, total: null },
          { value: '1', children: 2, total: null },
        ],
        children: 11,
        distinctValues: 3,
      }),
    );
    render(<ChartBody chart={chart} fields={field('priority', 'priority')} />);

    expect(rowNames()).toEqual(['P1 Urgent', 'P3 Normal', 'Unset']);
  });

  it('names checkbox buckets Not checked and Checked, in that order', () => {
    const chart = itemChartSchema.parse(
      chartOf({
        groupBy: 'resolved',
        buckets: [
          { value: 'true', children: 7, total: null },
          { value: 'false', children: 2, total: null },
        ],
        children: 9,
        distinctValues: 2,
      }),
    );
    render(<ChartBody chart={chart} fields={field('resolved', 'checkbox')} />);

    expect(rowNames()).toEqual(['Not checked', 'Checked']);
  });
});

describe('picking a mark', () => {
  const todo = (id: string, title: string, status: string | null): Item =>
    ({ id, title, properties: status === null ? {} : { status } }) as unknown as Item;
  const children = [
    todo('a', 'Paint', 'Todo'),
    todo('b', 'Sand', 'Todo'),
    todo('c', 'Wire', 'Done'),
    todo('d', 'Sweep', null),
  ];
  const payload = itemChartSchema.parse(
    chartOf({
      buckets: [
        { value: 'Todo', children: 2, total: null },
        { value: 'Done', children: 1, total: null },
        { value: null, children: 1, total: null },
      ],
      children: 4,
    }),
  );

  function draw(onOpen = vi.fn()): void {
    render(<ChartBody chart={payload} items={children} onOpen={onOpen} />);
  }

  it('lists the items behind a bar, as many as the figure says, and opens one', () => {
    const onOpen = vi.fn();
    draw(onOpen);

    fireEvent.click(within(screen.getByRole('row', { name: /todo/i })).getByRole('button'));

    const panel = screen.getByRole('complementary', { name: 'Items' });
    expect(within(panel).getByText(/Todo · 2 items/)).toBeVisible();
    expect(within(panel).getAllByRole('listitem')).toHaveLength(2);

    fireEvent.click(within(panel).getByRole('button', { name: 'Sand' }));
    expect(onOpen).toHaveBeenCalledWith('b');
  });

  it('lists the children with no value under Unset', () => {
    draw();

    fireEvent.click(within(screen.getByRole('row', { name: /unset/i })).getByRole('button'));

    expect(within(screen.getByRole('complementary')).getByText('Sweep')).toBeVisible();
  });

  it('clears with the Clear button and Escape', () => {
    draw();
    const bar = () => within(screen.getByRole('row', { name: /done/i })).getByRole('button');

    fireEvent.click(bar());
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(screen.getByText(/to list the items in it/)).toBeVisible();

    fireEvent.click(bar());
    fireEvent.keyDown(bar(), { key: 'Escape' });
    expect(screen.getByText(/to list the items in it/)).toBeVisible();
  });

  it('switches the type from the chart and says so', () => {
    draw();

    fireEvent.click(screen.getByRole('button', { name: 'Pie' }));
    expect(screen.getByText('Showing pie')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pie' })).toHaveAttribute('aria-current', 'true');
  });
});

describe('reading and reshaping a chart in place', () => {
  const fields = [
    { key: 'status', label: 'Status', type: 'select' },
    { key: 'owner', label: 'Owner', type: 'select' },
    { key: 'estimate', label: 'Estimate', type: 'number' },
  ] as unknown as Parameters<typeof ChartBody>[0]['fields'];
  const payload = (over: Record<string, unknown> = {}) =>
    itemChartSchema.parse(
      chartOf({
        ...over,
        buckets: [
          { value: 'Done', children: 3, total: null },
          { value: null, children: 1, total: null },
          { value: 'Todo', children: 6, total: null },
        ],
      }),
    );
  const rowNames = () => screen.getAllByRole('rowheader').map((header) => header.textContent);
  const notices: Notice[] = [];
  let stop = (): void => undefined;

  beforeEach(() => {
    localStorage.clear();
    notices.length = 0;
    stop = onNotice((notice) => notices.push(notice));
  });
  afterEach(() => {
    stop();
    vi.unstubAllGlobals();
  });

  it('orders bars largest first and A to Z with the unset bucket always last, and keeps the choice', () => {
    const { unmount } = render(<ChartBody chart={payload()} fields={fields} viewId="v1" />);

    fireEvent.change(screen.getByLabelText('Order'), { target: { value: 'desc' } });
    expect(rowNames()).toEqual(['Todo', 'Done', 'Unset']);
    fireEvent.change(screen.getByLabelText('Order'), { target: { value: 'az' } });
    expect(rowNames()).toEqual(['Done', 'Todo', 'Unset']);
    fireEvent.change(screen.getByLabelText('Order'), { target: { value: 'asc' } });
    expect(rowNames()).toEqual(['Done', 'Todo', 'Unset']);

    unmount();
    render(<ChartBody chart={payload()} fields={fields} viewId="v1" />);
    expect(screen.getByLabelText('Order')).toHaveValue('asc');
  });

  it('offers no order on a pie', () => {
    render(<ChartBody chart={payload({ chartKind: 'pie' })} fields={fields} />);

    expect(screen.queryByLabelText('Order')).toBeNull();
  });

  it('puts the value and share on every column, and a Share column on bars, when asked', () => {
    const { unmount } = render(
      <ChartBody chart={payload({ chartKind: 'column' })} fields={fields} viewId="v2" />,
    );
    expect(screen.queryByText('60%')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show values' }));
    expect(screen.getByText('60%')).toBeInTheDocument();
    expect(screen.getByText('10%')).toBeInTheDocument();
    unmount();

    render(<ChartBody chart={payload()} fields={fields} viewId="v2" />);
    // The choice was kept, so the bars carry their share without another click.
    expect(screen.getByRole('columnheader', { name: 'Share (%)' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Show values' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('copies the figures in the order drawn and says so', async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText: write } });
    render(<ChartBody chart={payload()} fields={fields} />);
    fireEvent.change(screen.getByLabelText('Order'), { target: { value: 'desc' } });

    fireEvent.click(screen.getByRole('button', { name: 'Copy data' }));

    await waitFor(() => {
      expect(write).toHaveBeenCalledWith(
        expect.stringContaining('Todo,6,60\nDone,3,30\nUnset,1,10'),
      );
    });
    await waitFor(() => {
      expect(notices.at(-1)?.message).toBe('Copied 3 rows as CSV.');
    });
  });

  it('downloads a CSV file only where the browser can save one', async () => {
    render(<ChartBody chart={payload()} fields={fields} />);
    expect(screen.queryByRole('button', { name: 'Download CSV' })).toBeNull();

    vi.stubGlobal('URL', { createObjectURL: () => 'blob:x', revokeObjectURL: vi.fn() });
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    render(<ChartBody chart={payload()} fields={fields} />);
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));

    await waitFor(() => {
      expect(notices.at(-1)?.message).toBe('Downloaded chart-status.csv.');
    });
    expect(click).toHaveBeenCalled();
  });

  it('regroups and re-measures through the stored view, with a label for undo', () => {
    const onConfigure = vi.fn();
    render(<ChartBody chart={payload()} fields={fields} onConfigure={onConfigure} />);

    fireEvent.change(screen.getByLabelText('Group by'), { target: { value: 'owner' } });
    expect(onConfigure).toHaveBeenLastCalledWith('Grouped by Owner', expect.any(Function));
    const change = onConfigure.mock.calls[0]?.[1] as (view: unknown) => { groupBy: string };
    expect(change(aView({ kind: 'chart', groupBy: 'status' })).groupBy).toBe('owner');

    fireEvent.change(screen.getByLabelText('Measure'), { target: { value: 'sum:estimate' } });
    expect(onConfigure).toHaveBeenLastCalledWith('Totalling Estimate', expect.any(Function));
    const total = onConfigure.mock.calls[1]?.[1] as (view: unknown) => Record<string, unknown>;
    expect(total(aView({ kind: 'chart' }))).toMatchObject({
      measure: 'sum',
      measureProperty: 'estimate',
    });
  });

  it('offers no regrouping where the view cannot be written', () => {
    render(<ChartBody chart={payload()} fields={fields} />);

    expect(screen.queryByLabelText('Group by')).toBeNull();
    expect(screen.queryByLabelText('Measure')).toBeNull();
  });

  it('saves the chart type picked in the chart, so it survives a reload', () => {
    const onConfigure = vi.fn();
    render(<ChartBody chart={payload()} fields={fields} onConfigure={onConfigure} />);

    fireEvent.click(screen.getByRole('button', { name: 'Columns' }));

    const change = onConfigure.mock.calls[0]?.[1] as (view: unknown) => { chart: { kind: string } };
    expect(change(aView({ kind: 'chart', groupBy: 'status' })).chart.kind).toBe('column');
  });

  it('writes the regrouping to the stored view of a chart view', async () => {
    const setViews = vi.fn().mockResolvedValue(null);
    const stored = aView({ id: 'v1', kind: 'chart', groupBy: 'status' });
    render(
      <ChartView
        container={aContainer({
          itemId: '11111111-1111-4111-8111-111111111111',
          schema: { properties: fields, declared: fields } as never,
          views: aViewSet([stored]),
          setViews,
        })}
        view={stored}
        onOpen={vi.fn()}
      />,
    );

    fireEvent.change(await screen.findByLabelText('Group by'), { target: { value: 'owner' } });

    expect(setViews).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'v1', groupBy: 'owner' }),
    ]);
  });

  it('says how to reach a mark without a pointer, and words an unset bucket the same everywhere', () => {
    const items = [
      { id: 'a', title: 'Paint', properties: { status: 'Todo' } },
    ] as unknown as Item[];
    render(<ChartBody chart={payload({ chartKind: 'column' })} fields={fields} items={items} />);

    expect(screen.getByText(/With a keyboard, choose a row in the table\./)).toBeVisible();
    expect(rowNames()).toContain('Unset');
  });
});
