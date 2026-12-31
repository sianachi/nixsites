import { createNixClient } from '@nix/api-client';
import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { StatusLine, UndoProvider } from '@nix/ui';
import { renderAt } from '@nix/web-editor/testing/render-with-router';
import { stubViewport } from '@nix/web-foundation/testing/stub-viewport';
import { addDays, dayFromText, dayText } from '@nix/web-collections/core/calendar-dates';
import { readerToday } from '@nix/web-collections/core/timestamps';
import { item, property, schemaOf } from '@nix/web-collections/testing/view-fixture';
import { aContainer } from '@nix/web-collections/testing/container-fixture';
import { ItemSelectionContext } from '@nix/web-collections/core/item-selection-context';
import { ListView } from '../../../list/list-view';
import { listFields, parseQuickAdd } from '../../../list/list-fields';

vi.mock('@nix/web-workspaces/workspaces/workspace-context', () => ({
  useWorkspace: () => ({ workspaceId: 'test-team' }),
  useOptionalWorkspace: () => ({ workspaceId: 'test-team' }),
}));

const SECOND_ADA = '02222222-2222-4222-8222-222222222222';

function memberClient() {
  const grant = {
    role: 'editor',
    grantedAt: '2026-01-10T12:00:00Z',
    canChangeRole: false,
    canRemove: false,
    assignableRoles: [],
  };
  const items = [
    {
      ...grant,
      subjectType: 'principal',
      subjectId: '01111111-1111-4111-8111-111111111111',
      subjectDisplayName: 'Ada',
      email: 'ada.a@example.org',
    },
    {
      ...grant,
      subjectType: 'principal',
      subjectId: SECOND_ADA,
      subjectDisplayName: 'Ada',
      email: 'ada.b@example.org',
    },
    {
      ...grant,
      subjectType: 'group',
      subjectId: '03333333-3333-4333-8333-333333333333',
      subjectDisplayName: 'Ada team',
      email: null,
    },
  ];
  return createNixClient({
    baseUrl: 'http://localhost',
    tokens: {
      getAccessToken: () => Promise.resolve('member'),
      refreshAccessToken: () => Promise.resolve(null),
    },
    fetch: () => Promise.resolve(Response.json({ items, nextCursor: null })),
  });
}

const TODAY = readerToday();
const day = (delta: number): string =>
  dayText(addDays(dayFromText(TODAY) ?? { year: 1970, month: 0, day: 1 }, delta));

const STATUS = { ...property('status', 'Status', 'select'), options: ['open', 'done'] };
const TAGS = { ...property('tags', 'Tags', 'multi_select'), options: ['work', 'home'] };
const schema = schemaOf(
  STATUS,
  property('due', 'Due', 'due_date'),
  property('estimate', 'Estimate', 'estimate'),
  property('priority', 'Priority', 'priority'),
  property('owner', 'Owner', 'text'),
  TAGS,
);
const A = item('a', 'Alpha', 1, { status: 'open', due: day(-3), estimate: 2 });
const B = item('b', 'Beta', 2, { status: 'open', due: day(10), estimate: 3 });
const C = item('c', 'Gamma', 3, { status: 'done', due: day(-5), estimate: 2 });

function rows(): (string | null)[] {
  return screen.getAllByRole('rowheader').map((cell) => cell.textContent);
}

function list(extra: Record<string, unknown> = {}): ReactElement {
  return (
    <ListView
      container={aContainer({ schema, children: [A, B, C], ...extra })}
      view={null}
      onOpen={vi.fn()}
    />
  );
}

describe('list quick filters, totals and due signals', () => {
  it('filters by a status chip and counts every status', async () => {
    stubViewport(true);
    const user = userEvent.setup();
    renderAt(<UndoProvider>{list()}</UndoProvider>);
    expect(screen.getByRole('button', { name: 'Status open, 2' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Status done, 1' }));
    expect(rows()).toEqual(['Gamma']);
    expect(screen.getByRole('button', { name: 'Status done, 1' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('narrows to overdue items, never counting a finished one', async () => {
    stubViewport(true);
    const user = userEvent.setup();
    renderAt(<UndoProvider>{list()}</UndoProvider>);
    await user.click(screen.getByRole('button', { name: 'Overdue, 1' }));
    expect(rows()).toEqual(['Alpha']);
  });

  it('totals the rows shown', async () => {
    stubViewport(true);
    const user = userEvent.setup();
    renderAt(<UndoProvider>{list()}</UndoProvider>);
    expect(screen.getByText('3 items · 1 done · Estimate 7 · 1 overdue')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Status open, 2' }));
    expect(screen.getByText('2 items · 0 done · Estimate 5 · 1 overdue')).toBeInTheDocument();
  });

  it('says how late a due date is beside the control', () => {
    stubViewport(true);
    renderAt(<UndoProvider>{list()}</UndoProvider>);
    expect(screen.getByText('Overdue 3d')).toBeInTheDocument();
    expect(screen.queryByText('Overdue 5d')).not.toBeInTheDocument();
  });

  it('counts done from the completion property when the list has no "done" status', () => {
    stubViewport(true);
    renderAt(
      <ListView
        container={aContainer({
          schema: schemaOf(property('finished', 'Finished', 'completion')),
          children: [item('a', 'Alpha', 1, { finished: true }), item('b', 'Beta', 2, {})],
        })}
        view={null}
        onOpen={vi.fn()}
      />,
    );
    expect(screen.getByText('1 of 2 done')).toBeInTheDocument();
  });
});

describe('list quick add', () => {
  it('previews and sends typed fields, leaving unknown words in the title', async () => {
    stubViewport(true);
    const user = userEvent.setup();
    const create = vi.fn(() => Promise.resolve(null));
    renderAt(<UndoProvider>{list({ create })}</UndoProvider>);
    await user.click(screen.getByRole('button', { name: 'Add an item' }));
    await user.type(
      screen.getByRole('textbox', { name: 'Add an item' }),
      'Call dentist !high @Ada #work #nope due:tomorrow',
    );
    const preview = screen.getByText('Will set:').closest('p');
    if (preview === null) throw new Error('no preview');
    expect(within(preview).getByText('Owner: Ada (text only, no assignment)')).toBeVisible();
    expect(within(preview).getByText('Priority: P2 High')).toBeInTheDocument();
    expect(within(preview).getByText(`Due: ${day(1)}`)).toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(create).toHaveBeenCalledWith('Call dentist #nope', {
      priority: 2,
      owner: 'Ada',
      tags: ['work'],
      due: day(1),
    });
  });

  it.each([0, 1])('requires a specific workspace member with %i existing rows', async (count) => {
    stubViewport(true);
    const user = userEvent.setup();
    const create = vi
      .fn<() => Promise<null | string>>()
      .mockResolvedValueOnce('Try again')
      .mockResolvedValue(null);
    const members = schemaOf(property('owner', 'Owner', 'assignee'));
    renderAt(
      <ApiClientOverrideProvider client={memberClient()}>
        <UndoProvider>
          {list({ create, schema: members, children: [A].slice(0, count) })}
        </UndoProvider>
      </ApiClientOverrideProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Add an item' }));
    const field = screen.getByRole('textbox', { name: 'Add an item' });
    await user.type(field, 'Plan @Ada{Enter}');
    expect(create).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Choose who to assign');
    const picker = screen.getByRole('combobox', { name: 'Owner for @Ada' });
    expect(
      await within(picker).findByRole('option', { name: 'Ada (ada.a@example.org)' }),
    ).toBeInTheDocument();
    expect(within(picker).queryByText('Ada team')).toBeNull();
    await user.selectOptions(picker, 'Ada (ada.b@example.org)');
    await user.click(screen.getByRole('button', { name: 'Add item' }));
    expect(create).toHaveBeenCalledExactlyOnceWith('Plan', { owner: SECOND_ADA });
    expect(await screen.findByRole('alert')).toHaveTextContent('Try again');
    expect(picker).toHaveValue(SECOND_ADA);
    expect(field).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(create).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenLastCalledWith('Plan', { owner: SECOND_ADA });
    expect(field).toHaveValue('');
    expect(field).toHaveFocus();
    await user.type(field, 'Keep @Ada here');
    const second = screen.getByRole('combobox', { name: 'Owner for @Ada' });
    expect(second).toHaveValue('');
    await user.selectOptions(second, 'Keep @Ada in the title');
    await user.click(screen.getByRole('button', { name: 'Add item' }));
    expect(create).toHaveBeenLastCalledWith('Keep @Ada here', {});
  });

  it('can keep a typed name when the directory is unavailable', async () => {
    stubViewport(true);
    const user = userEvent.setup();
    const create = vi.fn(() => Promise.resolve(null));
    const schema = schemaOf(property('owner', 'Owner', 'assignee'));
    renderAt(<UndoProvider>{list({ create, schema, children: [] })}</UndoProvider>);
    await user.click(screen.getByRole('button', { name: 'Add an item' }));
    await user.type(screen.getByRole('textbox', { name: 'Add an item' }), 'Invite @Ada');
    const picker = screen.getByRole('combobox', { name: 'Owner for @Ada' });
    expect(within(picker).getByText('Members unavailable')).toBeDisabled();
    await user.selectOptions(picker, 'Keep @Ada in the title');
    await user.click(screen.getByRole('button', { name: 'Add item' }));
    expect(create).toHaveBeenCalledExactlyOnceWith('Invite @Ada', {});
  });

  it('marks Owner text as unassigned on an empty list too', async () => {
    const user = userEvent.setup();
    const create = vi.fn(() => Promise.resolve(null));
    renderAt(<UndoProvider>{list({ create, children: [] })}</UndoProvider>);
    await user.click(screen.getByRole('button', { name: 'Add an item' }));
    await user.type(screen.getByRole('textbox', { name: 'Add an item' }), 'Check @Ada');
    expect(screen.getByText('Owner: Ada (text only, no assignment)')).toBeVisible();
    await user.keyboard('{Enter}');
    expect(create).toHaveBeenCalledExactlyOnceWith('Check', { owner: 'Ada' });
  });

  it('parses whole words only and never alters a plain title', () => {
    const fields = listFields(schema.properties);
    expect(parseQuickAdd('Buy milk', fields, [], TODAY)).toBeNull();
    expect(parseQuickAdd('Fix a!high bug', fields, [], TODAY)).toBeNull();
    expect(parseQuickAdd('!high', fields, [], TODAY)).toBeNull();
    expect(parseQuickAdd('Ship due:nonsense', fields, [], TODAY)).toBeNull();
    expect(parseQuickAdd('Ship due:2026-02-31', fields, [], TODAY)).toBeNull();
    expect(parseQuickAdd('Ship due:3d', fields, [], TODAY)?.properties).toEqual({ due: day(3) });
    expect(parseQuickAdd('Ship !high', listFields([]), [], TODAY)).toBeNull();
  });
});

describe('list bulk tray', () => {
  it.each([true, false])(
    'undoes only saved priority, due date and done changes (partial %s)',
    async (partial) => {
      stubViewport(true);
      const user = userEvent.setup();
      const many = vi.fn((writes: { itemId: string }[]) => {
        const refused =
          partial && writes.some((write) => write.itemId === 'b')
            ? [{ itemId: 'b', label: 'Beta', reason: 'Locked' }]
            : [];
        return Promise.resolve({ saved: writes.length - refused.length, refused });
      });

      function Tray(): ReactNode {
        const [node, setNode] = useState<ReactNode>(null);
        return (
          <ItemSelectionContext.Provider
            value={{
              selected: new Set(['a', 'b']),
              toggle: vi.fn(),
              capabilities: {
                select: true,
                move: true,
                rename: true,
                delete: true,
                drag: 'parent',
              },
              shown: ['a', 'b', 'c'],
              show: vi.fn(),
              setTrayActions: setNode,
            }}
          >
            {list({ setPropertiesMany: many })}
            {node}
          </ItemSelectionContext.Provider>
        );
      }
      renderAt(
        <UndoProvider>
          <Tray />
          <StatusLine />
        </UndoProvider>,
      );

      await user.selectOptions(
        await screen.findByRole('combobox', { name: 'Set priority of the selected items' }),
        'P1 Urgent',
      );
      expect(many).toHaveBeenLastCalledWith([
        expect.objectContaining({ itemId: 'a', properties: { priority: 1 } }),
        expect.objectContaining({ itemId: 'b', properties: { priority: 1 } }),
      ]);

      await user.click(screen.getByRole('button', { name: 'Set due date' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Tomorrow' }));
      expect(many).toHaveBeenLastCalledWith([
        expect.objectContaining({ itemId: 'a', properties: { due: day(1) } }),
        expect.objectContaining({ itemId: 'b', properties: { due: day(1) } }),
      ]);

      await user.click(screen.getByRole('button', { name: 'Mark done' }));
      expect(many).toHaveBeenLastCalledWith([
        expect.objectContaining({ itemId: 'a', properties: { status: 'done' } }),
        expect.objectContaining({ itemId: 'b', properties: { status: 'done' } }),
      ]);

      await user.click(await screen.findByRole('button', { name: 'Undo (3)' }));
      await waitFor(() => {
        expect(many).toHaveBeenCalledTimes(4);
      });
      const expected = partial ? ['a'] : ['a', 'b'];
      expect(many.mock.calls[3]?.[0].map((row) => row.itemId)).toEqual(expected);
      expect(many.mock.calls[3]?.[0][0]).toMatchObject({ properties: { status: 'open' } });
      await user.click(await screen.findByRole('button', { name: 'Undo (2)' }));
      expect(many.mock.calls[4]?.[0].map((row) => row.itemId)).toEqual(expected);
      expect(many.mock.calls[4]?.[0][0]).toMatchObject({ properties: { due: day(-3) } });
      await user.click(await screen.findByRole('button', { name: 'Undo' }));
      expect(many.mock.calls[5]?.[0].map((row) => row.itemId)).toEqual(expected);
      expect(many.mock.calls[5]?.[0][0]).toMatchObject({ properties: { priority: null } });
    },
  );
});
