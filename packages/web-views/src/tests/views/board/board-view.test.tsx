import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { StatusLine, UndoProvider } from '@nix/ui';
import { renderAt } from '@nix/web-editor/testing/render-with-router';
import { aView, itemOf, schemaOf } from '@nix/web-collections/testing/view-fixture';
import { stubViewport } from '@nix/web-foundation/testing/stub-viewport';
import { BoardView } from '../../../board/board-view';
import { SimpleViewContext } from '../../../core/simple-view';
import type {
  EffectiveSchema,
  Item,
  PropertyDefinition,
  View,
} from '@nix/web-collections/core/container-model';
import { ItemSelectionContext } from '@nix/web-collections/core/item-selection-context';
import { aContainer, views } from '@nix/web-collections/testing/container-fixture';
import type { ContainerData } from '@nix/web-collections/core/use-container';

/**
 * The board, driven the way a person drives it.
 *
 * `ContainerData` is handed in rather than fetched, because every assertion here is about what the
 * board does with a container - which columns it draws, where a card lands, what it says when it
 * cannot draw anything. The transport is `useContainer`'s subject, and duplicating it here would
 * only mean these tests failed when the API shape moved rather than when the board broke.
 *
 * The one place the real hook's behaviour matters is the refused write, so `boardWith` reproduces
 * exactly the part of it that a board depends on: an optimistic move, then a reconcile that puts
 * the card back and reports why.
 */

const STATUS: PropertyDefinition = {
  key: 'status',
  label: 'Status',
  type: 'select',
  options: ['Backlog', 'Doing', 'Review', 'Blocked', 'Done', 'Archived'],
  required: false,
};

const OWNER: PropertyDefinition = {
  key: 'owner',
  label: 'Owner',
  type: 'text',
  options: [],
  required: false,
};

function viewOf(overrides: Partial<View> = {}): View {
  return aView({
    id: 'v1000000-0000-4000-8000-000000000001',
    name: 'Delivery',
    kind: 'board',
    groupBy: 'status',
    ...overrides,
  });
}

function containerOf(overrides: Partial<ContainerData> = {}): ContainerData {
  return aContainer({
    schema: schemaOf(STATUS, OWNER),
    views: views([]),
    ...overrides,
  });
}

/**
 * A board wired to a stand-in for `useContainer`: the write is optimistic, and a refusal puts the
 * card back and reports why - which is the behaviour the board is built to surface.
 */
function boardWith(options: {
  readonly items: readonly Item[];
  readonly view?: View;
  readonly schema?: EffectiveSchema | null;
  readonly refuse?: string;
  readonly onOpen?: (itemId: string) => void;
  readonly onWrite?: (itemId: string, properties: Record<string, unknown>) => void;
  readonly onPlace?: (itemId: string, afterId: string | null) => void;
  readonly onMany?: ContainerData['setPropertiesMany'];
}): ReactElement {
  function Harness(): ReactNode {
    const [children, setChildren] = useState<readonly Item[]>(options.items);
    const [writeError, setWriteError] = useState<string | null>(null);

    const container = containerOf({
      schema: options.schema === undefined ? schemaOf(STATUS, OWNER) : options.schema,
      children,
      writeError,
      placeAfter: (itemId, afterId) => {
        options.onPlace?.(itemId, afterId);
        return Promise.resolve(null);
      },
      setPropertiesMany: (writes) => {
        return options.onMany?.(writes) ?? Promise.resolve({ saved: writes.length, refused: [] });
      },
      setProperties: (itemId, properties) => {
        options.onWrite?.(itemId, properties);
        setWriteError(null);
        setChildren((current) =>
          current.map((item) =>
            item.id === itemId
              ? { ...item, properties: { ...item.properties, ...properties } }
              : item,
          ),
        );

        if (options.refuse !== undefined) {
          setChildren(options.items);
          setWriteError(options.refuse);
        }

        // The refusal is returned as well as put in `writeError`, matching the real hook's two
        // channels. The board reads the second and ignores this, which is what makes it the board.
        return Promise.resolve(options.refuse ?? null);
      },
    });

    return (
      <BoardView
        container={container}
        view={options.view ?? viewOf()}
        onOpen={options.onOpen ?? (() => undefined)}
      />
    );
  }

  return <Harness />;
}

const DOING = itemOf({ id: 'i1', title: 'Search ranking', properties: { status: 'Doing' } });
const DONE = itemOf({
  id: 'i2',
  title: 'Export to CSV',
  properties: { status: 'Done' },
  seq: 2000,
});

/** The card's context menu is the keyboard and touch path for a column move (drag is desktop only). */
async function moveViaMenu(
  user: ReturnType<typeof userEvent.setup>,
  title: string,
  column: string,
): Promise<void> {
  const card = screen.getByRole('button', { name: title }).closest('li');
  expect(card).not.toBeNull();
  fireEvent.contextMenu(card as HTMLElement, { clientX: 10, clientY: 10 });
  const entry = await screen.findByRole('menuitem', { name: `Move to ${column}` });
  // The menu is ready once it has taken focus; before that a click can land on a closing panel.
  await waitFor(() => {
    expect(document.activeElement).toHaveAttribute('role', 'menuitem');
  });
  await user.click(entry);
  // Let the card's own refocus frame run inside this test rather than the next one.
  await new Promise((resolve) => requestAnimationFrame(resolve));
}

describe('the board view', () => {
  it('keeps field colours when columns are reordered or omitted', () => {
    renderAt(boardWith({ items: [DOING, DONE], view: viewOf({ groupOrder: ['Done', 'Doing'] }) }));
    expect(screen.getByRole('region', { name: 'Done' })).toHaveClass('from-series-5/10');
    expect(screen.getByRole('region', { name: 'Doing' })).toHaveClass('from-series-2/10');
  });

  it('keeps a 3,200-card board DOM bounded across its columns', () => {
    const statuses = ['Backlog', 'Doing', 'Done'] as const;
    const many = Array.from({ length: 3_200 }, (_unused, index) =>
      itemOf({
        id: `item-${String(index)}`,
        title: `Item ${String(index + 1)}`,
        seq: index,
        properties: { status: statuses[index % statuses.length] },
      }),
    );

    renderAt(
      boardWith({
        items: many,
        view: viewOf({ groupOrder: [...statuses] }),
      }),
    );

    expect(screen.getAllByRole('listitem').length).toBeLessThanOrEqual(100);
  });

  it('says how many items its columns cannot hold rather than dropping them silently', () => {
    renderAt(
      boardWith({
        items: [DOING, DONE],
        view: viewOf({ groupOrder: ['Doing'] }),
      }),
    );

    expect(screen.getByRole('status')).toHaveTextContent(/1 item is not on this board/i);
    expect(screen.getByRole('status')).toHaveTextContent(/still here/i);
  });

  it('clears the property when a card is moved to the unset column', async () => {
    const user = userEvent.setup();
    const onWrite = vi.fn();

    renderAt(
      boardWith({ items: [DOING], view: viewOf({ groupOrder: ['Doing', 'Done'] }), onWrite }),
    );

    await moveViaMenu(user, 'Search ranking', 'Unset');

    // Null, not the empty string: the property is being cleared, and an empty string is a value.
    expect(onWrite).toHaveBeenCalledWith('i1', { status: null });
  });

  it('reports a refused move and leaves the card in the column it started in', async () => {
    const user = userEvent.setup();

    renderAt(
      boardWith({
        items: [DOING],
        view: viewOf({ groupOrder: ['Doing', 'Done'] }),
        refuse: 'You do not have permission to change this item.',
      }),
    );

    await moveViaMenu(user, 'Search ranking', 'Done');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/do not have permission/i);

    const doing = screen.getByRole('region', { name: 'Doing' });
    expect(within(doing).getByRole('button', { name: /^search ranking$/i })).toBeVisible();
  });

  it('moves a card when it is dragged into another column', () => {
    const onWrite = vi.fn();

    renderAt(
      boardWith({ items: [DOING], view: viewOf({ groupOrder: ['Doing', 'Done'] }), onWrite }),
    );

    // A weaker assertion than the keyboard test above, and deliberately so: jsdom implements no
    // drag-and-drop, so this fires the events the browser would fire rather than performing a
    // drag. It proves the handlers are wired to the same write; it cannot prove the gesture works.
    const card = screen
      .getByRole('button', { name: /^search ranking$/i })
      .closest('[draggable="true"]');

    if (card === null) {
      throw new Error('The card is not draggable.');
    }

    fireEvent.dragStart(card, { dataTransfer: { effectAllowed: '', setData: vi.fn() } });
    const done = screen.getByRole('region', { name: 'Done' });
    fireEvent.dragOver(done);
    fireEvent.drop(done);

    expect(onWrite).toHaveBeenCalledWith('i1', { status: 'Done' });
  });

  it('reorders a card within its column from the menu and persists the sibling order', async () => {
    const user = userEvent.setup();
    const onPlace = vi.fn();
    const a = itemOf({ id: 'a', title: 'Alpha', properties: { status: 'Doing' }, seq: 1000 });
    const b = itemOf({ id: 'b', title: 'Beta', properties: { status: 'Doing' }, seq: 2000 });
    const c = itemOf({ id: 'c', title: 'Gamma', properties: { status: 'Doing' }, seq: 3000 });

    renderAt(boardWith({ items: [a, b, c], view: viewOf({ groupOrder: ['Doing'] }), onPlace }));

    await user.click(screen.getByRole('button', { name: 'Move Gamma to column' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Move up' }));
    // Up from third: after the first card.
    expect(onPlace).toHaveBeenCalledWith('c', 'a');
  });

  it('drops a card between two others in another column', async () => {
    const onPlace = vi.fn();
    const onWrite = vi.fn();
    const a = itemOf({ id: 'a', title: 'Alpha', properties: { status: 'Done' }, seq: 1000 });
    const b = itemOf({ id: 'b', title: 'Beta', properties: { status: 'Done' }, seq: 2000 });

    renderAt(
      boardWith({
        items: [DOING, a, b],
        view: viewOf({ groupOrder: ['Doing', 'Done'] }),
        onPlace,
        onWrite,
      }),
    );

    const card = screen
      .getByRole('button', { name: /^search ranking$/i })
      .closest('[draggable="true"]');
    if (card === null) throw new Error('The card is not draggable.');
    fireEvent.dragStart(card, { dataTransfer: { effectAllowed: '', setData: vi.fn() } });
    // jsdom has no layout and gives drag events no pointer position, so a drop reads as landing on
    // the upper half of the card it is over: on Beta, that is between Alpha and Beta.
    const beta = screen.getByRole('button', { name: /^beta$/i });
    fireEvent.dragOver(beta);
    fireEvent.drop(beta);

    expect(onWrite).toHaveBeenCalledWith('i1', { status: 'Done' });
    // The sibling order is written after the column write settles.
    await waitFor(() => {
      expect(onPlace).toHaveBeenCalledWith('i1', 'a');
    });
  });

  it.each([false, true])(
    'moves selected cards and undoes only saved changes (partial %s)',
    async (partial) => {
      const user = userEvent.setup();
      const onMany = vi
        .fn<ContainerData['setPropertiesMany']>()
        .mockResolvedValueOnce(
          partial
            ? { saved: 1, refused: [{ itemId: 'i4', label: 'Spare', reason: 'Locked' }] }
            : { saved: 2, refused: [] },
        )
        .mockResolvedValueOnce({
          saved: 0,
          refused: [{ itemId: null, label: 'Gesture', reason: 'Offline' }],
        })
        .mockResolvedValueOnce({ saved: partial ? 1 : 2, refused: [] });
      let tray: ReactNode = null;
      const spare = itemOf({
        id: 'i4',
        title: 'Spare',
        properties: { status: 'Doing' },
        seq: 4000,
      });

      // Built once: calling `boardWith` inside `Tray` would mint a new `Harness` type per render and
      // remount the board every time the tray is set, which sets the tray again, forever.
      const board = boardWith({
        items: [DOING, spare],
        view: viewOf({ groupOrder: ['Doing', 'Done'] }),
        onMany,
      });

      function Tray(): ReactNode {
        const [node, setNode] = useState<ReactNode>(null);
        tray = node;
        return (
          <ItemSelectionContext.Provider
            value={{
              selected: new Set(['i1', 'i4']),
              toggle: vi.fn(),
              capabilities: {
                select: true,
                move: true,
                rename: true,
                delete: true,
                drag: 'group-value',
              },
              shown: ['i1', 'i4'],
              show: vi.fn(),
              setTrayActions: setNode,
            }}
          >
            {board}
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
      expect(tray).not.toBeNull();

      await user.click(await screen.findByRole('button', { name: 'Move to column' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Done' }));

      expect(onMany).toHaveBeenCalledWith([
        expect.objectContaining({ itemId: 'i1' }),
        expect.objectContaining({ itemId: 'i4' }),
      ]);
      if (partial) expect(await screen.findByRole('alert')).toHaveTextContent('1 moved · 1 stayed');
      await user.click(await screen.findByRole('button', { name: 'Undo' }));
      await user.click(await screen.findByRole('button', { name: 'Retry Undo' }));
      expect(onMany).toHaveBeenCalledTimes(3);
      for (const attempt of onMany.mock.calls.slice(1)) {
        expect(attempt[0].map((write) => write.itemId)).toEqual(partial ? ['i1'] : ['i1', 'i4']);
        expect(attempt[0][0]?.properties).toEqual({ status: 'Doing' });
      }
    },
  );

  it('explains itself when the grouping property is not in the schema', () => {
    renderAt(
      boardWith({
        items: [DOING],
        view: viewOf({ groupBy: 'stage' }),
        schema: schemaOf(OWNER),
      }),
    );

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/no longer exists/i);
    expect(alert).toHaveTextContent(/items are all still here/i);
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('explains itself when the grouping property is not a select', () => {
    renderAt(
      boardWith({
        items: [DOING],
        view: viewOf({ groupBy: 'owner' }),
      }),
    );

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/cannot make columns/i);
    expect(alert).toHaveTextContent(/text property/i);
  });

  it('explains itself when the view names no grouping property at all', () => {
    renderAt(boardWith({ items: [DOING], view: viewOf({ groupBy: null }) }));

    expect(screen.getByRole('alert')).toHaveTextContent(/no grouping property/i);
  });

  it('says the filters are hiding items, which is not the same as an empty folder', async () => {
    const user = userEvent.setup();

    renderAt(
      boardWith({ items: [DOING, DONE], view: viewOf({ groupOrder: ['Doing', 'Done'] }) }),
      '/?f.status=Blocked',
    );

    const status = screen.getByRole('status');
    expect(status).toHaveTextContent(/no items match the filters/i);
    expect(status).toHaveTextContent(/holds 2 items/i);
    expect(status).not.toHaveTextContent(/nothing in here yet/i);

    // And the way out is on screen, rather than in the address bar the person cannot see.
    await user.click(screen.getByRole('button', { name: /clear filters/i }));

    await waitFor(() => {
      expect(screen.getByRole('region', { name: 'Doing' })).toBeVisible();
    });
  });

  it('shows the properties the view asked for on each card', () => {
    renderAt(
      boardWith({
        items: [
          itemOf({ id: 'i9', title: 'Billing', properties: { status: 'Doing', owner: 'Ada' } }),
        ],
        view: viewOf({ groupOrder: ['Doing'], columns: ['owner', 'status'] }),
      }),
    );

    // A button naming its field, not a form control: nothing is editable until it is tapped.
    expect(screen.queryByDisplayValue('Ada')).toBeNull();
    const owner = screen.getByRole('button', { name: /Owner for Billing/ });
    expect(owner).toHaveTextContent('Owner');
    expect(owner).toHaveTextContent('Ada');
  });

  it('edits a card value in a popover and writes it once', async () => {
    const user = userEvent.setup();
    const onWrite = vi.fn();
    renderAt(
      boardWith({
        items: [
          itemOf({ id: 'i9', title: 'Billing', properties: { status: 'Doing', owner: 'Ada' } }),
        ],
        view: viewOf({ groupOrder: ['Doing'], columns: ['owner', 'status'] }),
        onWrite,
      }),
    );

    await user.click(screen.getByRole('button', { name: /Owner for Billing/ }));
    const field = within(screen.getByRole('dialog', { name: /Owner for Billing/ })).getByRole(
      'textbox',
      { name: /Owner for Billing/ },
    );
    await user.clear(field);
    await user.type(field, 'Bo');
    fireEvent.blur(field);

    expect(onWrite).toHaveBeenCalledTimes(1);
    expect(onWrite).toHaveBeenCalledWith('i9', { owner: 'Bo' });
  });

  it('names the one visible column once on a phone, keeping its heading for screen readers', () => {
    stubViewport(390);
    renderAt(boardWith({ items: [DOING], view: viewOf({ groupOrder: ['Doing', 'Done'] }) }));

    expect(screen.getByRole('heading', { name: 'Doing' }).parentElement).toHaveClass('sr-only');
  });

  it('keeps the current phone column and returns focus to its picker after completing a task', async () => {
    stubViewport(390);
    const user = userEvent.setup();
    renderAt(
      <SimpleViewContext value="simple">
        {boardWith({ items: [DOING], view: viewOf({ groupOrder: ['Doing', 'Done'] }) })}
      </SimpleViewContext>,
    );
    await user.click(screen.getByRole('button', { name: 'Mark Search ranking done' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Doing (0)' })).toHaveFocus();
    });
    await user.click(screen.getByRole('button', { name: 'Done (1)' }));
    expect(screen.getByRole('button', { name: 'Mark Search ranking done' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('keeps unsorted tasks visible on a simple board and hides only an empty Unset column', async () => {
    const user = userEvent.setup();
    const unset = itemOf({ id: 'u', title: 'Unsorted', properties: {} });
    renderAt(
      <SimpleViewContext value="simple">
        {boardWith({ items: [DOING, unset], view: viewOf({ groupOrder: ['Doing', 'Done'] }) })}
      </SimpleViewContext>,
    );
    expect(
      within(screen.getByRole('region', { name: 'Unset' })).getByText('Unsorted'),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Mark Unsorted done' }));
    expect(screen.queryByRole('region', { name: 'Unset' })).toBeNull();
    expect(
      within(screen.getByRole('region', { name: 'Done' })).getByText('Unsorted'),
    ).toBeVisible();
  });

  it('creates without a value in the unset column', async () => {
    const user = userEvent.setup();
    const create = vi.fn(() => Promise.resolve(null));

    renderAt(
      <BoardView
        container={aContainer({
          schema: schemaOf(STATUS, OWNER),
          views: views([viewOf()]),
          children: [itemOf({ id: 'a', title: 'Existing', properties: { status: 'Todo' } })],
          create,
        })}
        view={viewOf()}
        onOpen={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: /add an item without a status/i }));
    await user.type(screen.getByRole('textbox'), 'Unsorted{Enter}');

    // Null, not the empty string - the same distinction the drag path makes.
    expect(create).toHaveBeenCalledWith('Unsorted', { status: null });
  });

  describe('select box', () => {
    function renderSelectable(selected: readonly string[]): string {
      renderAt(
        <ItemSelectionContext.Provider
          value={{
            selected: new Set(selected),
            toggle: vi.fn(),
            capabilities: {
              select: true,
              move: true,
              rename: true,
              delete: true,
              drag: 'group-value',
            },
            shown: ['i1', 'i2'],
            show: vi.fn(),
          }}
        >
          {boardWith({ items: [DOING, DONE] })}
        </ItemSelectionContext.Provider>,
      );
      return (
        screen.getByRole('checkbox', { name: 'Select Search ranking' }).closest('.flex')
          ?.className ?? ''
      );
    }

    it('overlaps the title while idle, so the title keeps the card edge', () => {
      expect(renderSelectable([])).toContain('absolute');
    });

    it('takes its own column once something is selected', () => {
      expect(renderSelectable(['i2'])).not.toContain('absolute');
    });
  });
});
