import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createNixClient } from '@nix/api-client';
import { UndoProvider } from '@nix/ui';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ContainerViewsSchema } from '@nix/web-collections/core/container-model';
import { aContainer } from '@nix/web-collections/testing/container-fixture';
import { aView } from '@nix/web-collections/testing/view-fixture';
import { findViewKind } from '@nix/web-views/core/view-kinds';

import { ItemGraphView } from '../../graph/item-graph-view';
import type { ReactElement } from 'react';

/**
 * The graph view over a stubbed subtree read: it is registered, draws what Core sent, keeps a
 * dropped node where it was put, and makes and takes back links as item references.
 */
const ROOT = '11111111-1111-4111-8111-111111111111';
const A = '22222222-2222-4222-8222-222222222222';
const B = '33333333-3333-4333-8333-333333333333';
const C = '44444444-4444-4444-8444-444444444444';
const REFERENCE = '55555555-5555-4555-8555-555555555555';
const NEW = '66666666-6666-4666-8666-666666666666';

const query = vi.hoisted(() => vi.fn());
const execute = vi.hoisted(() => vi.fn());
const client = vi.hoisted((): { current: unknown } => ({ current: null }));
const cache = createNixClient({
  baseUrl: 'http://localhost',
  tokens: {
    getAccessToken: () => Promise.resolve(null),
    refreshAccessToken: () => Promise.resolve(null),
  },
}).cache;

vi.mock('@nix/web-platform/api/api-client-provider', () => ({
  useApiClient: () => (client.current ??= { query, execute, cache }),
}));

function node(id: string, title: string, parentId: string | null = ROOT): Record<string, unknown> {
  return {
    id,
    parentId,
    type: 'note',
    title,
    createdAt: '2026-12-01T10:00:00Z',
    lastModifiedAt: '2026-12-02T10:00:00Z',
  };
}

// A parsed response, with `kind` and `referenceId` on its links as Core sends them.
function graphOf(links: unknown[] = [], neighbourIds: string[] = []): unknown {
  return {
    itemId: ROOT,
    workspaceId: '99999999-9999-4999-8999-999999999999',
    nodes: [node(ROOT, 'Project', null), node(A, 'Alpha'), node(B, 'Bravo'), node(C, 'Charlie')],
    links,
    neighbourIds,
    nodeLimit: 2000,
    linkLimit: 4000,
    nodesTruncated: false,
    linksTruncated: false,
  };
}

const view = aView({ id: 'graph-1', kind: 'graph', name: 'Graph' });
const setViews = vi.fn();

const create = vi.fn();

function renderGraph(): ReturnType<typeof render> {
  const container = aContainer({
    itemId: ROOT,
    views: ContainerViewsSchema.parse({ views: [view], default: view.id, unrenderable: [] }),
    setViews,
    create,
  });
  return render(
    <UndoProvider>
      <ItemGraphView container={container} view={view} onOpen={vi.fn()} />
    </UndoProvider>,
  );
}

function discOf(container: HTMLElement, id: string): Element {
  const disc = container.querySelector(`[data-graph-node="${id}"]`);
  if (disc === null) throw new Error('The graph node is missing.');
  return disc;
}

beforeEach(() => {
  query.mockReset();
  execute.mockReset();
  setViews.mockReset();
  setViews.mockResolvedValue(null);
  create.mockReset();
  create.mockImplementation((_title: string, _props: unknown, onCreated?: (id: string) => void) => {
    onCreated?.(NEW);
    return Promise.resolve(null);
  });
  query.mockResolvedValue(graphOf());
  execute.mockResolvedValue({ id: REFERENCE, targetItemId: B });
});

describe('the graph view', () => {
  it('is a registered kind that draws the nodes of the subtree read', async () => {
    expect(findViewKind('graph')).not.toBeNull();
    renderGraph();

    expect(await screen.findByRole('button', { name: /Alpha/ })).toBeInTheDocument();
    expect(query.mock.calls.map((call) => (call[0] as { path: string }).path)).toContain(
      `/api/v1/items/${ROOT}/graph`,
    );
  });

  it('saves a dropped node into the view once, after the drag ends', async () => {
    const { container } = renderGraph();
    await screen.findByRole('button', { name: /Alpha/ });
    const disc = discOf(container, A);

    fireEvent.pointerDown(disc, { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(disc, { pointerId: 1, clientX: 160, clientY: 140 });
    fireEvent.pointerMove(disc, { pointerId: 1, clientX: 200, clientY: 180 });
    fireEvent.pointerUp(disc, { pointerId: 1, clientX: 200, clientY: 180 });

    await waitFor(() => {
      expect(setViews).toHaveBeenCalledTimes(1);
    });
    const saved = setViews.mock.calls[0]?.[0] as { graph: { positions: { itemId: string }[] } }[];
    expect(saved[0]?.graph.positions.map((p) => p.itemId)).toEqual([A]);
  });

  it('builds a later pin on the views as last saved, keeping a setting changed in between', async () => {
    const dragNode = (container: HTMLElement, id: string): void => {
      const disc = discOf(container, id);
      fireEvent.pointerDown(disc, { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
      fireEvent.pointerMove(disc, { pointerId: 1, clientX: 200, clientY: 180 });
      fireEvent.pointerUp(disc, { pointerId: 1, clientX: 200, clientY: 180 });
    };
    const withViews = (saved: unknown): ReactElement => (
      <UndoProvider>
        <ItemGraphView
          container={aContainer({
            itemId: ROOT,
            views: ContainerViewsSchema.parse({ views: saved, default: view.id, unrenderable: [] }),
            setViews,
          })}
          view={view}
          onOpen={vi.fn()}
        />
      </UndoProvider>
    );
    const { container, rerender } = render(withViews([view]));
    await screen.findByRole('button', { name: /Alpha/ });

    dragNode(container, A);
    await waitFor(() => {
      expect(setViews).toHaveBeenCalledTimes(1);
    });

    // The container now holds what was saved, and the person has since changed the depth.
    const afterPin = (setViews.mock.calls[0]?.[0] as unknown[])[0] as Record<string, unknown>;
    rerender(withViews([{ ...afterPin, graph: { ...(afterPin.graph as object), depth: 5 } }]));
    dragNode(container, B);
    await waitFor(() => {
      expect(setViews).toHaveBeenCalledTimes(2);
    });

    const saved = (setViews.mock.calls[1]?.[0] as { graph: Record<string, unknown> }[])[0]?.graph;
    expect(saved?.depth).toBe(5);
    expect((saved?.positions as { itemId: string }[]).map((p) => p.itemId).sort()).toEqual(
      [A, B].sort(),
    );
  });

  it('distinguishes a private layout when the member cannot edit the views', async () => {
    setViews.mockImplementation((_views: unknown, _default: unknown, denied: () => void) => {
      denied();
      return Promise.resolve('You cannot change these views.');
    });
    const { container } = renderGraph();
    await screen.findByRole('button', { name: /Alpha/ });
    const disc = discOf(container, A);

    fireEvent.pointerDown(disc, { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(disc, { pointerId: 1, clientX: 200, clientY: 180 });
    fireEvent.pointerUp(disc, { pointerId: 1, clientX: 200, clientY: 180 });

    await waitFor(() => {
      expect(setViews).toHaveBeenCalled();
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'only visible here. You cannot change',
    );
    expect(screen.queryByRole('button', { name: 'Retry saving layout' })).not.toBeInTheDocument();
  });

  it('retries the same local pin after a temporary save failure', async () => {
    setViews.mockResolvedValueOnce('Try again.');
    const { container } = renderGraph();
    await screen.findByRole('button', { name: /Alpha/ });
    const disc = discOf(container, A);
    fireEvent.pointerDown(disc, { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(disc, { pointerId: 1, clientX: 200, clientY: 180 });
    fireEvent.pointerUp(disc, { pointerId: 1, clientX: 200, clientY: 180 });
    expect(screen.getByText('Saving graph layout…')).toBeVisible();
    expect(await screen.findByRole('alert')).toHaveTextContent('only visible here. Try again.');
    await userEvent.click(screen.getByRole('button', { name: 'Retry saving layout' }));
    expect(setViews).toHaveBeenCalledTimes(2);
    expect(setViews.mock.calls[1]?.[0]).toEqual(setViews.mock.calls[0]?.[0]);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('links two items as an item reference, and undo takes it back', async () => {
    const { container } = renderGraph();
    await screen.findByRole('button', { name: /Alpha/ });
    const press = { button: 0, pointerId: 1, clientX: 100, clientY: 100 };
    fireEvent.pointerDown(discOf(container, A), press);
    fireEvent.pointerUp(discOf(container, A), press);

    await userEvent.selectOptions(await screen.findByLabelText('Link to'), B);

    await waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(1);
    });
    expect(execute.mock.calls[0]?.[0]).toMatchObject({
      method: 'POST',
      path: `/api/v1/items/${A}/references`,
      body: { targetItemId: B },
    });

    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    await waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(2);
    });
    expect(execute.mock.calls[1]?.[0]).toMatchObject({
      method: 'DELETE',
      path: `/api/v1/items/${A}/references/${REFERENCE}`,
    });
  });

  it('offers Remove link on an item reference and not on a link in a note', async () => {
    query.mockResolvedValue(
      graphOf([
        { sourceId: A, targetId: B, occurrences: 1, kind: 'link', referenceId: null },
        { sourceId: A, targetId: C, occurrences: 1, kind: 'reference', referenceId: REFERENCE },
      ]),
    );
    const { container } = renderGraph();
    await screen.findAllByRole('button', { name: /Alpha/ });
    const press = { button: 0, pointerId: 1, clientX: 100, clientY: 100 };
    fireEvent.pointerDown(discOf(container, A), press);
    fireEvent.pointerUp(discOf(container, A), press);

    const picks = [...container.querySelectorAll('path.cursor-pointer')];
    expect(picks).toHaveLength(2);

    const seen: Record<string, boolean> = {};
    for (const pick of picks) {
      fireEvent.click(pick);
      const bar = screen.getByRole('region', { name: 'Selected link' });
      const target = bar.textContent.includes('Bravo') ? 'Bravo' : 'Charlie';
      seen[target] = screen.queryByRole('button', { name: 'Remove link' }) !== null;
      if (target === 'Bravo') {
        expect(bar).toHaveTextContent("This link is in the note's text.");
        expect(screen.getByRole('button', { name: 'Open Alpha' })).toBeInTheDocument();
      }
    }
    expect(seen).toEqual({ Bravo: false, Charlie: true });

    fireEvent.click(screen.getByRole('button', { name: 'Remove link' }));
    await waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(1);
    });
    expect(execute.mock.calls[0]?.[0]).toMatchObject({
      method: 'DELETE',
      path: `/api/v1/items/${A}/references/${REFERENCE}`,
    });
  });

  describe('adding a note', () => {
    const savedPins = (): { itemId: string }[] => {
      const saved = setViews.mock.calls.at(-1)?.[0] as {
        graph: { positions: { itemId: string }[] };
      }[];
      return saved[0]?.graph.positions ?? [];
    };
    const canvas = (root: HTMLElement): Element => {
      const svg = root.querySelector('svg.cursor-grab');
      if (svg === null) throw new Error('The canvas is missing.');
      return svg;
    };

    it('makes a pinned note from the Add note button and asks for its name', async () => {
      renderGraph();
      await userEvent.click(await screen.findByRole('button', { name: 'Add note' }));

      expect(create).toHaveBeenCalledTimes(1);
      expect(create.mock.calls[0]?.[0]).toBe('Untitled');
      const field = await screen.findByRole('textbox', { name: 'Note name' });
      expect(field).toHaveFocus();
      await waitFor(() => {
        expect(setViews).toHaveBeenCalled();
      });
      expect(savedPins().map((p) => p.itemId)).toEqual([NEW]);

      await userEvent.type(field, ' plan{Enter}');
      await waitFor(() => {
        expect(execute).toHaveBeenCalledTimes(1);
      });
      expect(execute.mock.calls[0]?.[0]).toMatchObject({
        method: 'PATCH',
        path: `/api/v1/items/${NEW}`,
        body: { title: 'Untitled plan' },
      });
    });

    it('makes a note where empty canvas is double-clicked, and not on a node', async () => {
      const { container } = renderGraph();
      await screen.findByRole('button', { name: /Alpha/ });

      fireEvent.doubleClick(discOf(container, A));
      expect(create).not.toHaveBeenCalled();

      fireEvent.doubleClick(canvas(container), {
        clientX: 300,
        clientY: 200,
      });
      await waitFor(() => {
        expect(create).toHaveBeenCalledTimes(1);
      });
    });

    it('links a new note when a link is dragged out to empty space, and one undo takes both back', async () => {
      const { container } = renderGraph();
      await screen.findByRole('button', { name: /Alpha/ });
      const handle = discOf(container, A).closest('g')?.querySelector('g.cursor-crosshair');
      if (!handle) throw new Error('The link handle is missing.');

      fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
      fireEvent.pointerMove(handle, { pointerId: 1, clientX: 5000, clientY: 5000 });
      fireEvent.pointerUp(handle, { pointerId: 1, clientX: 5000, clientY: 5000 });

      await waitFor(() => {
        expect(execute).toHaveBeenCalledTimes(1);
      });
      expect(create).toHaveBeenCalledTimes(1);
      expect(execute.mock.calls[0]?.[0]).toMatchObject({
        method: 'POST',
        path: `/api/v1/items/${A}/references`,
        body: { targetItemId: NEW },
      });

      fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
      await waitFor(() => {
        expect(execute).toHaveBeenCalledTimes(3);
      });
      expect(execute.mock.calls[1]?.[0]).toMatchObject({
        method: 'DELETE',
        path: `/api/v1/items/${A}/references/${REFERENCE}`,
      });
      expect(execute.mock.calls[2]?.[0]).toMatchObject({ method: 'DELETE' });
    });

    it('offers Add linked note on a selected node', async () => {
      const { container } = renderGraph();
      await screen.findByRole('button', { name: /Alpha/ });
      const press = { button: 0, pointerId: 1, clientX: 100, clientY: 100 };
      fireEvent.pointerDown(discOf(container, A), press);
      fireEvent.pointerUp(discOf(container, A), press);

      await userEvent.click(await screen.findByRole('button', { name: 'Add linked note' }));
      await waitFor(() => {
        expect(execute).toHaveBeenCalledTimes(1);
      });
      expect(execute.mock.calls[0]?.[0]).toMatchObject({ path: `/api/v1/items/${A}/references` });
    });

    it('offers nothing when the item takes no children', async () => {
      query.mockImplementation((endpoint: { path: string }) =>
        Promise.resolve(
          endpoint.path === `/api/v1/items/${ROOT}` ? { noChildren: true } : graphOf(),
        ),
      );
      const { container } = renderGraph();
      await screen.findByRole('button', { name: /Alpha/ });

      expect(screen.queryByRole('button', { name: 'Add note' })).not.toBeInTheDocument();
      fireEvent.doubleClick(canvas(container));
      expect(create).not.toHaveBeenCalled();
    });
  });
});

describe('the graph view, enriched', () => {
  const press = { button: 0, pointerId: 1, clientX: 100, clientY: 100 };
  const select = (container: HTMLElement, id: string): void => {
    fireEvent.pointerDown(discOf(container, id), press);
    fireEvent.pointerUp(discOf(container, id), press);
  };
  const renderWith = (graph: Record<string, unknown>): ReturnType<typeof render> => {
    const shown = { ...view, graph };
    return render(
      <UndoProvider>
        <ItemGraphView
          container={aContainer({
            itemId: ROOT,
            views: ContainerViewsSchema.parse({
              views: [shown],
              default: view.id,
              unrenderable: [],
            }),
            setViews,
          })}
          view={shown}
          onOpen={vi.fn()}
        />
      </UndoProvider>,
    );
  };
  const lastGraph = (): Record<string, unknown> =>
    (setViews.mock.calls.at(-1)?.[0] as { graph: Record<string, unknown> }[])[0]?.graph ?? {};

  it('changes the depth from a bar above the drawing, saves it, and undo restores it', async () => {
    renderGraph();
    await screen.findByRole('button', { name: /Alpha/ });
    expect(screen.getByRole('status', { name: '' })).toHaveTextContent('3 items shown');

    await userEvent.selectOptions(screen.getByLabelText('Depth'), '2');
    expect(lastGraph().depth).toBe(2);

    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    await waitFor(() => {
      expect(setViews).toHaveBeenCalledTimes(2);
    });
    expect(lastGraph().depth).toBeNull();
  });

  it('says a kind filter hides everything, and clears it', async () => {
    renderWith({ types: ['canvas'] });

    expect(await screen.findByText('The kind filter hides every item')).toBeInTheDocument();
    expect(screen.queryByText('Nothing in here to graph yet')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show all kinds' }));
    expect(lastGraph().types).toBeNull();
  });

  it('lists what the selected item links to and is linked from, jumps, and removes a reference', async () => {
    query.mockResolvedValue(
      graphOf([
        { sourceId: A, targetId: B, occurrences: 1, kind: 'reference', referenceId: REFERENCE },
        { sourceId: C, targetId: A, occurrences: 1, kind: 'link', referenceId: null },
      ]),
    );
    const { container } = renderGraph();
    await screen.findAllByRole('button', { name: /Alpha/ });
    select(container, A);

    const to = await screen.findByRole('group', { name: 'Links to' });
    const from = screen.getByRole('group', { name: 'Linked from' });
    expect(to).toHaveTextContent('Bravo');
    expect(from).toHaveTextContent('Charlie');
    expect(from).toHaveTextContent('in text');
    expect(within(from).queryByRole('button', { name: /^Remove/ })).not.toBeInTheDocument();

    await userEvent.click(within(from).getByRole('button', { name: 'Charlie' }));
    expect(screen.getByRole('region', { name: 'Selected item' })).toHaveTextContent('Charlie');

    select(container, A);
    await userEvent.click(screen.getByRole('button', { name: 'Remove link to Bravo' }));
    await waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(1);
    });
    expect(execute.mock.calls[0]?.[0]).toMatchObject({
      method: 'DELETE',
      path: `/api/v1/items/${A}/references/${REFERENCE}`,
    });
  });

  it('tints items by kind and the legend uses the same swatch', async () => {
    const { container } = renderGraph();
    await screen.findByRole('button', { name: /Alpha/ });

    const tinted = container.querySelectorAll('circle.fill-series-1\\/30');
    expect(tinted.length).toBeGreaterThan(3); // the discs and the legend's note swatch
  });

  it('marks pinned items, counts them, and Reset layout clears them with an undo', async () => {
    renderWith({ positions: [{ itemId: A, x: 10, y: 20 }] });
    await screen.findByRole('button', { name: /Alpha/ });

    expect(document.querySelectorAll('[data-pinned-mark]')).toHaveLength(1);
    expect(screen.getByText('1 pinned')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Reset layout' }));
    await waitFor(() => {
      expect(setViews).toHaveBeenCalled();
    });
    expect(lastGraph().positions).toBeNull();
    expect(document.querySelectorAll('[data-pinned-mark]')).toHaveLength(0);

    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    await waitFor(() => {
      expect(document.querySelectorAll('[data-pinned-mark]')).toHaveLength(1);
    });
  });

  it('takes back a drag pin with undo', async () => {
    const { container } = renderGraph();
    await screen.findByRole('button', { name: /Alpha/ });
    const disc = discOf(container, A);
    fireEvent.pointerDown(disc, press);
    fireEvent.pointerMove(disc, { pointerId: 1, clientX: 200, clientY: 180 });
    fireEvent.pointerUp(disc, { pointerId: 1, clientX: 200, clientY: 180 });
    await waitFor(() => {
      expect(document.querySelectorAll('[data-pinned-mark]')).toHaveLength(1);
    });

    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    await waitFor(() => {
      expect(document.querySelectorAll('[data-pinned-mark]')).toHaveLength(0);
    });
  });
});
