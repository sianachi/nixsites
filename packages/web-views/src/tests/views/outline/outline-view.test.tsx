import { NixApiError } from '@nix/api-client';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { UndoProvider, useUndo } from '@nix/ui';
import { renderAt } from '@nix/web-editor/testing/render-with-router';
import { aView } from '@nix/web-collections/testing/view-fixture';
import { aContainer } from '@nix/web-collections/testing/container-fixture';
import type { Item } from '@nix/web-collections/core/container-model';
import { OutlineTree } from '../../../outline/outline-view';
import type { OutlineSource } from '../../../outline/outline-source';
import { ItemSelectionContext } from '@nix/web-collections/core/item-selection-context';
import { SelectionBar } from '../../../core/selection-bar';
import { useItemSelection } from '@nix/web-collections/core/use-item-selection';
import { capabilitiesOf } from '@nix/web-collections/core/view-capabilities';

/**
 * The outline, driven from the keyboard over an in-memory tree. The fake source keeps every item's
 * parent and sibling order the way Core does, so a move the outline asks for is visible in the
 * next read exactly as it would be against the server.
 */

const ROOT = 'root';

interface Node {
  id: string;
  title: string;
  parentId: string;
  seq: number;
  noChildren?: boolean;
  properties?: Record<string, unknown>;
}

function toItem(node: Node, all: readonly Node[]): Item {
  return {
    id: node.id,
    workspaceId: 'workspace-1',
    parentId: node.parentId,
    type: 'note',
    title: node.title,
    hasChildren: all.some((candidate) => candidate.parentId === node.id),
    seq: node.seq,
    lifecycleState: 'active',
    properties: node.properties ?? {},
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    noChildren: node.noChildren ?? false,
  };
}

function initialTree(): Node[] {
  return [
    { id: 'a', title: 'Alpha', parentId: ROOT, seq: 1 },
    { id: 'b', title: 'Bravo', parentId: ROOT, seq: 2 },
    { id: 'b1', title: 'Bravo one', parentId: 'b', seq: 1 },
    { id: 'c', title: 'Charlie', parentId: ROOT, seq: 3, noChildren: true },
    { id: 'd', title: 'Delta', parentId: ROOT, seq: 4 },
  ];
}

interface HarnessOptions {
  readonly refuseMove?: Error;
  readonly lockedIds?: readonly string[];
  readonly onOpen?: (itemId: string) => void;
  readonly truncated?: boolean;
  readonly selecting?: boolean;
  readonly completion?: boolean;
  readonly extraNodes?: readonly Node[];
  readonly onMove?: (itemId: string, parentId: string | null, afterId: string | null) => void;
}

function Harness(options: HarnessOptions): ReactNode {
  const [nodes, setNodes] = useState<Node[]>(() => [
    ...initialTree(),
    ...(options.extraNodes ?? []),
  ]);
  const selection = useItemSelection();
  const [shown, setShown] = useState<readonly string[]>([]);
  // The source reads the latest tree between renders, as Core would, so it is held in a ref.
  const latest = useRef(nodes);

  const childrenOf = (parentId: string | null, all: readonly Node[]): Item[] =>
    all
      .filter((node) => node.parentId === parentId)
      .sort((left, right) => left.seq - right.seq)
      .map((node) => toItem(node, all));

  const commit = (next: Node[]): void => {
    latest.current = next;
    setNodes(next);
  };

  const source: OutlineSource = {
    list: (parentId) => {
      if (parentId !== null && (options.lockedIds ?? []).includes(parentId)) {
        return Promise.reject(
          new NixApiError({ kind: 'http', code: 'items.locked', status: 423, message: 'Locked' }),
        );
      }
      return Promise.resolve(childrenOf(parentId, latest.current));
    },
    create: (parentId, title) => {
      const siblings = latest.current.filter((node) => node.parentId === parentId);
      const node: Node = {
        id: `new-${title}`,
        title,
        parentId: parentId ?? ROOT,
        seq: Math.max(0, ...siblings.map((entry) => entry.seq)) + 1,
      };
      commit([...latest.current, node]);
      return Promise.resolve(toItem(node, latest.current));
    },
    rename: (itemId, _parent, title) => {
      commit(latest.current.map((node) => (node.id === itemId ? { ...node, title } : node)));
      return Promise.resolve();
    },
    setProperties: (itemId, _parent, properties) => {
      commit(
        latest.current.map((node) =>
          node.id === itemId
            ? { ...node, properties: { ...node.properties, ...properties } }
            : node,
        ),
      );
      return Promise.resolve();
    },
    trash: (itemId) => {
      commit(latest.current.filter((node) => node.id !== itemId && node.parentId !== itemId));
      return Promise.resolve();
    },
    move: (itemId, _from, parentId, afterId) => {
      options.onMove?.(itemId, parentId, afterId);
      if (options.refuseMove !== undefined) return Promise.reject(options.refuseMove);
      const siblings = latest.current
        .filter((node) => node.parentId === parentId && node.id !== itemId)
        .sort((left, right) => left.seq - right.seq);
      const at = afterId === null ? 0 : siblings.findIndex((node) => node.id === afterId) + 1;
      const order = [
        ...siblings.slice(0, at).map((node) => node.id),
        itemId,
        ...siblings.slice(at).map((node) => node.id),
      ];
      commit(
        latest.current.map((node) => {
          const index = order.indexOf(node.id);
          return index === -1 ? node : { ...node, parentId: parentId ?? ROOT, seq: index + 1 };
        }),
      );
      return Promise.resolve();
    },
  };

  const container = aContainer({
    itemId: ROOT,
    children: childrenOf(ROOT, nodes),
    truncated: options.truncated ?? false,
    schema: options.completion
      ? {
          properties: [
            { key: 'done', label: 'Done', type: 'completion', options: [], required: false },
          ],
          declared: [],
          inherit: false,
        }
      : null,
    reload: () => Promise.resolve(),
  });

  const tree = (
    <OutlineTree
      container={container}
      view={aView({ kind: 'outline', name: 'Plan' })}
      onOpen={options.onOpen ?? vi.fn()}
      source={source}
    />
  );
  if (!options.selecting) return tree;
  return (
    <ItemSelectionContext
      value={{
        selected: selection.selected,
        toggle: selection.toggle,
        capabilities: capabilitiesOf('outline'),
        shown,
        show: setShown,
      }}
    >
      {tree}
      <SelectionBar count={selection.selected.size} onClear={selection.clear} />
    </ItemSelectionContext>
  );
}

/** Each row's title: its first text, before any note or lock the row also carries. */
function treeTitles(): string[] {
  return (
    screen
      .getAllByRole('treeitem')
      .map((row) => row.querySelector('span.flex-1')?.textContent ?? '')
      // The new-item row is a tree item too, and has no title yet.
      .filter((title) => title.length > 0)
  );
}

/**
 * A row by its title. A row's name also carries a note or ", locked" after the title, so the name
 * is matched from the start up to whatever follows a title rather than as the whole.
 */
function row(title: string): HTMLElement {
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return screen.getByRole('treeitem', { name: new RegExp(`^${escaped}(?:$|\\s*,| [A-Z"])`, 'u') });
}

function UndoButton(): ReactNode {
  const undo = useUndo();
  return (
    <button
      type="button"
      onClick={() => {
        void undo.undoLatest();
      }}
    >
      Undo it
    </button>
  );
}

describe('OutlineTree', () => {
  // Open branches and the zoom are kept per device, so each test starts from nothing kept.
  beforeEach(() => {
    localStorage.clear();
  });

  it('selects a tree row from its checkbox and shows the shared tray', async () => {
    const user = userEvent.setup();
    renderAt(<Harness selecting />);

    await user.click(screen.getByRole('checkbox', { name: 'Select Alpha' }));
    expect(screen.getByRole('toolbar', { name: 'Selected items' })).toHaveTextContent('1 selected');
    await user.keyboard(' ');
    expect(screen.getByRole('checkbox', { name: 'Select Alpha' })).not.toBeChecked();
  });

  it('opens and moves the row whose context menu was requested', async () => {
    const onOpen = vi.fn();
    const onMove = vi.fn();
    const user = userEvent.setup();
    renderAt(<Harness onOpen={onOpen} onMove={onMove} />);

    row('Alpha').focus();
    fireEvent.contextMenu(row('Bravo'), { clientX: 10, clientY: 10 });
    await user.click(screen.getByRole('menuitem', { name: 'Open' }));
    expect(onOpen).toHaveBeenCalledWith('b');

    fireEvent.contextMenu(row('Bravo'), { clientX: 10, clientY: 10 });
    await user.click(screen.getByRole('menuitem', { name: 'Move up' }));
    await waitFor(() => {
      expect(onMove).toHaveBeenCalledWith('b', ROOT, null);
    });
    expect(treeTitles()).toEqual(['Bravo', 'Alpha', 'Charlie', 'Delta']);
  });

  it('adds a sibling from the keyboard context menu', async () => {
    const user = userEvent.setup();
    renderAt(<Harness />);
    row('Bravo').focus();
    fireEvent.keyDown(row('Bravo'), { key: 'F10', shiftKey: true });

    await user.click(screen.getByRole('menuitem', { name: 'Add item below' }));
    await user.type(screen.getByRole('textbox', { name: 'New item' }), 'New sibling{Enter}');
    await waitFor(() => {
      expect(treeTitles()).toEqual(['Alpha', 'Bravo', 'New sibling', 'Charlie', 'Delta']);
    });
  });

  it('renames a row in place with F2 and from the toolbar, and Escape drops the edit', async () => {
    const user = userEvent.setup();
    renderAt(<Harness />);

    row('Alpha').focus();
    await user.keyboard('{F2}');
    await user.keyboard('{Control>}a{/Control}Apex{Enter}');
    await waitFor(() => {
      expect(treeTitles()).toEqual(['Apex', 'Bravo', 'Charlie', 'Delta']);
    });

    await user.click(row('Charlie'));
    await user.click(screen.getByRole('button', { name: 'Rename "Charlie"' }));
    await user.keyboard('Nope{Escape}');
    expect(treeTitles()).toEqual(['Apex', 'Bravo', 'Charlie', 'Delta']);
    expect(row('Charlie')).toHaveFocus();
  });

  it('moves focus with Up and Down and opens a row lazily with Right', async () => {
    const user = userEvent.setup();
    renderAt(<Harness />);

    row('Alpha').focus();
    await user.keyboard('{ArrowDown}');
    expect(row('Bravo')).toHaveFocus();

    await user.keyboard('{ArrowRight}');
    expect(await screen.findByRole('treeitem', { name: /^Bravo one/u })).toHaveAttribute(
      'aria-level',
      '2',
    );
    expect(row('Bravo')).toHaveAttribute('aria-expanded', 'true');

    await user.keyboard('{ArrowLeft}');
    expect(screen.queryByRole('treeitem', { name: /^Bravo one/u })).not.toBeInTheDocument();
  });

  it('indents with Tab under the row above, after its last child', async () => {
    const user = userEvent.setup();
    const onMove = vi.fn();
    renderAt(<Harness onMove={onMove} />);

    row('Charlie').focus();
    await user.keyboard('{ArrowDown}');
    // Delta is below Charlie, which accepts no children: refused before any request.
    await user.keyboard('{Tab}');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '"Charlie" does not accept new children.',
    );
    expect(onMove).not.toHaveBeenCalled();

    row('Charlie').focus();
    await user.keyboard('{Tab}');
    await waitFor(() => {
      expect(onMove).toHaveBeenCalledWith('c', 'b', 'b1');
    });
    expect(await screen.findByRole('treeitem', { name: /^Charlie/u })).toHaveAttribute(
      'aria-level',
      '2',
    );
  });

  it('outdents with Shift+Tab to after its parent', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const user = userEvent.setup();
    const onMove = vi.fn();
    renderAt(<Harness onMove={onMove} />);

    row('Bravo').focus();
    await user.keyboard('{ArrowRight}');
    const child = await screen.findByRole('treeitem', { name: /^Bravo one/u });
    child.focus();
    await user.keyboard('{Shift>}{Tab}{/Shift}');

    await waitFor(() => {
      expect(onMove).toHaveBeenCalledWith('b1', ROOT, 'b');
    });
    await waitFor(() => {
      expect(treeTitles()).toEqual(['Alpha', 'Bravo', 'Bravo one', 'Charlie', 'Delta']);
    });
    expect(row('Bravo one')).toHaveAttribute('aria-level', '1');
    expect(
      errors.mock.calls.map(([message]: readonly unknown[]) =>
        typeof message === 'string' ? message : '',
      ),
    ).not.toContain(expect.stringContaining('same key'));
  });

  it('reorders with Ctrl+Up and Ctrl+Down', async () => {
    const user = userEvent.setup();
    const onMove = vi.fn();
    renderAt(<Harness onMove={onMove} />);

    row('Delta').focus();
    await user.keyboard('{Control>}{ArrowUp}{/Control}');
    await waitFor(() => {
      expect(treeTitles()).toEqual(['Alpha', 'Bravo', 'Delta', 'Charlie']);
    });
    expect(onMove).toHaveBeenLastCalledWith('d', ROOT, 'b');

    row('Alpha').focus();
    await user.keyboard('{Control>}{ArrowDown}{/Control}');
    await waitFor(() => {
      expect(treeTitles()).toEqual(['Bravo', 'Alpha', 'Delta', 'Charlie']);
    });
  });

  it('adds a sibling with Enter and keeps the field open for the next one', async () => {
    const user = userEvent.setup();
    renderAt(<Harness />);

    row('Alpha').focus();
    await user.keyboard('{Enter}');
    const field = screen.getByRole('textbox', { name: 'New item' });
    expect(field).toHaveFocus();
    await user.type(field, 'Alpha two{Enter}');

    await waitFor(() => {
      expect(treeTitles()).toEqual(['Alpha', 'Alpha two', 'Bravo', 'Charlie', 'Delta']);
    });
    expect(screen.getByRole('textbox', { name: 'New item' })).toHaveFocus();
  });

  it('says why under the row when a move is refused, and moves nothing', async () => {
    const user = userEvent.setup();
    renderAt(
      <Harness
        refuseMove={
          new NixApiError({ kind: 'http', code: 'items.locked', status: 423, message: 'Locked' })
        }
      />,
    );

    row('Bravo').focus();
    await user.keyboard('{Tab}');

    expect(await screen.findByRole('alert')).toHaveTextContent('Unlock the locked item first.');
    expect(treeTitles()).toEqual(['Alpha', 'Bravo', 'Charlie', 'Delta']);
  });

  it('says a locked branch is locked instead of opening it empty', async () => {
    const user = userEvent.setup();
    renderAt(<Harness lockedIds={['b']} />);

    row('Bravo').focus();
    await act(async () => {
      await user.keyboard('{ArrowRight}');
    });

    expect(await screen.findByRole('alert')).toHaveTextContent('This is locked.');
    expect(row('Bravo')).toHaveAttribute('aria-expanded', 'false');
  });

  it('lets Tab leave the tree after Escape', async () => {
    const user = userEvent.setup();
    const onMove = vi.fn();
    renderAt(<Harness onMove={onMove} />);

    row('Bravo').focus();
    await user.keyboard('{Escape}{Tab}');

    expect(onMove).not.toHaveBeenCalled();
    expect(row('Bravo')).not.toHaveFocus();
  });

  it('opens the chosen row from the toolbar, for a pointer or a phone', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    renderAt(<Harness onOpen={onOpen} />);

    await user.click(row('Charlie'));
    expect(onOpen).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Open' }));

    expect(onOpen).toHaveBeenCalledWith('c');
  });

  it('accepts the sidebar tree bindings: Alt+Right indents and Alt+Enter opens', async () => {
    const user = userEvent.setup();
    const onMove = vi.fn();
    const onOpen = vi.fn();
    renderAt(<Harness onMove={onMove} onOpen={onOpen} />);

    row('Bravo').focus();
    await user.keyboard('{Alt>}{ArrowRight}{/Alt}');
    await waitFor(() => {
      expect(onMove).toHaveBeenCalledWith('b', 'a', null);
    });

    row('Alpha').focus();
    await user.keyboard('{Alt>}{Enter}{/Alt}');
    expect(onOpen).toHaveBeenCalledWith('a');
  });

  it('keeps a made item made when placing it is refused, without offering its name again', async () => {
    const user = userEvent.setup();
    renderAt(
      <Harness
        refuseMove={
          new NixApiError({ kind: 'http', code: 'items.locked', status: 423, message: 'Locked' })
        }
      />,
    );

    row('Alpha').focus();
    await user.keyboard('{Enter}');
    const field = screen.getByRole('textbox', { name: 'New item' });
    await user.type(field, 'Alpha two{Enter}');

    expect(await screen.findByRole('alert')).toHaveTextContent('Added at the end instead');
    expect(screen.getByRole('textbox', { name: 'New item' })).toHaveValue('');
    expect(treeTitles()).toContain('Alpha two');
  });

  it('does not open the row above when an indent is refused', async () => {
    const user = userEvent.setup();
    renderAt(
      <Harness
        refuseMove={
          new NixApiError({ kind: 'http', code: 'items.locked', status: 423, message: 'Locked' })
        }
      />,
    );

    row('Charlie').focus();
    await user.keyboard('{Tab}');

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(row('Bravo')).toHaveAttribute('aria-expanded', 'false');
  });

  it('says when only the first items are loaded and does not claim the top-level size', () => {
    renderAt(<Harness truncated />);

    expect(screen.getByText(/Only the first 4 items/u)).toBeInTheDocument();
    expect(row('Alpha')).toHaveAttribute('aria-setsize', '-1');
  });

  it('undoes an indent and a rename, each reversing only itself', async () => {
    const user = userEvent.setup();
    renderAt(
      <UndoProvider>
        <Harness />
        <UndoButton />
      </UndoProvider>,
    );

    row('Charlie').focus();
    await user.keyboard('{Tab}');
    await waitFor(() => {
      expect(row('Charlie')).toHaveAttribute('aria-level', '2');
    });
    row('Bravo').focus();
    await user.keyboard('{F2}');
    const field = await screen.findByRole('textbox');
    await user.clear(field);
    await user.type(field, 'Renamed{Enter}');
    await screen.findByRole('treeitem', { name: /^Renamed/u });

    await user.click(screen.getByRole('button', { name: 'Undo it' }));
    await waitFor(() => {
      expect(row('Bravo')).toBeInTheDocument();
    });
    // The indent is still in place until its own undo.
    expect(row('Charlie')).toHaveAttribute('aria-level', '2');
    await user.click(screen.getByRole('button', { name: 'Undo it' }));
    await waitFor(() => {
      expect(treeTitles()).toEqual(['Alpha', 'Bravo', 'Bravo one', 'Charlie', 'Delta']);
    });
  });

  it('tucks the next new item under the row above with the Indent button and Tab', async () => {
    const user = userEvent.setup();
    renderAt(<Harness />);

    row('Charlie').focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('textbox', { name: 'New item' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Indent next item' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('does not accept new children');
    await user.click(screen.getByRole('button', { name: 'Done adding' }));
    expect(screen.queryByRole('textbox', { name: 'New item' })).toBeNull();

    row('Bravo').focus();
    await user.keyboard('{Enter}');
    await user.type(await screen.findByRole('textbox', { name: 'New item' }), 'Sub');
    await user.keyboard('{Tab}');
    await waitFor(() => {
      expect(screen.getByRole('treeitem', { name: 'New item' })).toHaveAttribute('aria-level', '2');
    });
    expect(screen.getByRole('textbox', { name: 'New item' })).toHaveValue('Sub');
  });

  it('moves a row by dragging it below another', async () => {
    const onMove = vi.fn();
    renderAt(<Harness onMove={onMove} />);

    fireEvent.dragStart(row('Alpha'), { dataTransfer: { setData: vi.fn() } });
    fireEvent.dragOver(row('Delta'), { clientY: 9999 });
    fireEvent.drop(row('Delta'), { clientY: 9999 });
    await waitFor(() => {
      expect(onMove).toHaveBeenCalledWith('a', ROOT, 'd');
    });
  });

  it('puts the new-item field under a childless row when Tab tucks it in', async () => {
    const user = userEvent.setup();
    renderAt(<Harness />);

    row('Alpha').focus();
    await user.keyboard('{Enter}');
    await user.type(await screen.findByRole('textbox', { name: 'New item' }), 'Sub');
    await user.keyboard('{Tab}');

    await waitFor(() => {
      expect(screen.getByRole('treeitem', { name: 'New item' })).toHaveAttribute('aria-level', '2');
    });
    const order = screen.getAllByRole('treeitem').map((node) => node.getAttribute('aria-level'));
    // Alpha, then its new child's field, then Bravo: not drawn above the whole tree.
    expect(order.slice(0, 3)).toEqual(['1', '2', '1']);
  });

  it('adds a line with an undo that trashes it', async () => {
    const user = userEvent.setup();
    renderAt(
      <UndoProvider>
        <Harness />
        <UndoButton />
      </UndoProvider>,
    );

    row('Alpha').focus();
    await user.keyboard('{Enter}');
    await user.type(await screen.findByRole('textbox', { name: 'New item' }), 'Alpha two{Enter}');
    await waitFor(() => {
      expect(treeTitles()).toContain('Alpha two');
    });
    await user.click(screen.getByRole('button', { name: 'Undo it' }));
    await waitFor(() => {
      expect(treeTitles()).not.toContain('Alpha two');
    });
  });

  it('does nothing on ArrowLeft at the top level, keeping the active row', async () => {
    const user = userEvent.setup();
    renderAt(<Harness />);

    row('Bravo').focus();
    await user.keyboard('{ArrowLeft}');
    expect(row('Bravo')).toHaveFocus();
    expect(row('Bravo')).toHaveAttribute('tabindex', '0');
  });

  it('keeps open branches across a reload', async () => {
    const user = userEvent.setup();
    const first = renderAt(<Harness />);
    row('Bravo').focus();
    await user.keyboard('{ArrowRight}');
    await screen.findByRole('treeitem', { name: /^Bravo one/u });
    first.unmount();

    renderAt(<Harness />);
    expect(await screen.findByRole('treeitem', { name: /^Bravo one/u })).toBeInTheDocument();
  });

  it('zooms into a branch, shows the path and steps back out to it', async () => {
    const user = userEvent.setup();
    renderAt(<Harness />);

    await user.click(screen.getByRole('button', { name: 'Zoom into "Bravo"' }));
    await waitFor(() => {
      expect(treeTitles()).toEqual(['Bravo one']);
    });
    const path = screen.getByRole('navigation', { name: 'Zoom path' });
    expect(path).toHaveTextContent('Bravo');
    expect(row('Bravo one')).toHaveAttribute('aria-level', '1');

    await user.click(screen.getByRole('button', { name: 'Outline' }));
    await waitFor(() => {
      expect(treeTitles()).toEqual(['Alpha', 'Bravo', 'Bravo one', 'Charlie', 'Delta']);
    });
    expect(row('Bravo')).toHaveFocus();
  });

  it('zooms from the row menu and stays zoomed after a reload', async () => {
    const user = userEvent.setup();
    const first = renderAt(<Harness />);
    fireEvent.contextMenu(row('Bravo'), { clientX: 10, clientY: 10 });
    await user.click(screen.getByRole('menuitem', { name: 'Zoom in' }));
    await screen.findByRole('navigation', { name: 'Zoom path' });
    first.unmount();

    renderAt(<Harness />);
    expect(await screen.findByRole('navigation', { name: 'Zoom path' })).toBeInTheDocument();
    expect(treeTitles()).toEqual(['Bravo one']);
  });

  it('ticks a line, strikes it, shows branch progress and undoes', async () => {
    const user = userEvent.setup();
    renderAt(
      <UndoProvider>
        <Harness
          completion
          extraNodes={[{ id: 'b2', title: 'Bravo two', parentId: 'b', seq: 2 }]}
        />
        <UndoButton />
      </UndoProvider>,
    );

    await user.click(screen.getByRole('treeitem', { name: /Bravo/u }));
    await user.keyboard('{ArrowRight}');
    await screen.findByRole('treeitem', { name: /Bravo one/u });
    await user.click(screen.getByRole('checkbox', { name: 'Done: Bravo one' }));
    await waitFor(() => {
      expect(screen.getByRole('checkbox', { name: 'Done: Bravo one' })).toBeChecked();
    });
    expect(screen.getByText('Done 1 of 2 inside')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Undo it' }));
    await waitFor(() => {
      expect(screen.getByRole('checkbox', { name: 'Done: Bravo one' })).not.toBeChecked();
    });
  });

  it('expands and collapses every branch, with counts and undo', async () => {
    const user = userEvent.setup();
    renderAt(
      <UndoProvider>
        <Harness />
        <UndoButton />
      </UndoProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Expand all' }));
    await screen.findByRole('treeitem', { name: /^Bravo one/u });
    await user.click(screen.getByRole('button', { name: 'Collapse all' }));
    await waitFor(() => {
      expect(treeTitles()).toEqual(['Alpha', 'Bravo', 'Charlie', 'Delta']);
    });
    expect(screen.getByText('Contains 1 lines')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Undo it' }));
    await screen.findByRole('treeitem', { name: /^Bravo one/u });
  });

  it('finds lines with their parents, highlights and counts them', async () => {
    const user = userEvent.setup();
    renderAt(<Harness />);

    await user.click(screen.getByRole('button', { name: 'Expand all' }));
    await screen.findByRole('treeitem', { name: /^Bravo one/u });
    await user.type(screen.getByRole('searchbox', { name: 'Find in outline' }), 'one');

    await waitFor(() => {
      expect(treeTitles()).toEqual(['Bravo', 'Bravo one']);
    });
    expect(screen.getByText('1 match')).toBeInTheDocument();
    expect(document.querySelector('mark')).toHaveTextContent('one');

    await user.click(screen.getByRole('button', { name: 'Clear find' }));
    await waitFor(() => {
      expect(treeTitles()).toHaveLength(5);
    });
  });
});
