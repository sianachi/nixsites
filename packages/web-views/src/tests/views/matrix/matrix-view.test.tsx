import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderAt } from '@nix/web-editor/testing/render-with-router';
import { aView, item } from '@nix/web-collections/testing/view-fixture';
import { aContainer, views as viewsOf } from '@nix/web-collections/testing/container-fixture';
import type {
  EffectiveSchema,
  Item,
  PropertyDefinition,
  View,
} from '@nix/web-collections/core/container-model';
import type { ContainerData } from '@nix/web-collections/core/use-container';
import { StatusLine, UndoProvider } from '@nix/ui';
import { ItemSelectionContext } from '@nix/web-collections/core/item-selection-context';
import { MatrixView } from '../../../matrix/matrix-view';

const URGENCY: PropertyDefinition = {
  key: 'urgency',
  label: 'Urgency',
  type: 'select',
  options: ['Urgent', 'Later'],
  required: false,
};
const IMPORTANT: PropertyDefinition = {
  key: 'important',
  label: 'Important',
  type: 'checkbox',
  options: [],
  required: false,
};
const NOTES: PropertyDefinition = {
  key: 'notes',
  label: 'Notes',
  type: 'text',
  options: [],
  required: false,
};

const SCHEMA: EffectiveSchema = {
  properties: [URGENCY, IMPORTANT, NOTES],
  declared: [URGENCY, IMPORTANT, NOTES],
  inherit: true,
};

const CARDS = [
  item('fire', 'Put out the fire', 1, { urgency: 'Urgent', important: true }),
  item('plan', 'Plan the quarter', 2, { urgency: 'Later', important: true }),
  item('mail', 'Answer mail', 3, { urgency: 'Urgent' }),
];

function renderMatrix(
  view: Partial<View> = {},
  container: Partial<ContainerData> = {},
): ReturnType<typeof renderAt> {
  return renderAt(
    <MatrixView
      container={aContainer({ schema: SCHEMA, children: CARDS, ...container })}
      view={aView({ kind: 'matrix', groupBy: 'urgency', rowBy: 'important', columns: [], ...view })}
      onOpen={vi.fn()}
    />,
  );
}

const ESTIMATE: PropertyDefinition = {
  key: 'estimate',
  label: 'Estimate',
  type: 'number',
  options: [],
  required: false,
};
const DUE: PropertyDefinition = {
  key: 'due',
  label: 'Due',
  type: 'due_date',
  options: [],
  required: false,
};

describe('MatrixView', () => {
  afterEach(() => {
    localStorage.clear();
  });

  it('moves a card from the keyboard by writing both properties in one update', async () => {
    const user = userEvent.setup();
    const setProperties = vi.fn(() => Promise.resolve(null));
    renderMatrix({}, { setProperties });

    await user.click(screen.getByRole('button', { name: 'Move Answer mail to' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Important, Later' }));

    expect(setProperties).toHaveBeenCalledTimes(1);
    expect(setProperties).toHaveBeenCalledWith('mail', { important: true, urgency: 'Later' });
  });

  it('moves a dropped card into the cell it lands on', () => {
    const setProperties = vi.fn(() => Promise.resolve(null));
    renderMatrix({}, { setProperties });

    const card = screen.getByText('Plan the quarter').closest('[draggable="true"]');
    if (card === null) throw new Error('the card is not draggable');
    fireEvent.dragStart(card, { dataTransfer: { setData: vi.fn(), effectAllowed: '' } });
    const target = screen.getByRole('list', { name: 'Not important, Urgent cards' }).closest('td');
    if (target === null) throw new Error('no cell');
    fireEvent.dragOver(target);
    fireEvent.drop(target);

    expect(setProperties).toHaveBeenCalledWith('plan', { important: false, urgency: 'Urgent' });
  });

  it('says so and keeps the card where it was when a move is refused', async () => {
    const user = userEvent.setup();
    renderMatrix({}, { setProperties: () => Promise.resolve('This item is read-only.') });

    await user.click(screen.getByRole('button', { name: 'Move Answer mail to' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Important, Later' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('This item is read-only.');
  });

  it('hides empty rows and columns until asked to show them', async () => {
    const user = userEvent.setup();
    renderMatrix({ groupBy: 'urgency', rowBy: 'important' }, { children: CARDS.slice(0, 1) });

    const labels = (): (string | null | undefined)[] =>
      screen.getAllByRole('columnheader').map((cell) => cell.querySelector('span')?.textContent);
    expect(labels()).toEqual(['Urgent']);
    await user.click(screen.getByRole('button', { name: 'Show empty rows and columns' }));

    expect(labels()).toEqual(['Urgent', 'Later', 'No urgency']);
    // Left on, it is still on after a reload (a fresh mount of the same view).
    cleanup();
    renderMatrix({ groupBy: 'urgency', rowBy: 'important' }, { children: CARDS.slice(0, 1) });
    expect(labels()).toEqual(['Urgent', 'Later', 'No urgency']);
  });

  it('explains itself when an axis cannot be drawn', () => {
    renderMatrix({ rowBy: 'notes' });

    expect(screen.getByText('This matrix has no rows to draw')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('refuses to draw one property on both axes', () => {
    renderMatrix({ rowBy: 'urgency' });

    expect(screen.getByText('This matrix uses one property for both axes')).toBeInTheDocument();
  });

  it('puts focus back on the moved card once it lands in its new cell', async () => {
    const user = userEvent.setup();
    function Moving(): ReactNode {
      const [children, setChildren] = useState<readonly Item[]>(CARDS);
      return (
        <MatrixView
          container={aContainer({
            schema: SCHEMA,
            children,
            setProperties: (itemId, values) => {
              setChildren((current) =>
                current.map((entry) =>
                  entry.id === itemId
                    ? { ...entry, properties: { ...entry.properties, ...values } }
                    : entry,
                ),
              );
              return Promise.resolve(null);
            },
          })}
          view={aView({ kind: 'matrix', groupBy: 'urgency', rowBy: 'important', columns: [] })}
          onOpen={vi.fn()}
        />
      );
    }
    renderAt(<Moving />);

    await user.click(screen.getByRole('button', { name: 'Move Answer mail to' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Important, Later' }));

    const cell = screen.getByRole('list', { name: 'Important, Later cards' });
    await waitFor(() => {
      expect(within(cell).getByRole('button', { name: 'Answer mail' })).toHaveFocus();
    });
  });

  it('shows a card field as a button named for the field and the card, empty ones included', () => {
    renderMatrix({ columns: ['notes'] });

    expect(screen.getByRole('button', { name: 'Notes for Answer mail' })).toBeInTheDocument();
  });

  it('undoes a move from the undo bar by writing the old cell back', async () => {
    const user = userEvent.setup();
    const setProperties = vi.fn(() => Promise.resolve(null));
    renderAt(
      <UndoProvider>
        <MatrixView
          container={aContainer({ schema: SCHEMA, children: CARDS, setProperties })}
          view={aView({ kind: 'matrix', groupBy: 'urgency', rowBy: 'important', columns: [] })}
          onOpen={vi.fn()}
        />
        <StatusLine />
      </UndoProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Move Answer mail to' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Important, Later' }));
    await user.click(await screen.findByRole('button', { name: /undo/i }));

    await waitFor(() => {
      expect(setProperties).toHaveBeenLastCalledWith('mail', {
        important: false,
        urgency: 'Urgent',
      });
    });
  });

  it('reports what it shows and offers a select box on each card', async () => {
    const toggle = vi.fn();
    const show = vi.fn();
    renderAt(
      <ItemSelectionContext.Provider
        value={{
          selected: new Set(['mail']),
          toggle,
          capabilities: { select: true, move: true, rename: true, delete: true, drag: null },
          shown: [],
          show,
          setTrayActions: vi.fn(),
        }}
      >
        <MatrixView
          container={aContainer({ schema: SCHEMA, children: CARDS })}
          view={aView({ kind: 'matrix', groupBy: 'urgency', rowBy: 'important', columns: [] })}
          onOpen={vi.fn()}
        />
      </ItemSelectionContext.Provider>,
    );

    await waitFor(() => {
      expect(show).toHaveBeenCalledWith(expect.arrayContaining(['fire', 'plan', 'mail']));
    });
    expect(screen.getByRole('checkbox', { name: 'Select Answer mail' })).toBeChecked();
    await userEvent
      .setup()
      .click(screen.getByRole('checkbox', { name: 'Select Put out the fire' }));
    expect(toggle).toHaveBeenCalledWith('fire', [], false);
  });

  it('counts items on every header and sums the Estimate field', () => {
    const schema = { ...SCHEMA, properties: [...SCHEMA.properties, ESTIMATE] };
    renderMatrix(
      {},
      {
        schema,
        children: [
          item('a', 'A', 1, { urgency: 'Urgent', important: true, estimate: 3 }),
          item('b', 'B', 2, { urgency: 'Urgent', important: true, estimate: 4 }),
          item('c', 'C', 3, { urgency: 'Later', important: false }),
        ],
      },
    );

    expect(screen.getByRole('columnheader', { name: /Urgent/ })).toHaveTextContent(
      '2 items · 7 estimate',
    );
    expect(screen.getByRole('rowheader', { name: /Not important/ })).toHaveTextContent(
      '1 item · 0 estimate',
    );
  });

  it('names its axes in the corner and swaps them in the saved view, with undo', async () => {
    const user = userEvent.setup();
    const stored = aView({
      kind: 'matrix',
      groupBy: 'urgency',
      rowBy: 'important',
      columns: [],
    });
    const setViews = vi.fn(() => Promise.resolve(null));
    renderAt(
      <UndoProvider>
        <MatrixView
          container={aContainer({
            schema: SCHEMA,
            children: CARDS,
            views: viewsOf([stored]),
            setViews,
          })}
          view={stored}
          onOpen={vi.fn()}
        />
        <StatusLine />
      </UndoProvider>,
    );

    expect(screen.getByText('Rows: Important')).toBeInTheDocument();
    expect(screen.getByText('Columns: Urgency')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Swap rows and columns' }));
    expect(setViews).toHaveBeenLastCalledWith([
      expect.objectContaining({ groupBy: 'important', rowBy: 'urgency' }),
    ]);

    await user.click(await screen.findByRole('button', { name: /undo/i }));
    await waitFor(() => {
      expect(setViews).toHaveBeenLastCalledWith([
        expect.objectContaining({ groupBy: 'urgency', rowBy: 'important' }),
      ]);
    });
  });

  it('shows the due signal on a card that shows its due date, and not on a done one', () => {
    const schema = { ...SCHEMA, properties: [...SCHEMA.properties, DUE] };
    renderMatrix(
      { columns: ['due'] },
      {
        schema,
        children: [
          item('late', 'Late one', 1, { urgency: 'Urgent', due: '2020-01-01' }),
          item('done', 'Done one', 2, { urgency: 'Urgent', due: '2020-01-01', completion: true }),
        ],
      },
    );

    expect(screen.getAllByText(/^Overdue \d+d$/)).toHaveLength(1);
  });

  it('keeps refused cards selected and retries only their moves, with separate Undo entries', async () => {
    const user = userEvent.setup();
    const setProperties = vi
      .fn<ContainerData['setProperties']>()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('Could not move mail.')
      .mockResolvedValue(null);
    function Tray(): ReactNode {
      const [node, setNode] = useState<ReactNode>(null);
      const [selected, setSelected] = useState(() => new Set(['fire', 'mail']));
      return (
        <ItemSelectionContext
          value={{
            selected,
            toggle: (id) => {
              setSelected((prior) => {
                const next = new Set(prior);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                return next;
              });
            },
            capabilities: { select: true, move: true, rename: true, delete: true, drag: null },
            shown: [],
            show: vi.fn(),
            setTrayActions: setNode,
          }}
        >
          <MatrixView
            container={aContainer({ schema: SCHEMA, children: CARDS, setProperties })}
            view={aView({ kind: 'matrix', groupBy: 'urgency', rowBy: 'important', columns: [] })}
            onOpen={vi.fn()}
          />
          {node}
        </ItemSelectionContext>
      );
    }
    renderAt(
      <UndoProvider>
        <Tray />
        <StatusLine />
      </UndoProvider>,
    );
    await user.click(await screen.findByRole('button', { name: 'Move to cell' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Important, Later' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('1 moved · 1 stayed');
    expect(alert).toHaveTextContent('Could not move mail.');
    expect(screen.getByRole('checkbox', { name: 'Select Answer mail' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select Put out the fire' })).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeVisible();
    await user.click(within(alert).getByRole('button', { name: 'Retry failed moves' }));
    expect(setProperties.mock.calls.map(([id]) => id)).toEqual(['fire', 'mail', 'mail']);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Undo (2)' }));
    expect(setProperties).toHaveBeenLastCalledWith('mail', { important: false, urgency: 'Urgent' });
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(setProperties).toHaveBeenLastCalledWith('fire', { important: true, urgency: 'Urgent' });
    expect(setProperties).toHaveBeenCalledTimes(5);
  });

  it('moves every selected card to one cell with a single undo entry', async () => {
    const user = userEvent.setup();
    const setProperties = vi.fn(() => Promise.resolve(null));
    function Tray(): ReactNode {
      const [node, setNode] = useState<ReactNode>(null);
      return (
        <ItemSelectionContext.Provider
          value={{
            selected: new Set(['fire', 'mail']),
            toggle: vi.fn(),
            capabilities: { select: true, move: true, rename: true, delete: true, drag: null },
            shown: [],
            show: vi.fn(),
            setTrayActions: setNode,
          }}
        >
          <MatrixView
            container={aContainer({ schema: SCHEMA, children: CARDS, setProperties })}
            view={aView({
              kind: 'matrix',
              groupBy: 'urgency',
              rowBy: 'important',
              columns: [],
            })}
            onOpen={vi.fn()}
          />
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

    await user.click(await screen.findByRole('button', { name: 'Move to cell' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Important, Later' }));

    await waitFor(() => {
      expect(setProperties).toHaveBeenCalledTimes(2);
    });
    expect(setProperties).toHaveBeenCalledWith('fire', { important: true, urgency: 'Later' });
    expect(setProperties).toHaveBeenCalledWith('mail', { important: true, urgency: 'Later' });

    await user.click(await screen.findByRole('button', { name: /undo/i }));
    await waitFor(() => {
      expect(setProperties).toHaveBeenCalledTimes(4);
    });
  });
});
