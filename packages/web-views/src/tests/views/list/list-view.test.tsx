import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderAt } from '@nix/web-editor/testing/render-with-router';
import { stubViewport } from '@nix/web-foundation/testing/stub-viewport';
import { aView, item, property, schemaOf } from '@nix/web-collections/testing/view-fixture';
import type {
  EffectiveSchema,
  Item,
  PropertyDefinition,
  View,
} from '@nix/web-collections/core/container-model';
import { setColumnWidth } from '@nix/web-collections/core/column-widths';
import { ListView } from '../../../list/list-view';
import { aContainer } from '@nix/web-collections/testing/container-fixture';
import type { ContainerData } from '@nix/web-collections/core/use-container';

/**
 * The list view, driven the way a person drives it: through the address bar and the pointer.
 *
 * Every test renders at a URL rather than setting up state, because the URL *is* the state - a
 * test that reached past it would be testing a component this application does not have.
 */

function viewOf(overrides: Partial<View> = {}): View {
  return aView(overrides);
}

function containerData(overrides: Partial<ContainerData> = {}): ContainerData {
  return aContainer(overrides);
}

/**
 * A list wired to a stand-in for `useContainer`: the write is optimistic, and a refusal puts the
 * value back and answers with the reason.
 *
 * The round trip is a real one rather than a resolved promise, because the rollback only *is* a
 * rollback if the optimistic value reached the screen first - which is exactly the sequence a cell
 * has to survive.
 */
function listWith(options: {
  readonly items: readonly Item[];
  readonly schema: EffectiveSchema;
  readonly refuse?: string;
  readonly writeError?: string;
  readonly view?: View;
  readonly onSet?: (itemId: string, properties: Record<string, unknown>) => void;
  readonly onOpen?: (itemId: string) => void;
}): ReactElement {
  function Harness(): ReactNode {
    const [children, setChildren] = useState<readonly Item[]>(options.items);

    const container = containerData({
      schema: options.schema,
      children,
      ...(options.writeError === undefined ? {} : { writeError: options.writeError }),
      setProperties: async (itemId, properties) => {
        options.onSet?.(itemId, properties);
        setChildren((current) =>
          current.map((entry) =>
            entry.id === itemId
              ? { ...entry, properties: { ...entry.properties, ...properties } }
              : entry,
          ),
        );

        await new Promise((resolve) => setTimeout(resolve, 0));

        if (options.refuse === undefined) {
          return null;
        }

        setChildren(options.items);
        return options.refuse;
      },
    });

    return (
      <ListView
        container={container}
        view={options.view ?? null}
        onOpen={options.onOpen ?? vi.fn()}
      />
    );
  }

  return <Harness />;
}

const ZETA = item('item-z', 'Zeta', 1, { status: 'open' });
const ALPHA = item('item-a', 'Alpha', 2, { status: 'done' });

function headers(): (string | null)[] {
  return screen.getAllByRole('columnheader').map((header) => header.textContent);
}

function titles(): (string | null)[] {
  return screen.getAllByRole('rowheader').map((cell) => cell.textContent);
}

describe('ListView', () => {
  it('keeps a 3,200-item list DOM bounded while exposing the complete row count', () => {
    const many = Array.from({ length: 3_200 }, (_unused, index) =>
      item(`item-${String(index)}`, `Item ${String(index + 1)}`, index),
    );

    renderAt(
      <ListView container={containerData({ children: many })} view={null} onOpen={vi.fn()} />,
    );

    expect(screen.getByRole('table')).toHaveAttribute('aria-rowcount', '3201');
    expect(screen.getAllByRole('rowheader').length).toBeLessThanOrEqual(100);
  });

  it('heads a column the schema does not describe with the key it was configured under', () => {
    renderAt(
      <ListView
        container={containerData({ schema: schemaOf(), children: [ZETA] })}
        view={viewOf({ columns: ['renamed_property'] })}
        onOpen={vi.fn()}
      />,
    );

    expect(headers()).toEqual(['Title', 'renamed_property']);
  });

  it('prefers the address over the sort the view was stored with', () => {
    renderAt(
      <ListView
        container={containerData({ children: [ZETA, ALPHA] })}
        view={viewOf({ sortBy: 'title', sortDescending: true })}
        onOpen={vi.fn()}
      />,
      '/?sort=title&dir=ascending',
    );

    expect(titles()).toEqual(['Alpha', 'Zeta']);
  });

  it('says the filters are hiding the items rather than saying there is nothing here', () => {
    renderAt(
      <ListView
        container={containerData({
          schema: schemaOf(property('status', 'Status', 'select')),
          children: [ZETA, ALPHA],
        })}
        view={null}
        onOpen={vi.fn()}
      />,
      '/?f.status=archived',
    );

    // Somebody told "this folder is empty" here goes looking for two notes they think are gone.
    expect(
      screen.getByText('All 2 items in here are hidden by the current filters.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Nothing in here yet.')).not.toBeInTheDocument();
  });

  it('offers a way out of a filter that hides everything', async () => {
    const user = userEvent.setup();
    renderAt(
      <ListView
        container={containerData({
          schema: schemaOf(property('status', 'Status', 'select')),
          children: [ZETA, ALPHA],
        })}
        view={null}
        onOpen={vi.fn()}
      />,
      '/?f.status=archived',
    );

    await user.click(screen.getByRole('button', { name: 'Clear filters' }));

    expect(titles()).toEqual(['Zeta', 'Alpha']);
  });

  it('commits a cell edit on blur and leaves the other cells alone', async () => {
    const user = userEvent.setup();
    const setProperties = vi.fn(() => Promise.resolve(null));

    renderAt(
      <ListView
        container={containerData({
          schema: schemaOf(property('owner', 'Owner', 'text'), property('note', 'Note', 'text')),
          children: [item('item-1', 'Billing', 1, { owner: 'Ada', note: 'untouched' })],
          setProperties,
        })}
        view={null}
        onOpen={vi.fn()}
      />,
    );

    const owner = screen.getByRole('textbox', { name: 'Owner for Billing' });
    await user.clear(owner);
    await user.type(owner, 'Grace');
    await user.tab();

    // One request for one finished edit, carrying only the property that was edited: a control
    // that wrote per keystroke would put five requests behind the word above.
    expect(setProperties).toHaveBeenCalledTimes(1);
    expect(setProperties).toHaveBeenCalledWith('item-1', { owner: 'Grace' });
    expect(screen.getByRole('textbox', { name: 'Note for Billing' })).toHaveValue('untouched');
  });

  it("shows the server's refusal in the cell that caused it, and puts the old value back", async () => {
    const user = userEvent.setup();

    renderAt(
      listWith({
        schema: schemaOf(property('owner', 'Owner', 'text')),
        items: [item('item-1', 'Billing', 1, { owner: 'Ada' })],
        refuse: 'You do not have permission to change this item.',
      }),
    );

    const owner = screen.getByRole('textbox', { name: 'Owner for Billing' });
    await user.clear(owner);
    await user.type(owner, 'Grace{Enter}');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You do not have permission to change this item.',
    );
    // The stored value is what is really there, so it is what the field shows.
    expect(screen.getByRole('textbox', { name: 'Owner for Billing' })).toHaveValue('Ada');
  });

  it('does not draw a second banner for a refusal a cell has already reported', async () => {
    const user = userEvent.setup();

    renderAt(
      listWith({
        schema: schemaOf(property('owner', 'Owner', 'text')),
        items: [item('item-1', 'Billing', 1, { owner: 'Ada' })],
        refuse: 'That change could not be saved.',
        // The drag channel, which this view does not use. A list that rendered both would say the
        // same thing twice for one failure.
        writeError: 'That change could not be saved.',
      }),
    );

    const owner = screen.getByRole('textbox', { name: 'Owner for Billing' });
    await user.clear(owner);
    await user.type(owner, 'Grace{Enter}');

    expect(await screen.findAllByRole('alert')).toHaveLength(1);
  });

  it('copies a text cell and offers no copy for an empty one or another type', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText');

    renderAt(
      <ListView
        container={containerData({
          schema: schemaOf(
            property('owner', 'Owner', 'text'),
            property('done', 'Done', 'checkbox'),
          ),
          children: [
            item('item-1', 'Billing', 1, { owner: 'Ada', done: true }),
            item('item-2', 'Blank', 2, {}),
          ],
        })}
        view={null}
        onOpen={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Copy Owner for Billing' }));

    expect(writeText).toHaveBeenCalledWith('Ada');
    expect(screen.queryByRole('button', { name: 'Copy Owner for Blank' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Copy Done/ })).not.toBeInTheDocument();
  });

  it('renders the value of a property type this build has never heard of', () => {
    renderAt(
      <ListView
        container={containerData({
          schema: schemaOf(property('rating', 'Rating', 'constellation')),
          children: [item('item-r', 'Rated', 1, { rating: 'four of five' })],
        })}
        view={null}
        onOpen={vi.fn()}
      />,
    );

    expect(screen.getByRole('cell', { name: 'four of five' })).toBeInTheDocument();
  });
});

describe('ListView on a phone', () => {
  const select = (key: string, label: string, options: string[]): PropertyDefinition => ({
    key,
    label,
    type: 'select',
    options,
    required: false,
  });
  const schema = schemaOf(
    select('status', 'Status', ['open', 'done']),
    property('owner', 'Owner', 'text'),
    property('notes', 'Notes', 'text'),
  );
  const row = item('item-p', 'Pay rent', 1, { status: 'open', owner: 'Sam', notes: 'late' });

  it('names an empty field in place of a blank', () => {
    stubViewport(false);
    renderAt(listWith({ items: [item('item-e', 'Empty', 1)], schema }));

    const button = screen.getByRole('button', { name: /Owner for Empty/ });
    expect(within(button).getByText('Owner')).toBeInTheDocument();
    expect(button).not.toHaveTextContent('\u2014');
  });

  it('shows a refused write inside the popover', async () => {
    stubViewport(false);
    const user = userEvent.setup();
    renderAt(listWith({ items: [row], schema, refuse: 'You cannot edit this.' }));

    await user.click(screen.getByRole('button', { name: /Status for Pay rent/ }));
    const dialog = screen.getByRole('dialog', { name: 'Status for Pay rent' });
    await user.selectOptions(within(dialog).getByRole('combobox'), 'done');

    expect(await within(dialog).findByText('You cannot edit this.')).toBeVisible();
    expect(screen.getByRole('dialog', { name: 'Status for Pay rent' })).toBeInTheDocument();
  });
});

describe('ListView on a wide screen', () => {
  it('keeps a stored column width once the list is virtualized', () => {
    stubViewport(true);
    setColumnWidth('view-wide', 'title', 321);
    const many = Array.from({ length: 150 }, (_unused, index) =>
      item(`item-${String(index)}`, `Item ${String(index)}`, index),
    );
    renderAt(
      <ListView
        container={containerData({ children: many })}
        view={viewOf({ id: 'view-wide' })}
        onOpen={vi.fn()}
      />,
    );
    expect(screen.getAllByRole('columnheader')[0]).toHaveStyle({ width: '321px' });
  });

  it('names the table by its caption without drawing it', () => {
    stubViewport(true);
    renderAt(listWith({ items: [ZETA], schema: schemaOf(property('status', 'Status', 'select')) }));

    expect(screen.getByRole('table', { name: 'Items in this one' })).toBeInTheDocument();
    expect(screen.getByText('Items in this one')).toHaveClass('sr-only');
  });
});
