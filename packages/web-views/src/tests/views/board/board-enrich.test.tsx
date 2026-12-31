import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { StatusLine, UndoProvider } from '@nix/ui';
import { renderAt } from '@nix/web-editor/testing/render-with-router';
import { aView, itemOf, property, schemaOf } from '@nix/web-collections/testing/view-fixture';
import { stubViewport } from '@nix/web-foundation/testing/stub-viewport';
import { aContainer, views } from '@nix/web-collections/testing/container-fixture';
import type { Item, PropertyDefinition } from '@nix/web-collections/core/container-model';
import { BoardView } from '../../../board/board-view';

const STATUS: PropertyDefinition = {
  ...property('status', 'Status', 'select'),
  options: ['Doing', 'Review', 'Done'],
};
const PRIORITY = property('priority', 'Priority', 'priority');
const OWNER = property('owner', 'Owner', 'text');
const DUE = property('due', 'Due', 'due_date');
const TICK = property('completion', 'Done', 'completion');

function board(options: {
  readonly items: readonly Item[];
  readonly schema: ReturnType<typeof schemaOf>;
  readonly groupOrder?: readonly string[];
  readonly collapsedGroups?: readonly string[];
  readonly columns?: readonly string[];
  readonly setProperties?: ReturnType<typeof vi.fn>;
  readonly setViews?: ReturnType<typeof vi.fn>;
}) {
  const view = aView({
    id: 'v-enrich',
    kind: 'board',
    groupBy: 'status',
    groupOrder: [...(options.groupOrder ?? ['Doing', 'Review', 'Done'])],
    collapsedGroups: [...(options.collapsedGroups ?? [])],
    columns: [...(options.columns ?? [])],
  });
  return (
    <UndoProvider>
      <BoardView
        container={aContainer({
          schema: options.schema,
          children: options.items,
          views: views([view]),
          setViews: options.setViews ?? vi.fn(() => Promise.resolve(null)),
          setProperties: options.setProperties ?? vi.fn(() => Promise.resolve(null)),
        })}
        view={view}
        onOpen={vi.fn()}
      />
      <StatusLine />
    </UndoProvider>
  );
}

const A = itemOf({
  id: 'a',
  title: 'Alpha',
  properties: { status: 'Doing', priority: 2, owner: 'Ada Lovelace', due: '2000-01-01' },
});
const B = itemOf({
  id: 'b',
  title: 'Beta',
  seq: 2000,
  properties: { status: 'Doing', priority: 4, due: '2999-01-01' },
});

afterEach(() => {
  localStorage.clear();
});

describe('board enrichments', () => {
  it('shows a priority flag and owner initials with text equivalents', () => {
    stubViewport(true);
    renderAt(board({ items: [A], schema: schemaOf(STATUS, PRIORITY, OWNER) }));
    const card = screen.getByRole('button', { name: 'Alpha' }).closest('li') as HTMLElement;
    expect(within(card).getByRole('img', { name: 'Priority P2 High' })).toBeInTheDocument();
    expect(within(card).getByRole('img', { name: 'Ada Lovelace' })).toBeInTheDocument();
  });

  it('narrows to due-this-week and high priority, counts the cards and clears', async () => {
    stubViewport(true);
    const user = userEvent.setup();
    renderAt(board({ items: [A, B], schema: schemaOf(STATUS, PRIORITY, DUE) }));
    expect(screen.getByText('2 of 2 cards')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Due this week' }));
    expect(screen.getByText('1 of 2 cards')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Beta' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'High priority' }));
    expect(screen.getByRole('button', { name: 'Alpha' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.getByText('2 of 2 cards')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Beta' })).toBeInTheDocument();
  });

  it('offers no chip for a field the board lacks', () => {
    stubViewport(true);
    renderAt(board({ items: [A], schema: schemaOf(STATUS, OWNER) }));
    expect(screen.queryByRole('group', { name: 'Quick filters' })).toBeNull();
  });

  it('folds a column to a rail that still takes drops and saves it to the view', async () => {
    stubViewport(true);
    const user = userEvent.setup();
    const setProperties = vi.fn(() => Promise.resolve(null));
    const setViews = vi.fn(() => Promise.resolve(null));
    renderAt(board({ items: [A], schema: schemaOf(STATUS), setProperties, setViews }));

    await user.click(screen.getByRole('button', { name: 'Collapse Review' }));
    expect(setViews).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'v-enrich', collapsedGroups: ['Review'] }),
    ]);
    const rail = await screen.findByRole('button', { name: 'Expand Review, 0 cards' });
    expect(rail).toHaveAttribute('aria-expanded', 'false');

    const card = screen.getByRole('button', { name: 'Alpha' }).closest('[draggable="true"]');
    if (card === null) throw new Error('The card is not draggable.');
    fireEvent.dragStart(card, { dataTransfer: { effectAllowed: '', setData: vi.fn() } });
    const region = screen.getByRole('region', { name: 'Review' });
    fireEvent.dragOver(region);
    fireEvent.drop(region);
    expect(setProperties).toHaveBeenCalledWith('a', { status: 'Review' });
  });

  it('keeps a fold on this device when the view cannot be saved', async () => {
    stubViewport(true);
    const user = userEvent.setup();
    const setViews = vi.fn(() => Promise.resolve('You cannot edit this view.'));
    const first = renderAt(board({ items: [A], schema: schemaOf(STATUS), setViews }));

    await user.click(screen.getByRole('button', { name: 'Collapse Review' }));
    await screen.findByRole('button', { name: 'Expand Review, 0 cards' });

    first.unmount();
    renderAt(board({ items: [A], schema: schemaOf(STATUS) }));
    expect(screen.getByRole('button', { name: 'Expand Review, 0 cards' })).toBeInTheDocument();
  });

  it('starts with the columns the saved view folded', () => {
    stubViewport(true);
    renderAt(board({ items: [A], schema: schemaOf(STATUS), collapsedGroups: ['Done'] }));
    expect(screen.getByRole('button', { name: 'Expand Done, 0 cards' })).toBeInTheDocument();
  });

  it('completes from the card: ticks, moves to Done, undoes and reopens', async () => {
    stubViewport(true);
    const user = userEvent.setup();
    const setProperties = vi.fn(() => Promise.resolve(null));
    renderAt(board({ items: [A], schema: schemaOf(STATUS, TICK), setProperties }));

    await user.click(screen.getByRole('button', { name: 'Mark Alpha done' }));
    expect(setProperties).toHaveBeenCalledWith('a', { completion: true, status: 'Done' });

    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => {
      expect(setProperties).toHaveBeenLastCalledWith('a', { completion: null, status: 'Doing' });
    });
  });

  it('only ticks when no column can be told to be Done, and says so', async () => {
    stubViewport(true);
    const user = userEvent.setup();
    const setProperties = vi.fn(() => Promise.resolve(null));
    renderAt(
      board({
        items: [A],
        schema: schemaOf(STATUS, TICK),
        groupOrder: ['Doing', 'Review'],
        setProperties,
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Mark Alpha done' }));
    expect(setProperties).toHaveBeenCalledWith('a', { completion: true });
    expect(await screen.findByText(/no Done column to move it to/)).toBeInTheDocument();
  });

  it('has no complete button when there is neither a tick nor a Done column', () => {
    stubViewport(true);
    renderAt(board({ items: [A], schema: schemaOf(STATUS), groupOrder: ['Doing', 'Review'] }));
    expect(screen.queryByRole('button', { name: 'Mark Alpha done' })).toBeNull();
  });

  it('puts a field edit on the shared undo history', async () => {
    stubViewport(true);
    const user = userEvent.setup();
    const setProperties = vi.fn(() => Promise.resolve(null));
    renderAt(
      board({ items: [A], schema: schemaOf(STATUS, OWNER), columns: ['owner'], setProperties }),
    );

    await user.click(screen.getByRole('button', { name: /Owner for Alpha/ }));
    const field = within(screen.getByRole('dialog', { name: /Owner for Alpha/ })).getByRole(
      'textbox',
    );
    await user.clear(field);
    await user.type(field, 'Bo');
    fireEvent.blur(field);
    expect(setProperties).toHaveBeenCalledWith('a', { owner: 'Bo' });

    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => {
      expect(setProperties).toHaveBeenLastCalledWith('a', { owner: 'Ada Lovelace' });
    });
  });
});
