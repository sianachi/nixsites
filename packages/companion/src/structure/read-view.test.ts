import { describe, expect, it } from 'vitest';
import { runWorkspaceTool } from '../run.js';
import { createFakePorts } from '../testing/fake-ports.js';
import { loadPreviewContext } from '../context.js';
import { workspaceToolSchema } from '../tool-args.js';
import { readView } from './read-view.js';

const workspaceId = '11111111-1111-4111-8111-111111111111';
const itemId = '22222222-2222-4222-8222-222222222222';
const rowId = '33333333-3333-4333-8333-333333333333';
const row = {
  id: rowId,
  workspaceId,
  containerId: itemId,
  containerTitle: 'Tasks',
  title: 'Prepare',
  type: 'note',
  properties: { status: 'Ready', due: '2026-09-25' },
};
const view = {
  id: 'work',
  name: 'Work',
  kind: 'list',
  filters: [{ property: 'status', operator: 'equals', value: 'Ready' }],
  groupBy: 'status',
  groupOrder: ['Ready', 'Done'],
  sorts: [{ property: 'due', descending: false }],
  aggregates: [{ property: 'hours', function: 'sum' }],
};

function setup(
  overrides: Record<string, unknown> = {},
  hasProtectedItems = false,
  lockedId?: string,
  rowParent = itemId,
  reminder?: string,
) {
  const fake = createFakePorts();
  fake.query.mockImplementation((endpoint: { operation: string; path?: string }) => {
    if (endpoint.operation === 'locks.get')
      return Promise.resolve({ locked: !!lockedId && endpoint.path?.includes(lockedId) });
    if (endpoint.operation === 'items.get')
      return Promise.resolve({
        id: endpoint.path?.split('/').at(-1),
        workspaceId: endpoint.path?.endsWith('/foreign') ? 'outside' : workspaceId,
        parentId: endpoint.path?.endsWith(rowId) ? rowParent : null,
        title: 'Tasks',
        properties: endpoint.path?.endsWith(rowId)
          ? {
              status: 'Ready',
              due: '2026-09-25',
              ...(reminder ? { reminder } : {}),
              private: 'Unrelated',
              $reminder_set_by: 'operator',
            }
          : {},
        updatedAt: '2026-10-01T10:20:00Z',
        type: 'note',
      });
    if (endpoint.operation === 'items.getWorkspacePetProtection')
      return Promise.resolve({ hasProtectedItems });
    if (endpoint.operation === 'views.getConfigurations')
      return Promise.resolve({
        views: [{ ...view, ...overrides }],
        version: 'saved-version',
        unrenderable: [],
        default: 'work',
        hideDocument: false,
      });
    if (endpoint.operation === 'schema.get')
      return Promise.resolve({
        properties: [
          { key: 'status', label: 'Status', type: 'select' },
          { key: 'due', label: 'Due', type: 'date' },
          { key: 'estimate', label: 'Estimate', type: 'formula' },
        ],
        declared: [],
        inherit: true,
      });
    if (endpoint.operation === 'chart.run')
      return Promise.resolve({
        itemId,
        viewId: 'work',
        groupBy: 'due',
        measure: 'count',
        measureProperty: null,
        buckets: Array.from({ length: 40 }, (_, i) => ({
          value: String(i),
          children: 2,
          total: null,
          cells: [],
        })),
        children: 80,
        distinctValues: 40,
        truncated: false,
        chartKind: 'line',
        period: 'day',
        splitBy: null,
        series: [],
        otherSeries: 0,
        from: null,
        to: null,
        outsideWindow: 0,
        unplaced: 3,
        stacked: false,
        cumulative: false,
        rollingAverage: false,
      });
    throw new Error(`Unexpected query ${endpoint.operation}`);
  });
  fake.execute.mockImplementation(
    (endpoint: { operation: string; body: { aggregate?: { function: string } } }) =>
      Promise.resolve(
        endpoint.operation === 'workspaceQuery.run'
          ? {
              workspaceId,
              today: '2026-09-25',
              results: [{ ...row, group: 'Ready' }],
              limit: 25,
              truncated: true,
              groupBy: 'status',
              groups: [{ key: 'Ready', label: 'Ready', count: 42 }],
            }
          : {
              workspaceId,
              today: '2026-09-25',
              function: endpoint.body.aggregate?.function,
              property: 'hours',
              groupBy: 'status',
              groups: [],
              total: 120,
              count: 42,
              skipped: endpoint.body.aggregate?.function === 'sum' ? 3 : 0,
              groupCount: 1,
              truncated: false,
            },
      ),
  );
  return fake;
}

const voiceRequest = JSON.stringify({
  operation: 'read_view',
  itemId,
  parentId: '',
  query: '{"viewId":"work"}',
  title: '',
  markdown: '',
  propertiesJson: '',
});

describe('pet view result evidence', () => {
  it.each([false, true])(
    'reads only the saved direct children of a note (read only %s)',
    async (readOnly) => {
      const fake = setup();
      const outcome = await runWorkspaceTool(fake.ports, workspaceId, voiceRequest, fake.signal, {
        scope: { rootItemId: itemId, readOnly },
      });
      expect(JSON.parse(outcome.text)).toMatchObject({
        appliedViewRules: true,
        results: [{ id: rowId, containerId: itemId, group: null }],
        totalCount: null,
      });
      expect(outcome.sourceItemIds).toEqual([itemId, rowId]);
      expect(JSON.parse(outcome.text)).not.toHaveProperty('groups');
      expect(JSON.parse(outcome.text)).not.toHaveProperty('aggregates');
      expect(fake.execute).toHaveBeenCalledOnce();
      expect(fake.execute.mock.calls[0]?.[0]).toMatchObject({
        body: { scope: { parentId: itemId, descendants: false }, filters: view.filters },
      });
    },
  );
  it('refuses a chart before reading contributors outside the selected note', async () => {
    const fake = setup({ kind: 'chart' });
    await expect(
      runWorkspaceTool(fake.ports, workspaceId, voiceRequest, fake.signal, {
        scope: { rootItemId: itemId, readOnly: true },
      }),
    ).rejects.toThrow('direct children');
    expect(fake.execute).not.toHaveBeenCalled();
    expect(
      fake.query.mock.calls.some(
        ([entry]) => (entry as { operation: string }).operation === 'chart.run',
      ),
    ).toBe(false);
  });
  it('refuses a view sample when a row moved out of the note before sharing', async () => {
    const fake = setup({}, false, undefined, workspaceId);
    await expect(
      runWorkspaceTool(fake.ports, workspaceId, voiceRequest, fake.signal, {
        scope: { rootItemId: itemId, readOnly: true },
      }),
    ).rejects.toThrow('direct children');
  });
  it('never follows a foreign container from a note query or returns totals from another source', async () => {
    const fake = setup();
    fake.execute.mockResolvedValueOnce({
      results: [{ ...row, containerId: workspaceId }],
      groups: [{ label: 'Outside' }],
      truncated: false,
    });
    await expect(
      runWorkspaceTool(fake.ports, workspaceId, voiceRequest, fake.signal, {
        scope: { rootItemId: itemId, readOnly: false },
      }),
    ).rejects.toThrow('direct children');
    expect(JSON.stringify(fake.query.mock.calls)).not.toContain('/items/' + workspaceId);
  });
  it('binds a scoped property review to the root view and refuses a fresh mismatch', async () => {
    const fake = setup();
    const args = workspaceToolSchema.parse({
      ...JSON.parse(voiceRequest),
      operation: 'set_properties',
      itemId: rowId,
      query: '',
      propertiesJson: '{"status":"Done"}',
      specJson: JSON.stringify({ view: { containerId: itemId, viewId: 'work' } }),
    });
    const scope = { rootItemId: itemId, readOnly: false };
    const review = await loadPreviewContext(fake.ports, workspaceId, args, fake.signal, scope);
    expect(review.propertyReview).toMatchObject({
      parentId: itemId,
      viewId: 'work',
      viewVersion: 'saved-version',
    });
    fake.execute.mockResolvedValueOnce({ results: [], groups: [], truncated: false });
    await expect(
      runWorkspaceTool(fake.ports, workspaceId, JSON.stringify(args), fake.signal, {
        scope,
        fence: review.fingerprint,
      }),
    ).rejects.toThrow('verify this row');
    expect(
      fake.execute.mock.calls.every(
        ([entry]) => (entry as { operation: string }).operation === 'workspaceQuery.run',
      ),
    ).toBe(true);
  });
  it('links a calendar event only when the configured date has a value', async () => {
    for (const dateProperty of ['due', 'empty']) {
      const { ports, signal } = setup({ kind: 'calendar', dateProperty });
      const result = await readView(ports, workspaceId, itemId, '{"viewId":"work"}', signal);
      expect(result.results[0]?.eventHref).toEqual(
        dateProperty === 'due'
          ? `/w/${workspaceId}?item=${itemId}&view=work&event=${rowId}`
          : undefined,
      );
    }
  });
  it('shows only the old values being changed on this exact row when reviewing a view edit', async () => {
    const { ports, signal } = setup();
    const args = workspaceToolSchema.parse({
      operation: 'set_properties',
      itemId: rowId,
      parentId: '',
      title: '',
      markdown: '',
      query: '',
      propertiesJson: JSON.stringify({
        status: 'Done',
        reminder: '2099-10-04T09:00[Europe/London]',
      }),
      specJson: JSON.stringify({ view: { containerId: itemId, viewId: 'work' } }),
    });
    const reviewed = await loadPreviewContext(ports, workspaceId, args, signal);
    expect(reviewed.previousProperties).toEqual({ status: 'Ready', reminder: null });
    expect(
      (await loadPreviewContext(ports, workspaceId, { ...args, specJson: '' }, signal))
        .previousProperties,
    ).toEqual({ status: 'Ready', reminder: null });
  });

  it('shows only the current reminder when cancelling outside a saved view', async () => {
    const { ports, signal } = setup({}, false, undefined, itemId, '2099-10-04T08:00:00+00:00[UTC]');
    const args = workspaceToolSchema.parse({
      operation: 'set_properties',
      itemId: rowId,
      parentId: '',
      title: '',
      markdown: '',
      query: '',
      propertiesJson: JSON.stringify({ reminder: null }),
      specJson: '',
    });
    const context = await loadPreviewContext(ports, workspaceId, args, signal);
    expect(context.previousProperties).toEqual({ reminder: '2099-10-04T08:00:00+00:00[UTC]' });
    expect(context.viewName).toBeUndefined();
  });

  it('requires the previewed row to still be in the saved view before writing', async () => {
    const { ports, signal, execute } = setup();
    const args = workspaceToolSchema.parse({
      operation: 'set_properties',
      itemId: rowId,
      parentId: '',
      title: '',
      markdown: '',
      query: '',
      propertiesJson: '{"status":"Done"}',
      specJson: JSON.stringify({ view: { containerId: itemId, viewId: 'work' } }),
    });
    const { fingerprint, viewName, propertyReview } = await loadPreviewContext(
      ports,
      workspaceId,
      args,
      signal,
    );
    expect(propertyReview).toEqual({
      workspaceId,
      parentId: itemId,
      updatedAt: '2026-10-01T10:20:00Z',
      viewId: 'work',
      viewVersion: 'saved-version',
    });
    expect(viewName).toBe('Work');
    execute.mockResolvedValueOnce({ results: [], groups: [], truncated: false });
    await expect(
      runWorkspaceTool(ports, workspaceId, JSON.stringify(args), signal, { fence: fingerprint }),
    ).rejects.toThrow('verify this row');
    await expect(
      runWorkspaceTool(ports, workspaceId, JSON.stringify(args), signal, { fence: 'stale' }),
    ).rejects.toThrow('changed');
    expect(
      execute.mock.calls.every(
        ([endpoint]) => (endpoint as { operation: string }).operation === 'workspaceQuery.run',
      ),
    ).toBe(true);
  });
  it('binds an ordinary property edit to the same previewed item and sends the exact source time', async () => {
    const { ports, signal, execute } = setup();
    const args = workspaceToolSchema.parse({
      ...(JSON.parse(voiceRequest) as Record<string, unknown>),
      operation: 'set_properties',
      itemId: rowId,
      query: '',
      propertiesJson: '{"status":"Done"}',
    });
    const preview = await loadPreviewContext(ports, workspaceId, args, signal);
    await expect(
      runWorkspaceTool(ports, workspaceId, JSON.stringify(args), signal, { fence: 'stale' }),
    ).rejects.toThrow('changed');
    expect(execute).not.toHaveBeenCalled();
    execute.mockResolvedValueOnce({ id: rowId, properties: { status: 'Done' } });
    const change = await runWorkspaceTool(ports, workspaceId, JSON.stringify(args), signal, {
      fence: preview.fingerprint,
    });
    expect(change.touchedParents).toEqual([itemId]);
    expect(execute.mock.calls[0]?.[0]).toMatchObject({
      operation: 'properties.set',
      body: {
        properties: { status: 'Done' },
        companionReview: { workspaceId, parentId: itemId, updatedAt: '2026-10-01T10:20:00Z' },
      },
    });
  });
  it('checks a row beyond the first sample without returning any unrelated data', async () => {
    const { ports, signal, execute } = setup();
    const privateRow = {
      ...row,
      id: '44444444-4444-4444-8444-444444444444',
      title: 'Unrelated text',
    };
    execute.mockResolvedValueOnce({
      results: [
        ...Array.from({ length: 31 }, () => privateRow),
        { ...row, group: 'unrelated totals' },
      ],
      truncated: true,
      groups: [{ count: 90 }],
    });
    const result = await readView(
      ports,
      workspaceId,
      itemId,
      JSON.stringify({ viewId: 'work', rowId }),
      signal,
    );
    expect(result).toMatchObject({
      appliedViewRules: true,
      returned: 1,
      totalCount: null,
      truncated: true,
      results: [{ id: rowId, group: null }],
    });
    expect(JSON.stringify(result)).not.toContain('Unrelated text');
    expect(result.groups).toBeUndefined();
    expect(result.aggregates).toBeUndefined();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]?.[0]).toMatchObject({
      body: {
        filters: view.filters,
        scope: { parentId: itemId, descendants: false, rowId },
        limit: 1,
      },
    });
  });
  it('selects a unique exact title within the saved filter and withholds incomplete or ambiguous matches', async () => {
    const { ports, signal, execute } = setup();
    const read = () =>
      readView(
        ports,
        workspaceId,
        itemId,
        JSON.stringify({ viewId: 'work', rowTitle: '  PREPARE  ' }),
        signal,
      );
    const other = { ...row, id: '44444444-4444-4444-8444-444444444444' };
    execute.mockResolvedValueOnce({
      results: [row, { ...other, title: 'Prepare later' }],
      truncated: false,
    });
    expect((await read()).results).toMatchObject([{ id: rowId }]);
    expect(execute.mock.calls[0]?.[0]).toMatchObject({
      body: {
        filters: view.filters,
        scope: { parentId: itemId, descendants: false, rowTitle: 'PREPARE' },
        limit: 2,
      },
    });
    for (const response of [
      { results: [row, other], truncated: false },
      { results: [row], truncated: true },
      { results: [{ ...row, containerId: workspaceId }], truncated: false },
      { results: [{ ...row, workspaceId: itemId }], truncated: false },
    ]) {
      execute.mockResolvedValueOnce(response);
      expect(await read()).toMatchObject({ results: [], totalCount: null });
    }
    await expect(
      readView(
        ports,
        workspaceId,
        itemId,
        JSON.stringify({ viewId: 'work', rowId, rowTitle: row.title }),
        signal,
      ),
    ).rejects.toThrow('either rowId or rowTitle');
  });

  it('disambiguates a calendar entry by exact stored value inside all saved filters', async () => {
    const { ports, signal, execute } = setup({ kind: 'calendar', dateProperty: 'due' });
    const rowMatch = { key: 'due', value: '2026-09-25' };
    const query = JSON.stringify({ viewId: 'work', rowTitle: 'Prepare', rowMatch });
    const read = () => readView(ports, workspaceId, itemId, query, signal, true);
    execute.mockResolvedValueOnce({ results: [row], truncated: false });
    const result = await read();
    expect(result.results).toMatchObject([
      { id: rowId, eventHref: expect.stringContaining('&event=' + rowId) as unknown },
    ]);
    expect(result.totalCount).toBeNull();
    expect(execute.mock.calls[0]?.[0]).toMatchObject({
      body: {
        scope: { parentId: itemId, descendants: false, rowTitle: 'Prepare' },
        filters: [...view.filters, { property: 'due', operator: 'equals', value: '2026-09-25' }],
        limit: 2,
      },
    });
    for (const response of [
      { results: [row, { ...row, id: '88888888-8888-4888-8888-888888888888' }], truncated: false },
      { results: [row], truncated: true },
      { results: [{ ...row, properties: { due: '2026-09-24' } }], truncated: false },
      { results: [{ ...row, properties: { due: ['2026-09-25'] } }], truncated: false },
      { results: [{ ...row, properties: {} }], truncated: false },
    ]) {
      execute.mockResolvedValueOnce(response);
      expect(await read()).toMatchObject({ results: [], returned: 0, totalCount: null });
    }
  });
  it('refuses an extra rule, a row ID plus a field, or an unknown field before reading any rows', async () => {
    const { ports, signal, execute } = setup();
    const rowMatch = { key: 'status', value: 'Ready' };
    for (const extra of [
      { rowMatch },
      { rowId, rowMatch },
      { rowTitle: 'Prepare', rowMatch: { ...rowMatch, operator: 'not-equals' } },
      { rowTitle: 'Prepare', rowMatch: { ...rowMatch, value: '   ' } },
      { rowTitle: 'Prepare', rowMatch: { ...rowMatch, key: 'private' } },
      { rowTitle: 'Prepare', rowMatch: { ...rowMatch, key: 'estimate' } },
      { rowTitle: 'Prepare', rowMatch: { ...rowMatch, key: '$type' } },
      { rowTitle: 'Prepare', rowMatch: { ...rowMatch, key: 'constructor' } },
      { rowTitle: 'Prepare', filters: [] },
    ]) {
      await expect(
        readView(ports, workspaceId, itemId, JSON.stringify({ viewId: 'work', ...extra }), signal),
      ).rejects.toThrow();
    }
    expect(execute).not.toHaveBeenCalled();
  });

  it('never builds navigation links from untrusted view ids', async () => {
    const { ports, signal } = setup({ id: 'work&other=unsafe' });
    const result = await readView(
      ports,
      workspaceId,
      itemId,
      JSON.stringify({ viewId: 'work&other=unsafe' }),
      signal,
    );
    expect(result.href).toBeUndefined();
  });
  it.each([false, true])(
    'shares only verified rows in a call sample, keeping lock checks (locked=%s)',
    async (locked) => {
      const fake = setup({}, false, locked ? rowId : undefined);
      const outcome = await runWorkspaceTool(fake.ports, workspaceId, voiceRequest, fake.signal, {
        boundedVoiceRead: true,
      });
      expect(fake.execute).toHaveBeenCalledOnce();
      expect(outcome.sourceItemIds).toEqual([itemId, rowId]);
      expect(outcome.lockedContent).toBe(locked);
      expect(outcome.unboundedSourceProvenance).toBe(false);
      const result: unknown = JSON.parse(outcome.text);
      expect(result).toMatchObject({
        results: [{ id: rowId, group: null }],
        totalCount: null,
        truncated: true,
      });
      expect(result).not.toHaveProperty('groups');
      expect(result).not.toHaveProperty('aggregates');
    },
  );

  it('fits the view owner and its rows in the call lock budget and reports a partial result', async () => {
    const fake = setup({ aggregates: [] });
    const results = Array.from({ length: 25 }, () => ({ ...row, id: fake.ports.ids.uuid() }));
    fake.execute.mockResolvedValueOnce({ results, groups: [], truncated: false });
    const outcome = await runWorkspaceTool(fake.ports, workspaceId, voiceRequest, fake.signal, {
      boundedVoiceRead: true,
    });
    expect(outcome.lockedContent).toBe(false);
    expect(outcome.unboundedSourceProvenance).toBe(false);
    expect(outcome.sourceItemIds).toEqual([itemId, ...results.slice(0, 24).map((r) => r.id)]);
    expect(JSON.parse(outcome.text)).toMatchObject({
      returned: 24,
      totalCount: null,
      truncated: true,
    });
  });

  it('keeps a call on hold if even one of the returned sources fails verification', async () => {
    const fake = setup();
    fake.execute.mockResolvedValueOnce({
      results: [row, { ...row, id: 'foreign', title: 'Private elsewhere' }],
      groups: [],
      truncated: false,
    });
    const outcome = await runWorkspaceTool(fake.ports, workspaceId, voiceRequest, fake.signal, {
      boundedVoiceRead: true,
    });
    expect(outcome.text).not.toContain('Private elsewhere');
    expect(outcome.unboundedSourceProvenance).toBe(true);
    expect(outcome.lockedContent).toBe(true);
  });

  it('returns verified rows and withholds unverified group labels and aggregate counts', async () => {
    const fake = setup({}, true);
    const result = await readView(
      fake.ports,
      workspaceId,
      itemId,
      '{"viewId":"work"}',
      fake.signal,
    );
    expect(result.results).toEqual([{ ...row, group: null }]);
    expect(result.totalCount).toBeNull();
    expect(result.groups).toBeUndefined();
    expect(result.aggregates).toBeUndefined();
    expect(fake.execute).toHaveBeenCalledOnce();
  });

  it('asks Core to filter direct children before spending the sample limit and preserves exact count/skipped values', async () => {
    const fake = setup();
    const result = await readView(
      fake.ports,
      workspaceId,
      itemId,
      '{"viewId":"work","pageSize":5}',
      fake.signal,
    );
    expect(fake.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'workspaceQuery.run',
        method: 'POST',
        invalidates: [],
        body: expect.objectContaining({
          scope: { parentId: itemId, descendants: false },
          filters: view.filters.map((filter) => ({ ...filter, any: null })),
          groupBy: { property: 'status', order: ['Ready', 'Done'] },
          sort: { property: 'due', descending: false },
          limit: 5,
          today: '2026-09-25',
        }) as unknown,
      }),
      { signal: fake.signal },
    );
    expect(result).toMatchObject({
      source: 'workspace_query',
      appliedViewRules: true,
      totalCount: 42,
      returned: 1,
      truncated: true,
      nextCursor: null,
      hasUnboundedProvenance: true,
    });
    expect(result.results[0]).toMatchObject({ id: rowId, properties: row.properties });
    expect(result.aggregates?.[0]).toMatchObject({ function: 'sum', skipped: 3, count: 42 });
    expect(fake.paginate).not.toHaveBeenCalled();
  });

  it('applies the spreadsheet saved filter to the Core child read', async () => {
    const fake = setup({ kind: 'sheet', groupBy: null, groupOrder: [], aggregates: [] });
    const result = await readView(
      fake.ports,
      workspaceId,
      itemId,
      '{"viewId":"work"}',
      fake.signal,
    );
    expect(fake.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'workspaceQuery.run',
        body: expect.objectContaining({
          filters: [{ property: 'status', operator: 'equals', value: 'Ready', any: null }],
        }) as unknown,
      }),
      { signal: fake.signal },
    );
    expect(result).toMatchObject({ source: 'workspace_query', appliedViewRules: true });
  });

  it('omits rows from another workspace even if a child query returns them', async () => {
    const fake = setup({}, true);
    fake.execute.mockResolvedValueOnce({
      workspaceId,
      today: '2026-09-25',
      results: [
        { ...row, group: 'Ready' },
        {
          ...row,
          id: 'foreign',
          workspaceId: 'outside',
          title: 'Private elsewhere',
          group: 'Private',
        },
      ],
      limit: 25,
      groupBy: 'status',
      groups: [],
      truncated: false,
    });
    const result = await readView(
      fake.ports,
      workspaceId,
      itemId,
      '{"viewId":"work"}',
      fake.signal,
    );
    expect(result).toMatchObject({ source: 'workspace_query', totalCount: null, returned: 1 });
    expect(result.results).toEqual([{ ...row, group: null }]);
    expect(JSON.stringify(result)).not.toContain('Private elsewhere');
    expect(result.groups).toBeUndefined();
  });

  it('bounds chart buckets while preserving Core source totals and unplaced counts', async () => {
    const fake = setup({ kind: 'chart' });
    const result = await readView(
      fake.ports,
      workspaceId,
      itemId,
      '{"viewId":"work","pageSize":10}',
      fake.signal,
    );
    expect(result).toMatchObject({
      source: 'chart',
      returned: 10,
      totalCount: 80,
      truncated: true,
      chartSampleTruncated: true,
      appliedViewRules: false,
      hasUnboundedProvenance: true,
    });
    expect(result.chart?.buckets).toHaveLength(10);
    expect(result.chart).toMatchObject({ truncated: false, unplaced: 3, children: 80 });
    expect(result.limits.join(' ')).toContain('does not apply');
    expect(fake.execute).not.toHaveBeenCalled();
  });

  it.each([1, 2])(
    'withholds opaque chart evidence if protection check %s finds a withheld item',
    async (blockedCheck) => {
      const fake = setup({ kind: 'chart' });
      let checks = 0;
      let chartReads = 0;
      const query: ((endpoint: { operation: string }) => unknown) | undefined =
        fake.query.getMockImplementation();
      fake.query.mockImplementation((endpoint: { operation: string }) => {
        if (endpoint.operation === 'items.getWorkspacePetProtection')
          return Promise.resolve({ hasProtectedItems: ++checks === blockedCheck });
        if (endpoint.operation === 'chart.run') chartReads++;
        return query?.(endpoint);
      });
      await expect(
        readView(fake.ports, workspaceId, itemId, '{"viewId":"work"}', fake.signal),
      ).rejects.toThrow('could not verify that this chart excludes withheld items');
      expect(chartReads).toBe(blockedCheck - 1);
    },
  );

  it('caps split series and aligned cells even if a future Core sends a larger chart', async () => {
    const fake = setup({ kind: 'chart', filters: [] });
    const original = fake.query.getMockImplementation() as
      ((endpoint: { operation: string }) => Promise<unknown>) | undefined;
    fake.query.mockImplementation(async (endpoint: { operation: string }) => {
      const value = (await original?.(endpoint)) as Record<string, unknown>;
      if (endpoint.operation !== 'chart.run') return value;
      return {
        ...value,
        series: Array.from({ length: 30 }, (_, i) => ({
          value: String(i),
          other: false,
          children: 1,
          total: null,
        })),
        buckets: [
          {
            value: 'Ready',
            children: 30,
            total: null,
            cells: Array.from({ length: 30 }, () => ({ children: 1, total: null })),
          },
        ],
      };
    });
    const result = await readView(
      fake.ports,
      workspaceId,
      itemId,
      '{"viewId":"work"}',
      fake.signal,
    );
    expect(result.chart?.series).toHaveLength(7);
    expect(result.chart?.buckets[0]?.cells).toHaveLength(7);
    expect(result).toMatchObject({
      appliedViewRules: true,
      chartSampleTruncated: true,
      truncated: true,
    });
  });

  it.each([
    'not json',
    '{"viewId":"work","pageSize":26}',
    '{"viewId":"work","pageSize":0}',
    '{"viewId":"work","filters":[]}',
    '{"viewId":"work","cursor":"next"}',
    '{}',
  ])('refuses invalid or unsupported sample arguments before I/O: %s', async (args) => {
    const fake = setup();
    await expect(readView(fake.ports, workspaceId, itemId, args, fake.signal)).rejects.toThrow();
    expect(fake.query).not.toHaveBeenCalled();
    expect(fake.execute).not.toHaveBeenCalled();
  });

  it('does not turn a Core refusal into an empty result', async () => {
    const fake = setup();
    fake.execute.mockRejectedValue(new Error('items.locked'));
    await expect(
      readView(fake.ports, workspaceId, itemId, '{"viewId":"work"}', fake.signal),
    ).rejects.toThrow('items.locked');
  });

  it('refuses an unrenderable view before reading data', async () => {
    const fake = setup();
    const original = fake.query.getMockImplementation() as
      ((endpoint: { operation: string }) => Promise<unknown>) | undefined;
    fake.query.mockImplementation((endpoint: { operation: string }) =>
      endpoint.operation === 'views.getConfigurations'
        ? Promise.resolve({ views: [view], unrenderable: ['work'], default: 'work' })
        : original?.(endpoint),
    );
    await expect(
      readView(fake.ports, workspaceId, itemId, '{"viewId":"work"}', fake.signal),
    ).rejects.toThrow('unrenderable');
    expect(fake.execute).not.toHaveBeenCalled();
  });

  it('reports computed filter evidence as unavailable instead of asserting no matches', async () => {
    const fake = setup({
      filters: [{ property: 'effort', operator: 'greater-than', value: '10' }],
    });
    const original = fake.query.getMockImplementation() as
      ((endpoint: { operation: string }) => Promise<unknown>) | undefined;
    fake.query.mockImplementation((endpoint: { operation: string }) =>
      endpoint.operation === 'schema.get'
        ? Promise.resolve({ properties: [{ key: 'effort', type: 'formula', label: 'Effort' }] })
        : original?.(endpoint),
    );
    const result = await readView(
      fake.ports,
      workspaceId,
      itemId,
      '{"viewId":"work"}',
      fake.signal,
    );
    expect(result).toMatchObject({
      source: 'configuration_only',
      totalCount: null,
      appliedViewRules: false,
    });
    expect(result.limits.join(' ')).toContain('not an empty view');
    expect(fake.execute).not.toHaveBeenCalled();
  });

  it('bounds aggregate work and states ordering limits', async () => {
    const fake = setup({
      sorts: [
        { property: 'due', descending: false },
        { property: 'hours', descending: true },
      ],
      aggregates: Array.from({ length: 10 }, (_, i) => ({
        property: `value${String(i)}`,
        function: 'sum',
      })),
    });
    const result = await readView(
      fake.ports,
      workspaceId,
      itemId,
      '{"viewId":"work"}',
      fake.signal,
    );
    expect(result.aggregates).toHaveLength(4);
    expect(fake.execute).toHaveBeenCalledTimes(6);
    expect(result.limits.join(' ')).toContain('only the first saved sort key');
    expect(result.limits.join(' ')).toContain('At most 4 configured summaries');
  });

  it.each(['outline', 'form', 'interactive_form', 'habit_tracker', 'drive'])(
    'does not present unused saved rules as the renderer output for %s',
    async (kind) => {
      const fake = setup({ kind });
      const result = await readView(
        fake.ports,
        workspaceId,
        itemId,
        '{"viewId":"work"}',
        fake.signal,
      );
      const command = fake.execute.mock.calls[0]?.[0] as {
        body: { filters: unknown[]; sort: unknown };
      };
      expect(command.body).toMatchObject({ filters: [], sort: null });
      expect(result.appliedViewRules).toBe(false);
      expect(result.limits.join(' ')).toContain('does not apply saved filters or sorting');
      expect(result.aggregates).toEqual([]);
      expect(fake.execute).toHaveBeenCalledTimes(2);
    },
  );
});
