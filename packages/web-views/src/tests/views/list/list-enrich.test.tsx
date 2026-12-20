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
  it('sets priority, due date and done on the selection, each one undo entry', async () => {
    stubViewport(true);
    const user = userEvent.setup();
    const many = vi.fn(() => Promise.resolve({ saved: 2, refused: [] }));

    function Tray(): ReactNode {
      const [node, setNode] = useState<ReactNode>(null);
      return (
        <ItemSelectionContext.Provider
          value={{
            selected: new Set(['a', 'b']),
            toggle: vi.fn(),
            capabilities: { select: true, move: true, rename: true, delete: true, drag: 'parent' },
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
    expect(many).toHaveBeenLastCalledWith([
      expect.objectContaining({ itemId: 'a', properties: { status: 'open' } }),
      expect.objectContaining({ itemId: 'b', properties: { status: 'open' } }),
    ]);
  });
});
