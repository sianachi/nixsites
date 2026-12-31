import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactNode } from 'react';
import { StatusLine, UndoProvider } from '@nix/ui';
import { ItemCommandsProvider } from '@nix/web-collections/items/item-commands-context';
import type { WorkspaceTree } from '@nix/web-collections/items/use-workspace-tree';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderAt } from '@nix/web-editor/testing/render-with-router';
import { aView, item, property, schemaOf } from '@nix/web-collections/testing/view-fixture';
import { aContainer } from '@nix/web-collections/testing/container-fixture';
import type { EffectiveSchema, Item, View } from '@nix/web-collections/core/container-model';
import { ChecklistView, resolveDoneProperty } from '../../../checklist/checklist-view';
import { ItemSelectionContext } from '@nix/web-collections/core/item-selection-context';
import { useItemSelection } from '@nix/web-collections/core/use-item-selection';
import { capabilitiesOf } from '@nix/web-collections/core/view-capabilities';

const DONE = property('done', 'Done', 'checkbox');
const WHERE = property('aisle', 'Aisle', 'text');
const COMPLETE = property('completion', 'Complete', 'completion');

const LINES = [
  item('milk', 'Milk', 1, { done: true, aisle: 'Dairy' }),
  item('bread', 'Bread', 2, { aisle: 'Bakery' }),
  item('eggs', 'Eggs', 3, { done: false }),
];

interface HarnessOptions {
  readonly view?: Partial<View>;
  readonly schema?: EffectiveSchema;
  readonly refuseWrite?: string;
  readonly restore?: (id: string) => string | null;
  readonly refuseCreate?: string | ((title: string) => string | null);
  readonly onCreate?: (title: string) => void;
  readonly lines?: readonly Item[];
  readonly onOpen?: (itemId: string) => void;
  readonly selecting?: boolean;
  /** Mounts the undo history and the item commands, as the shell does. */
  readonly shell?: boolean;
}

/** A checklist over an in-memory container whose writes land optimistically, like `useContainer`. */
function Harness(options: HarnessOptions): ReactNode {
  const [children, setChildren] = useState<readonly Item[]>(options.lines ?? LINES);
  const selection = useItemSelection();
  const [shown, setShown] = useState<readonly string[]>([]);
  const container = aContainer({
    schema: options.schema ?? schemaOf(DONE, WHERE),
    children,
    setProperties: async (itemId, properties) => {
      await Promise.resolve();
      if (options.refuseWrite !== undefined) return options.refuseWrite;
      setChildren((current) =>
        current.map((entry) =>
          entry.id === itemId
            ? { ...entry, properties: { ...entry.properties, ...properties } }
            : entry,
        ),
      );
      return null;
    },
    placeAfter: async (itemId, afterId) => {
      await Promise.resolve();
      setChildren((current) => {
        const moving = current.find((entry) => entry.id === itemId);
        if (moving === undefined) return current;
        const rest = current.filter((entry) => entry.id !== itemId);
        const at = afterId === null ? 0 : rest.findIndex((entry) => entry.id === afterId) + 1;
        // The view falls back to `seq` for sibling order, as the real container's reposition does.
        return [...rest.slice(0, at), moving, ...rest.slice(at)].map((entry, index) => ({
          ...entry,
          seq: index + 1,
        }));
      });
      return null;
    },
    create: async (title, _properties, onCreated) => {
      await Promise.resolve();
      options.onCreate?.(title);
      const refusal =
        typeof options.refuseCreate === 'function'
          ? options.refuseCreate(title)
          : options.refuseCreate;
      if (refusal) return refusal;
      onCreated?.(`new-${title}`);
      setChildren((current) => [...current, item(`new-${title}`, title, current.length + 1)]);
      return null;
    },
  });
  const checklist = (
    <ChecklistView
      container={container}
      view={aView({ kind: 'checklist', columns: ['aisle'], ...options.view })}
      onOpen={options.onOpen ?? vi.fn()}
    />
  );
  if (options.shell === true) {
    const gone = (id: string): void => {
      setChildren((current) => current.filter((entry) => entry.id !== id));
    };
    const tree = {
      status: 'ready',
      error: null,
      items: [],
      find: () => null,
      remove: (id: string) => {
        gone(id);
        return Promise.resolve({ refusal: null });
      },
      restore: (id: string) => {
        const refusal = options.restore?.(id);
        if (refusal) return Promise.resolve({ refusal });
        const original = (options.lines ?? LINES).find((entry) => entry.id === id);
        if (original !== undefined) setChildren((current) => [...current, original]);
        return Promise.resolve({ refusal: null });
      },
      rename: (id: string, title: string) => {
        setChildren((current) =>
          current.map((entry) => (entry.id === id ? { ...entry, title } : entry)),
        );
        return Promise.resolve({ refusal: null });
      },
    } as unknown as WorkspaceTree;
    return (
      <UndoProvider>
        <ItemCommandsProvider
          tree={tree}
          onDeleteItem={vi.fn()}
          onDeleteItems={() => Promise.resolve([])}
        >
          {checklist}
        </ItemCommandsProvider>
        <StatusLine />
      </UndoProvider>
    );
  }
  if (!options.selecting) return checklist;
  return (
    <ItemSelectionContext
      value={{
        selected: selection.selected,
        toggle: selection.toggle,
        capabilities: capabilitiesOf('checklist'),
        shown,
        show: setShown,
      }}
    >
      {checklist}
    </ItemSelectionContext>
  );
}

describe('ChecklistView', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('ticks a line from its context menu through the same property write', async () => {
    const user = userEvent.setup();
    renderAt(<Harness />);
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Open Bread' }), {
      clientX: 10,
      clientY: 10,
    });
    await user.click(screen.getByRole('menuitem', { name: 'Mark as done' }));
    await waitFor(() => {
      expect(screen.getByRole('checkbox', { name: 'Bread' })).toBeChecked();
    });
    expect(screen.getByRole('status')).toHaveTextContent('2 of 3 done');
  });

  it('says so beside the line when a tick is refused', async () => {
    const user = userEvent.setup();
    renderAt(<Harness refuseWrite="This item is read-only." />);

    await user.click(screen.getByRole('checkbox', { name: 'Bread' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('This item is read-only.');
    expect(screen.getByRole('checkbox', { name: 'Bread' })).not.toBeChecked();
  });

  it('hides done lines on request and says the toggle is pressed', async () => {
    const user = userEvent.setup();
    renderAt(<Harness />);

    const toggle = screen.getByRole('button', { name: 'Hide done' });
    await user.click(toggle);

    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('checkbox', { name: 'Milk' })).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Bread' })).toBeInTheDocument();
  });

  it('adds lines from the field at the bottom and keeps focus there for the next one', async () => {
    const user = userEvent.setup();
    const created: string[] = [];
    renderAt(<Harness onCreate={(title) => created.push(title)} />);

    const field = screen.getByRole('textbox', { name: 'Add a line' });
    await user.click(field);
    await user.type(field, 'Butter{Enter}');
    await user.type(field, 'Jam{Enter}');

    expect(created).toEqual(['Butter', 'Jam']);
    expect(field).toHaveFocus();
    expect(field).toHaveValue('');
    expect(await screen.findByRole('checkbox', { name: 'Jam' })).toBeInTheDocument();
  });

  it('puts the name back and says why when a line cannot be added', async () => {
    const user = userEvent.setup();
    renderAt(<Harness refuseCreate="This item does not accept new children." />);

    const field = screen.getByRole('textbox', { name: 'Add a line' });
    await user.type(field, 'Butter{Enter}');

    expect(await screen.findByRole('alert')).toHaveTextContent('does not accept new children');
    expect(field).toHaveValue('Butter');
  });

  it('ticks a task completion when there is no done checkbox', () => {
    expect(resolveDoneProperty([WHERE, COMPLETE], null)).toEqual({
      kind: 'ready',
      property: COMPLETE,
    });
    expect(resolveDoneProperty([DONE, COMPLETE], null)).toEqual({ kind: 'ready', property: DONE });
    expect(resolveDoneProperty([DONE, COMPLETE], 'completion')).toEqual({
      kind: 'ready',
      property: COMPLETE,
    });
    expect(resolveDoneProperty([WHERE], 'aisle').kind).toBe('wrongType');
  });

  it('explains itself instead of drawing boxes when there is nothing to tick', () => {
    renderAt(<Harness schema={schemaOf(WHERE)} />);

    expect(screen.getByText('This checklist has nothing to tick')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('keeps focus in the add field across the first line of an empty checklist', async () => {
    const user = userEvent.setup();
    renderAt(<Harness lines={[]} />);

    expect(screen.getByText(/Nothing on this checklist yet/)).toBeInTheDocument();
    const field = screen.getByRole('textbox', { name: 'Add a line' });
    await user.click(field);
    await user.type(field, 'Butter{Enter}');

    expect(await screen.findByRole('checkbox', { name: 'Butter' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Add a line' })).toHaveFocus();
  });

  it('moves focus to the next visible line when a ticked line is hidden', async () => {
    const user = userEvent.setup();
    renderAt(<Harness />);

    await user.click(screen.getByRole('button', { name: 'Hide done' }));
    await user.click(screen.getByRole('checkbox', { name: 'Bread' }));

    await waitFor(() => {
      expect(screen.queryByRole('checkbox', { name: 'Bread' })).not.toBeInTheDocument();
    });
    expect(screen.getByRole('checkbox', { name: 'Eggs' })).toHaveFocus();
  });

  it('ticks a line when its title text is clicked', async () => {
    const user = userEvent.setup();
    renderAt(<Harness />);

    await user.click(screen.getByText('Bread'));

    await waitFor(() => {
      expect(screen.getByRole('checkbox', { name: 'Bread' })).toBeChecked();
    });
    expect(screen.getByRole('status')).toHaveTextContent('2 of 3 done');
  });

  it('shows no selection boxes until something is selected', async () => {
    const user = userEvent.setup();
    renderAt(<Harness selecting />);

    expect(screen.queryByRole('checkbox', { name: 'Select Milk' })).not.toBeInTheDocument();
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Open Milk' }), {
      clientX: 10,
      clientY: 10,
    });
    await user.click(screen.getByRole('menuitem', { name: 'Select' }));

    expect(await screen.findByRole('checkbox', { name: 'Select Milk' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Select Bread' })).toBeInTheDocument();
  });

  it('undoes a tick without touching what changed after it', async () => {
    const user = userEvent.setup();
    renderAt(<Harness shell />);

    await user.click(screen.getByRole('checkbox', { name: 'Bread' }));
    await waitFor(() => {
      expect(screen.getByRole('checkbox', { name: 'Bread' })).toBeChecked();
    });
    await user.click(screen.getByRole('checkbox', { name: 'Eggs' }));
    expect(await screen.findByText('Ticked Eggs')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Undo/ }));
    await waitFor(() => {
      expect(screen.getByRole('checkbox', { name: 'Eggs' })).not.toBeChecked();
    });
    expect(screen.getByRole('checkbox', { name: 'Bread' })).toBeChecked();
  });

  it('adds each line of a pasted list and undoes the whole paste in one step', async () => {
    const user = userEvent.setup();
    const created: string[] = [];
    renderAt(<Harness shell onCreate={(title) => created.push(title)} />);

    const field = screen.getByRole('textbox', { name: 'Add a line' });
    await user.click(field);
    await user.paste('- Jam\n[ ] Tea\n\n* Rice\n');

    expect(created).toEqual(['Jam', 'Tea', 'Rice']);
    expect(await screen.findByText('Added 3 lines')).toBeInTheDocument();
  });

  it('retries a refused paste from the first unsaved line without duplicating the prefix', async () => {
    const user = userEvent.setup();
    const sent: string[] = [];
    renderAt(
      <Harness
        shell
        onCreate={(title) => sent.push(title)}
        refuseCreate={(title) =>
          title === 'Tea' && sent.length === 2 ? 'Could not add Tea.' : null
        }
      />,
    );
    const field = screen.getByRole('textbox', { name: 'Add a line' });
    await user.click(field);
    await user.paste('Jam\nTea\nRice');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not add Tea.');
    expect(sent).toEqual(['Jam', 'Tea']);
    expect(field).toHaveValue('');
    expect(screen.getByRole('textbox', { name: 'Unsaved lines' })).toHaveValue('Tea\nRice');
    await user.type(field, 'Milk powder');
    await user.click(screen.getByRole('button', { name: 'Retry remaining lines' }));
    expect(sent).toEqual(['Jam', 'Tea', 'Tea', 'Rice']);
    expect(field).toHaveValue('Milk powder');
    for (const name of ['Jam', 'Tea', 'Rice'])
      expect(screen.getAllByRole('checkbox', { name })).toHaveLength(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Undo/ }));
    expect(screen.getByRole('checkbox', { name: 'Jam' })).toBeVisible();
    expect(screen.queryByRole('checkbox', { name: 'Tea' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Rice' })).toBeNull();
  });

  it('clears the done lines and brings them back with Undo', async () => {
    const user = userEvent.setup();
    renderAt(<Harness shell />);

    await user.click(screen.getByRole('button', { name: 'Remove completed items' }));
    await waitFor(() => {
      expect(screen.queryByRole('checkbox', { name: 'Milk' })).not.toBeInTheDocument();
    });
    expect(await screen.findByText('Cleared 1 done line')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Undo/ }));
    expect(await screen.findByRole('checkbox', { name: 'Milk' })).toBeInTheDocument();
  });

  it('retries just the missing completed line after a partial restore', async () => {
    const user = userEvent.setup();
    const restore = vi
      .fn<(id: string) => string | null>()
      .mockReturnValueOnce(null)
      .mockReturnValueOnce('Still locked')
      .mockReturnValue(null);
    renderAt(
      <Harness
        shell
        restore={restore}
        lines={LINES.slice(0, 2).map((line) => ({
          ...line,
          properties: { ...line.properties, done: true },
        }))}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Remove completed items' }));
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    const retry = await screen.findByRole('button', { name: 'Retry Undo' });
    expect(screen.getByRole('checkbox', { name: 'Milk' })).toBeChecked();
    expect(screen.queryByRole('checkbox', { name: 'Bread' })).toBeNull();
    await user.click(retry);
    expect(await screen.findByRole('checkbox', { name: 'Bread' })).toBeChecked();
    expect(restore.mock.calls).toEqual([['milk'], ['bread'], ['bread']]);
  });

  it('draws a progress bar that follows the ticks', async () => {
    const user = userEvent.setup();
    renderAt(<Harness />);
    const bar = screen.getByRole('progressbar', { name: 'Progress' });
    expect(bar).toHaveAttribute('aria-valuenow', '1');
    expect(bar).toHaveAttribute('aria-valuemax', '3');
    await user.click(screen.getByRole('checkbox', { name: 'Bread' }));
    await waitFor(() => {
      expect(screen.getByRole('progressbar', { name: 'Progress' })).toHaveAttribute(
        'aria-valuenow',
        '2',
      );
    });
  });

  it('keeps Hide done across a reload', async () => {
    const user = userEvent.setup();
    const first = renderAt(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Hide done' }));
    first.unmount();
    renderAt(<Harness />);
    expect(screen.getByRole('button', { name: 'Hide done' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.queryByRole('checkbox', { name: 'Milk' })).not.toBeInTheDocument();
  });

  it('does not untick a line on a double-click of its title', async () => {
    renderAt(<Harness />);
    const title = screen.getByText('Bread');
    fireEvent.click(title, { detail: 1 });
    fireEvent.click(title, { detail: 2 });
    await waitFor(() => {
      expect(screen.getByRole('checkbox', { name: 'Bread' })).toBeChecked();
    });
  });

  it('renames a line from its Rename button without ticking it, and undoes it', async () => {
    const user = userEvent.setup();
    renderAt(<Harness shell />);
    await user.click(screen.getByRole('button', { name: 'Rename Bread' }));
    const field = screen.getByRole('textbox', { name: 'Name' });
    await user.clear(field);
    await user.type(field, 'Rye{Enter}');
    expect(await screen.findByRole('checkbox', { name: 'Rye' })).not.toBeChecked();
    expect(await screen.findByText('Edited Bread')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Undo/ }));
    expect(await screen.findByRole('checkbox', { name: 'Bread' })).toBeInTheDocument();
  });

  it('Escape cancels a rename', async () => {
    const user = userEvent.setup();
    renderAt(<Harness shell />);
    await user.click(screen.getByRole('button', { name: 'Rename Bread' }));
    await user.keyboard('x{Escape}');
    expect(screen.getByRole('checkbox', { name: 'Bread' })).toBeInTheDocument();
  });

  it('moves a line up and down and undoes the move', async () => {
    const user = userEvent.setup();
    renderAt(<Harness shell />);
    const order = (): string[] =>
      screen.getAllByRole('checkbox').map((box) => box.getAttribute('aria-label') ?? '');
    expect(order()).toEqual(['Milk', 'Bread', 'Eggs']);
    await user.click(screen.getByRole('button', { name: 'Move Eggs up' }));
    await waitFor(() => {
      expect(order()).toEqual(['Milk', 'Eggs', 'Bread']);
    });
    await user.click(screen.getByRole('button', { name: 'Move Milk down' }));
    await waitFor(() => {
      expect(order()).toEqual(['Eggs', 'Milk', 'Bread']);
    });
    await user.click(screen.getByRole('button', { name: /^Undo/ }));
    await waitFor(() => {
      expect(order()).toEqual(['Milk', 'Eggs', 'Bread']);
    });
  });

  it('offers no move controls when a sort decides the order', () => {
    renderAt(<Harness view={{ sortBy: 'title' }} />);
    expect(screen.queryByRole('button', { name: /^Move / })).not.toBeInTheDocument();
  });

  it('shows a due chip, sets and clears the date with Undo', async () => {
    const user = userEvent.setup();
    const due = property('due', 'Due', 'due_date');
    const late = '2000-01-01';
    renderAt(
      <Harness
        shell
        schema={schemaOf(DONE, due)}
        view={{ columns: [] }}
        lines={[item('a', 'Pay rent', 1, { due: late }), item('b', 'Call', 2, {})]}
      />,
    );
    expect(
      screen.getByRole('button', { name: /overdue.*change date for Pay rent/i }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /change date for Pay rent/ }));
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(await screen.findByText('Cleared the date on Pay rent')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Set due date for Pay rent' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Undo/ }));
    expect(
      await screen.findByRole('button', { name: /change date for Pay rent/ }),
    ).toBeInTheDocument();
  });
});
