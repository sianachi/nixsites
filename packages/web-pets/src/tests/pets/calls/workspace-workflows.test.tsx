import type { NixClient } from '@nix/api-client';
import { flattenToolCall } from '@nix/structure-spec';
import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import { render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';

import { Assist } from '../../../pets/calls/assist';
import { callTimestamp } from '../../../pets/calls/calendar';
import type { CallLaunch } from '../../../pets/calls/media-host';
import type { Outcome, Voice } from '../../../pets/calls/voice';

const workspaceId = 'aaaaaaaa-1111-4111-8111-111111111111';
const launch: CallLaunch = {
  kind: 'call',
  pet: {
    name: 'Nix',
    id: 'aaaaaabb-1111-4111-8111-111111111111',
    instructions: '',
    appearance: 'cat',
    provider: 'openai',
    model: '',
    applyWithoutAsking: false,
  },
  workspaceAccess: true,
  applyWithoutAsking: false,
  held: false,
  memoryMode: 'ask',
};

interface Row {
  id: string;
  title: string;
  parentId: string | null;
  properties: Record<string, unknown>;
  fields: unknown[];
  views: unknown[];
  updates: { seq: string; update: string }[];
}
interface Endpoint {
  operation: string;
  path: string;
  query?: { parentId?: string };
  body: Record<string, unknown>;
}

// Substitute only Core and collab I/O. Run the real previews, approval gate, Yjs edits,
// structure compiler, lock checks and receipts together, across requests in the same call.
function workspaceCall() {
  const rows: Row[] = [];
  const errors: string[] = [];
  const children = (id: string | null) => rows.filter((row) => row.parentId === id);
  const item = (row: Row) => ({
    id: row.id,
    title: row.title,
    type: 'note',
    workspaceId,
    parentId: row.parentId,
    properties: row.properties,
    hasChildren: children(row.id).length > 0,
    settings: { withholdFromPets: false },
  });
  const io = vi.fn(({ operation, path, body }: Endpoint) => {
    const row = rows.find((r) => path.includes(r.id));
    switch (operation) {
      case 'items.create':
      case 'items.createStructured': {
        const record: Row = {
          id: crypto.randomUUID(),
          title: String(body.title),
          parentId: body.parentId as string | null,
          properties: (body.properties ?? {}) as Row['properties'],
          fields: (body.schema as { properties: unknown[] } | undefined)?.properties ?? [],
          views: (body.views as { views: unknown[] } | undefined)?.views ?? [],
          updates: [],
        };
        rows.push(record);
        return operation === 'items.create' ? item(record) : { item: item(record) };
      }
      case 'workspaceCalendar.get':
        return {
          from: '2026-12-28',
          to: '2027-01-03',
          entries: rows
            .filter((r) => r.properties.date)
            .map((r) => ({
              itemId: r.id,
              title: r.title,
              containerId: r.parentId,
              containerTitle: 'Schedule',
              value: r.properties.date,
              endValue: r.properties.end ?? null,
              completed: null,
            })),
          unplaceable: [],
          entriesTruncated: false,
          seriesTruncated: false,
        };
      case 'search.run':
        return { results: rows.map(item), truncated: false };
      case 'search.workspacePassages':
        return { passages: [] };
    }
    if (!row) throw new Error('Unknown target for ' + operation);
    switch (operation) {
      case 'items.get':
        return item(row);
      case 'locks.get':
        return { locked: false };
      case 'items.rename':
        row.title = String(body.title);
        return item(row);
      case 'schema.get': {
        const inherited = rows.find((candidate) => candidate.id === row.parentId)?.fields ?? [];
        return { properties: [...inherited, ...row.fields], declared: row.fields, inherit: true };
      }
      case 'views.getConfigurations':
      case 'views.get':
        return {
          views: row.views,
          default: '',
          hideDocument: false,
          unrenderable: [],
          version: null,
        };
      case 'views.appendSetup':
        row.views.push(...(body.views as unknown[]));
        row.fields.push(...(body.properties as unknown[]));
        return { item: item(row) };
      case 'properties.set':
        Object.assign(row.properties, body.properties);
        return item(row);
      case 'companion.body.read':
        return { updates: row.updates, hasMore: false };
      case 'companion.body.append': {
        const seq = String(row.updates.length + 1);
        row.updates.push({ seq, update: String(body.update) });
        return { seq };
      }
      default:
        throw new Error('Unexpected operation ' + operation);
    }
  });
  const request = (endpoint: Endpoint) => {
    try {
      return Promise.resolve(io(endpoint));
    } catch (error) {
      errors.push(String(error));
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  };
  const invalidate = vi.fn();
  const client = {
    query: request,
    execute: request,
    invalidate,
    paginate: (endpoint: Endpoint) => children(endpoint.query?.parentId ?? null).map(item),
  } as unknown as NixClient;
  const prompt = vi.fn();
  const voice: Voice = {
    signal: new AbortController().signal,
    end: vi.fn(),
    mute: vi.fn(),
    interrupt: vi.fn(),
    toggleOutput: vi.fn(),
    share: vi.fn(),
    stopVisual: vi.fn(),
    listen: vi.fn(),
    spoken: vi.fn(),
    receipt: vi.fn(),
  };
  const view = render(<div />);
  let count = 0;
  async function ask(
    operation: Parameters<typeof flattenToolCall>[0],
    args: Record<string, unknown>,
    outcome: Outcome = 'confirmed',
  ) {
    const claim = vi.fn(() => Promise.resolve(true));
    const respond = vi.fn<(status: Outcome, result?: string) => void>();
    const done = vi.fn();
    const tool = {
      id: String(++count),
      automatic: true,
      allowEverything: true,
      args: JSON.stringify(flattenToolCall(operation, args)),
      claim,
      respond,
      prompt,
    };
    view.rerender(
      <StrictMode>
        <MemoryRouter initialEntries={['/w/' + workspaceId]}>
          <ApiClientOverrideProvider client={client}>
            <Assist
              workspaceId={workspaceId}
              launch={launch}
              voice={voice}
              request={tool}
              held={false}
              automatic
              verbal
              onDone={done}
              onPoint={vi.fn()}
              onFact={vi.fn()}
            />
          </ApiClientOverrideProvider>
        </MemoryRouter>
      </StrictMode>,
    );
    await waitFor(() => {
      expect(respond, operation).toHaveBeenCalledOnce();
    });
    expect(errors).toEqual([]);
    expect(respond.mock.calls[0]?.[0], operation + ' ' + String(done.mock.calls[0]?.[0])).toBe(
      outcome,
    );
    expect(prompt).not.toHaveBeenCalled();
    expect(screen.queryByRole('button')).toBeNull();
    if (outcome === 'confirmed') expect(claim).toHaveBeenCalledOnce();
    return respond.mock.calls[0]?.[1] ?? '';
  }
  return { ask, rows, io, invalidate };
}

const status = { label: 'Status', type: 'select', options: ['Ready', 'Doing', 'Done'] };
const board = { kind: 'board', groupBy: 'status' };
const calendar = { kind: 'calendar', date: 'date' };
const date = { label: 'Date', key: 'date', type: 'date' };

it.each([
  ['Europe/London', '2026-12-28T12:00', '2026-12-28T12:00:00+00:00[Europe/London]'],
  ['Europe/London', '2026-07-07T12:30', '2026-07-07T12:30:00+01:00[Europe/London]'],
  ['America/New_York', '2026-07-07T14:03:10', '2026-07-07T14:03:10-04:00[America/New_York]'],
  ['Asia/Kathmandu', '2027-01-01T00:10', '2027-01-01T00:10:00+05:45[Asia/Kathmandu]'],
  ['UTC', '2026-12-28T00:00', '2026-12-28T00:00:00+00:00[UTC]'],
  ['Europe/London', '2026-03-29T01:30', null],
  ['Europe/London', '2026-10-25T01:30', null],
  ['America/New_York', '2026-11-01T01:15', null],
  ['UTC', '2026-02-29T12:00', null],
  ['UTC', '2026-05-15T24:00', null],
])('resolves only unambiguous local times in %s at %s', (zone, value, expected) => {
  expect(callTimestamp(value, zone)).toBe(expected);
});

it('moves the two requested sessions into timed slots, preserving duration and other days', async () => {
  const { ask, rows } = workspaceCall();
  const { id: parentId } = JSON.parse(
    await ask('create_structured', {
      title: 'Study schedule',
      spec: {
        recipe: 'calendar',
        fields: [
          { ...date, type: 'datetime' },
          { label: 'End', key: 'end', type: 'datetime' },
          { label: 'Label', key: 'label', type: 'text' },
        ],
        views: [{ ...calendar, mode: 'week', endDate: 'end' }],
      },
    }),
  ) as { id: string };
  const label = '2026-12-28T12:00';
  const entries = [
    { title: 'LeetCode', values: { date: '2026-12-28', label } },
    { title: 'Statistics', values: { date: '2026-12-29' } },
    { title: 'LeetCode', values: { date: '2027-01-01T14:00', end: '2027-01-01T14:30' } },
  ];
  await ask('create_entries', { parentId, spec: { entries } });
  expect(rows[1]?.properties.label).toBe(label);
  expect(rows[3]?.properties.date).toMatch(/^2027-01-01T14:00:00[+-]\d\d:\d\d\[.+\]$/);
  for (const [index, day] of [
    [1, '2026-12-28'],
    [3, '2027-01-01'],
  ] as const) {
    const result = await ask('set_properties', {
      itemId: rows[index]?.id,
      properties: { date: day + 'T12:00', end: day + 'T12:30', label },
    });
    expect(result).not.toContain('ownerEdited');
    expect(rows[index]?.properties.label).toBe(label);
  }
  const read = await ask('read_calendar', { from: '2026-12-28', to: '2027-01-03' });
  const saved = JSON.parse(read) as { entries: { value: string; endValue?: string }[] };
  expect(saved.entries).toHaveLength(3);
  expect(saved.entries[0]?.value).toMatch(/^2026-12-28T12:00:00[+-]/);
  expect(saved.entries[0]?.endValue).toMatch(/^2026-12-28T12:30:00[+-]/);
  expect(saved.entries[1]?.value).toBe('2026-12-29');
  expect(saved.entries[2]?.value).toMatch(/^2027-01-01T12:00:00[+-]/);
  expect(saved.entries[2]?.endValue).toMatch(/^2027-01-01T12:30:00[+-]/);
});

it('rejects a time in a date-only field before writing or inventing a separate time field', async () => {
  const { ask, rows, io } = workspaceCall();
  const { id: parentId } = JSON.parse(
    await ask('create_structured', {
      title: 'Days',
      spec: { recipe: 'calendar', fields: [date], views: [calendar] },
    }),
  ) as { id: string };
  await ask('create_entries', {
    parentId,
    spec: { entries: [{ title: 'Reading', values: { date: '2026-12-28' } }] },
  });
  const reason = await ask(
    'set_properties',
    { itemId: rows[1]?.id, properties: { date: '2026-12-28T12:00' } },
    'declined',
  );
  expect(reason).toContain('date-only');
  expect(rows[1]?.properties).toEqual({ date: '2026-12-28' });
  expect(io.mock.calls.some(([call]) => call.operation === 'properties.set')).toBe(false);
});

it('corrects an invalid chart grouping before creating the list, its live total and both charts', async () => {
  const { ask, rows, io } = workspaceCall();
  const title = 'Shopping';
  const fields = [
    { key: 'price', type: 'number', label: 'Price' },
    { key: 'quantity', type: 'number', label: 'Quantity' },
    { key: 'total', type: 'rollup', label: 'Total', rollup: { aggregate: 'sum', source: 'price' } },
  ];
  const chart = { kind: 'chart', groupBy: 'title', measure: 'sum', measureField: 'price' };
  const reason = await ask(
    'create_structured',
    { title, spec: { recipe: 'list', fields, views: [chart] } },
    'declined',
  );
  expect(reason).toContain('measureField');
  expect(rows).toHaveLength(0);
  const product = { key: 'product', type: 'select', label: 'Product', options: ['Milk', 'Peas'] };
  const views = [
    { kind: 'list', columns: ['product', 'price', 'quantity'] },
    { ...chart, name: 'Cost', groupBy: 'product' },
    { ...chart, name: 'Units', groupBy: 'product', measureField: 'quantity' },
  ];
  const { id: parentId } = JSON.parse(
    await ask('create_structured', {
      title,
      spec: { recipe: 'list', fields: [product, ...fields], views },
    }),
  ) as { id: string };
  const entries = [
    { title: 'Milk', values: { product: 'Milk', price: 2.5, quantity: 2 } },
    { title: 'Peas', values: { product: 'Peas', price: 1, quantity: 1 } },
  ];
  await ask('create_entries', { parentId, spec: { entries } });
  expect(
    io.mock.calls.filter(([call]) => call.operation === 'items.createStructured'),
  ).toHaveLength(1);
  expect(rows[0]?.views).toMatchObject([
    { kind: 'list' },
    { kind: 'chart', groupBy: 'product', measureProperty: 'price' },
    { kind: 'chart', groupBy: 'product', measureProperty: 'quantity' },
  ]);
  expect(rows[0]?.fields).toContainEqual(
    expect.objectContaining({ key: 'total', aggregate: 'sum', source: 'price' }),
  );
  expect(rows.slice(1).map((row) => row.properties)).toEqual(entries.map((entry) => entry.values));
});

it('creates, finds, edits and converts the same note to a board without losing the document', async () => {
  const { ask, rows } = workspaceCall();
  const result = await ask('create_note', {
    title: 'Launch',
    markdown: '## Tasks\n\nWrite the outline.',
  });
  const { id: itemId } = JSON.parse(result) as { id: string };
  expect(await ask('search', { query: 'Launch' })).toContain(itemId);
  expect(await ask('read_note', { itemId })).toContain('Write the outline.');
  await ask('replace_passage', { itemId, find: 'the outline', replace: 'release notes' });
  await ask('append_note', { itemId, markdown: 'Book a review.' });
  await ask('rename_item', { itemId, title: 'Release' });
  await ask('read_structure', { itemId });
  await ask('add_view', {
    itemId,
    spec: { fields: [status], views: [{ ...board, default: true }] },
  });
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ id: itemId, title: 'Release', views: [board] });
  const text = await ask('read_note', { itemId });
  expect(text).toContain('Write release notes.');
  expect(text).toContain('Book a review.');
  expect(await ask('read_structure', { itemId })).toContain('board');
});

it('creates three views on one item and moves a row across board states in both directions', async () => {
  const { ask, rows, io } = workspaceCall();
  const response = await ask('create_structured', {
    title: 'Project',
    spec: { recipe: 'list', fields: [status, date], views: [{ kind: 'list' }, board, calendar] },
  });
  const { id: parentId } = JSON.parse(response) as { id: string };
  expect(rows[0]?.views).toMatchObject([
    { kind: 'list' },
    board,
    { kind: 'calendar', dateProperty: 'date' },
  ]);
  await ask('create_entries', {
    parentId,
    spec: { entries: [{ title: 'Ship', values: { status: 'Ready' } }] },
  });
  const itemId = rows[1]?.id;
  const structure = await ask('read_structure', { itemId: parentId });
  expect(structure).toContain('Doing');
  for (const next of ['Doing', 'Done', 'Ready', 'Doing']) {
    await ask('set_properties', { itemId, properties: { status: next } });
    expect(rows[1]).toMatchObject({ parentId, properties: { status: next } });
  }
  expect(io.mock.calls.filter(([call]) => call.operation === 'properties.set')).toHaveLength(4);
});

it('allows a repeated move after an overlapping edit but blocks unrelated replays', async () => {
  const { ask, rows, io } = workspaceCall();
  const { id: parentId } = JSON.parse(
    await ask('create_structured', {
      title: 'Tracker',
      spec: { recipe: 'list', fields: [status, date], views: [board, calendar] },
    }),
  ) as { id: string };
  await ask('create_entries', { parentId, spec: { entries: [{ title: 'Ship' }] } });
  const itemId = rows[1]?.id;
  const move = { itemId, properties: { status: 'Doing' } };
  const reschedule = { itemId, properties: { date: '2026-12-31' } };
  const combined = { itemId, properties: { status: 'Done', date: '2026-12-31' } };
  await ask('set_properties', move);
  await ask('set_properties', reschedule);
  await ask('set_properties', move, 'declined');
  await ask('set_properties', combined);
  await ask('set_properties', reschedule, 'declined');
  await ask('set_properties', move);
  await ask('set_properties', combined);
  expect(rows[1]?.properties).toMatchObject(combined.properties);
  expect(io.mock.calls.filter(([call]) => call.operation === 'properties.set')).toHaveLength(5);
  for (const title of ['Nix', 'NIX', 'Nix']) {
    await ask('rename_item', { itemId, title });
    expect(rows[1]?.title).toBe(title);
  }
  await ask('rename_item', { itemId, title: 'Nix' }, 'declined');
  expect(io.mock.calls.filter(([call]) => call.operation === 'items.rename')).toHaveLength(3);
});

it('corrects the invalid board columns proposed on a live call without a second write', async () => {
  const { ask, rows, io } = workspaceCall();
  const { id: itemId } = JSON.parse(
    await ask('create_note', { title: 'Launch plan', markdown: 'Pack the blue bag.' }),
  ) as { id: string };
  const attempt = await ask(
    'add_view',
    {
      itemId,
      spec: { fields: [status], views: [{ ...board, columns: ['title', 'status'] }] },
    },
    'declined',
  );
  expect(attempt).toContain('Omit columns on boards');
  expect(rows[0]?.views).toEqual([]);
  await ask('add_view', { itemId, spec: { fields: [status], views: [board] } });
  expect(io.mock.calls.filter(([call]) => call.operation === 'views.appendSetup')).toHaveLength(1);
  expect(rows[0]?.views).toMatchObject([board]);
  expect(await ask('read_note', { itemId })).toContain('Pack the blue bag.');
});

it('corrects a task field key and adds three views to the existing note in one write', async () => {
  const { ask, rows, io } = workspaceCall();
  const { id: itemId } = JSON.parse(
    await ask('create_note', { title: 'Trip plan', markdown: 'Book the venue.' }),
  ) as { id: string };
  const setup = (key: string) => ({
    itemId,
    spec: {
      fields: [
        status,
        { type: 'completion', key: 'completion', label: 'Complete' },
        { type: 'due_date', key, label: 'Due' },
      ],
      views: [{ kind: 'list' }, board, { kind: 'calendar', date: key }],
    },
  });
  const correction = await ask('add_view', setup('due'), 'declined');
  expect(correction).toContain('due_date');
  expect(rows[0]?.views).toEqual([]);
  const receipt = await ask('add_view', setup('due_date'));
  expect(JSON.parse(receipt)).toEqual({ operation: 'add_view', id: itemId });
  expect(io.mock.calls.filter(([call]) => call.operation === 'views.appendSetup')).toHaveLength(1);
  expect(rows[0]?.views).toMatchObject([
    { kind: 'list' },
    board,
    { kind: 'calendar', dateProperty: 'due_date' },
  ]);
  expect(await ask('read_note', { itemId })).toContain('Book the venue.');
});

it('replaces a section and withholds quoted text when a later passage does not match', async () => {
  const { ask, io } = workspaceCall();
  const { id: itemId } = JSON.parse(
    await ask('create_note', {
      title: 'Minutes',
      markdown: '## Intro\n\nKeep this.\n\n## Next steps\n\nOld plan.',
    }),
  ) as { id: string };
  await ask('replace_section', { itemId, heading: 'Next steps', markdown: 'Book the venue.' });
  const note = await ask('read_note', { itemId });
  expect(note).toContain('Keep this.');
  expect(note).toContain('Book the venue.');
  expect(note).not.toContain('Old plan.');
  const decline = await ask(
    'replace_passage',
    { itemId, find: 'Private unmatched words', replace: 'New' },
    'declined',
  );
  expect(decline).toContain('unique passage');
  expect(decline).not.toContain('Private unmatched words');
  expect(io.mock.calls.filter(([call]) => call.operation === 'companion.body.append')).toHaveLength(
    2,
  );
});

it('adds fields to an existing list then stores entry values using its new field key', async () => {
  const { ask, rows } = workspaceCall();
  const { id: itemId } = JSON.parse(
    await ask('create_structured', {
      title: 'Library',
      spec: { recipe: 'list', fields: [status], views: [{ kind: 'list' }] },
    }),
  ) as { id: string };
  await ask('add_fields', { itemId, spec: { fields: [{ label: 'Rating', type: 'number' }] } });
  expect(await ask('read_structure', { itemId })).toContain('rating');
  await ask('create_entries', {
    parentId: itemId,
    spec: { entries: [{ title: 'The Odyssey', values: { rating: 4 } }] },
  });
  expect(rows[1]).toMatchObject({ parentId: itemId, properties: { rating: 4 } });
});

it('creates the grocery list with five rows and preserves numbers and false checkbox values', async () => {
  const { ask, rows } = workspaceCall();
  const response = await ask('create_structured', {
    title: 'Groceries',
    spec: {
      recipe: 'list',
      fields: [
        { label: 'Quantity', type: 'number' },
        { label: 'Frozen', type: 'checkbox' },
      ],
      views: [{ kind: 'list', columns: ['title', 'quantity', 'frozen'] }],
    },
  });
  const { id: parentId } = JSON.parse(response) as { id: string };
  const entries = ['Milk', 'Eggs', 'Peas', 'Bread', 'Ice cream'].map((title, i) => ({
    title,
    values: { quantity: i + 1, frozen: i === 2 || i === 4 },
  }));
  const result = await ask('create_entries', { parentId, spec: { entries } });
  expect(JSON.parse(result)).toMatchObject({
    created: entries.map((_, index) => ({ index, id: rows[index + 1]?.id })),
  });
  expect(rows.slice(1)).toMatchObject(
    entries.map(({ title, values }) => ({ title, parentId, properties: values })),
  );
  const listing = await ask('list_items', { parentId });
  expect(listing).toContain('Ice cream');
});

it('completes a task, reopens it and can complete it again', async () => {
  const { ask, rows, io } = workspaceCall();
  const { id: parentId } = JSON.parse(
    await ask('create_structured', {
      title: 'To do',
      spec: {
        recipe: 'list',
        fields: [{ type: 'completion', key: 'completion', label: 'Done' }],
        views: [{ kind: 'list' }],
      },
    }),
  ) as { id: string };
  await ask('create_entries', { parentId, spec: { entries: [{ title: 'Book flights' }] } });
  const itemId = rows[1]?.id;
  for (const completed of [true, false, true]) {
    const receipt = await ask('complete_task', { itemId, completed });
    expect(JSON.parse(receipt)).toMatchObject({ id: itemId, completed });
    expect(rows[1]?.properties.completion).toBe(completed);
  }
  expect(io.mock.calls.filter(([call]) => call.operation === 'properties.set')).toHaveLength(3);
});

it('writes only the requested activities to the week that crosses New Year and reads them back', async () => {
  const { ask, rows, invalidate } = workspaceCall();
  const response = await ask('create_structured', {
    title: 'Schedule',
    spec: { recipe: 'calendar', fields: [date], views: [calendar] },
  });
  const { id: parentId } = JSON.parse(response) as { id: string };
  const entries = [
    { title: 'Basketball', values: { date: '2026-12-28' } },
    { title: 'Olympic lifting', values: { date: '2026-12-29' } },
    { title: 'Data structures and algorithms', values: { date: '2026-12-30' } },
    { title: 'System design', values: { date: '2027-01-01' } },
  ];
  await ask('create_entries', { parentId, spec: { entries } });
  expect(rows).toHaveLength(5);
  expect(invalidate).toHaveBeenCalledWith(['workspaces', workspaceId, 'calendar']);
  expect(invalidate).toHaveBeenCalledWith(['me', 'calendar']);
  const read = await ask('read_calendar', { from: '2026-12-28', to: '2027-01-03' });
  expect(JSON.parse(read)).toMatchObject({
    entries: entries.map(({ title, values }) => ({ title, value: values.date })),
  });
});
