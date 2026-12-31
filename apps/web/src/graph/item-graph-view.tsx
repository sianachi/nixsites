import {
  agentRecords,
  isCanceledError,
  isNixApiError,
  itemGraph as coreItemGraph,
  items as coreItems,
  type GraphNode,
  type ItemGraph,
} from '@nix/api-client';
import { Button, Text, UndoRefusal, useUndo } from '@nix/ui';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import {
  EmptyPanel,
  ErrorPanel,
  LoadingPanel,
  PartialNotice,
} from '@nix/web-foundation/components/states/status-panels';
import { publishNotice } from '@nix/web-foundation/lib/notices';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import {
  cacheKeysOverlap,
  useCacheInvalidation,
} from '@nix/web-platform/api/use-cache-invalidation';
import { useOptionalWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { CreateItemControl } from '@nix/web-views/core/create-item-control';
import type { ViewRendererProps } from '@nix/web-views/core/view-kinds';
import type { GraphOptions } from '@nix/web-collections/core/container-model';

import { GraphScopeBar } from './graph-scope-bar';
import { GraphView } from './graph-view';

/** The most positions a view may keep (Core refuses more). */
export const MAXIMUM_PINS = 500;

/** How long after the last drag a view's pins are saved: one save for a run of drags. */
const SAVE_DELAY_MS = 600;

type Pins = ReadonlyMap<string, { readonly x: number; readonly y: number }>;

interface LayoutFailure {
  readonly reason: string;
  readonly retry: boolean;
}

interface PinLayout {
  readonly of: GraphOptions['positions'] | null;
  readonly pins: Pins;
  readonly saving: boolean;
  readonly failure: LayoutFailure | null;
}

const EMPTY_GRAPH_OPTIONS: GraphOptions = {};

function pinsOf(options: GraphOptions | null | undefined): Pins {
  return new Map((options?.positions ?? []).map((p) => [p.itemId, { x: p.x, y: p.y }]));
}

function titleOf(graph: ItemGraph, id: string): string {
  const title = graph.nodes.find((node) => node.id === id)?.title;
  return title !== undefined && title !== null && title.trim().length > 0 ? title : 'Untitled';
}

type Loaded =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly graph: ItemGraph };

/** One item's subtree graph, read again when its scope changes or an item changes. */
function useItemGraph(
  itemId: string,
  depth: number | null,
  neighbours: boolean,
): readonly [Loaded, () => void] {
  const client = useApiClient();
  const workspace = useOptionalWorkspace();
  const [state, setState] = useState<Loaded>({ status: 'loading' });
  const active = useRef<AbortController | null>(null);

  const load = useCallback((): void => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    client
      .query(
        coreItemGraph.itemGraph(itemId, {
          depth: depth ?? undefined,
          neighbours,
        }),
        { forceRefresh: true, signal: controller.signal },
      )
      .then((graph) => {
        if (active.current === controller) setState({ status: 'ready', graph });
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted || active.current !== controller || isCanceledError(reason))
          return;
        setState({
          status: 'error',
          message:
            isNixApiError(reason) && reason.code === 'items.locked'
              ? 'This item is locked. Unlock it to see its graph.'
              : 'The graph could not be loaded.',
        });
      });
  }, [client, itemId, depth, neighbours]);

  useCacheInvalidation(
    (prefix) =>
      prefix[0] === 'items' ||
      (workspace !== null &&
        cacheKeysOverlap(prefix, ['workspaces', workspace.workspaceId, 'items'])),
    load,
  );
  useEffect(() => {
    queueMicrotask(load);
    return () => {
      active.current?.abort();
    };
  }, [load]);

  return [state, load];
}

/**
 * The graph view: an item's subtree and the links between its items, drawn by the workspace
 * graph's own drawing.
 *
 * **Pins are the view's.** A node dropped in open space is pinned in `graph.positions` and saved
 * once, shortly after the last drag, through the same views write the other kinds use. Somebody who
 * may not edit the views can still arrange a local layout. A refused write stays visible until
 * another arrangement saves or the person leaves the graph.
 *
 * **Links made here are item references.** A link says whether it comes from a note's text or is
 * an item reference; Remove link is offered for references alone, and a drawn or chosen link is
 * made by adding one, after which the graph is read again.
 */
export function ItemGraphView({ container, view, onOpen }: ViewRendererProps): ReactNode {
  const itemId = container.itemId ?? '';
  const options = view.graph ?? null;
  const [loaded, reload] = useItemGraph(
    itemId,
    options?.depth == null ? null : Number(options.depth),
    options?.includeNeighbours === true,
  );
  const client = useApiClient();
  const undo = useUndo();

  // Pins: the view's saved ones, until this component has a newer picture of its own.
  const savedPositions = options?.positions ?? null;
  const [local, setLocal] = useState<PinLayout | null>(null);
  const pins =
    local !== null && (local.saving || local.failure !== null || local.of === savedPositions)
      ? local.pins
      : pinsOf(options);

  const latest = useRef({ container, view, pins });
  useEffect(() => {
    latest.current = { container, view, pins };
  });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Merges `patch` into this view's saved graph options, on the views as last saved.
  const writeGraph = useCallback(
    async (patch: Partial<GraphOptions>): Promise<LayoutFailure | null> => {
      const { container: current, view: shown } = latest.current;
      const stored = current.views?.views ?? [];
      const target = stored.find((candidate) => candidate.id === shown.id);
      if (target === undefined) return { reason: 'This view is unavailable.', retry: false };
      const graph: GraphOptions = { ...(target.graph ?? EMPTY_GRAPH_OPTIONS), ...patch };
      let retry = true;
      try {
        const refusal = await current.setViews(
          stored.map((candidate) =>
            candidate.id === shown.id ? { ...candidate, graph } : candidate,
          ),
          undefined,
          () => {
            retry = false;
          },
        );
        return refusal === null ? null : { reason: refusal, retry };
      } catch {
        return { reason: 'The graph could not be saved.', retry };
      }
    },
    [],
  );

  const saving = useRef(false);
  const queued = useRef(false);
  // An older response must neither replace a newer layout nor clear its unsaved notice.
  const save = useCallback(
    function flush(): void {
      timer.current = null;
      if (saving.current) {
        queued.current = true;
        return;
      }
      saving.current = true;
      const next = latest.current.pins;
      setLocal((draft) =>
        draft?.pins === next ? { ...draft, saving: true, failure: null } : draft,
      );
      void writeGraph({
        positions: next.size === 0 ? null : [...next].map(([id, p]) => ({ itemId: id, ...p })),
      }).then((failure) => {
        setLocal((draft) => (draft?.pins === next ? { ...draft, saving: false, failure } : draft));
        saving.current = false;
        if (queued.current) {
          queued.current = false;
          flush();
        }
      });
    },
    [writeGraph],
  );

  const setPins = (next: Pins): void => {
    setLocal({ of: savedPositions, pins: next, saving: true, failure: null });
    queued.current = false;
    latest.current = { ...latest.current, pins: next };
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(save, SAVE_DELAY_MS);
  };
  // Leaving the view with a save waiting sends it now rather than losing the arrangement.
  useEffect(
    () => () => {
      if (timer.current !== null) {
        clearTimeout(timer.current);
        save();
      }
    },
    [save],
  );

  // Read from `latest` so a pin made after an await (a note just created) builds on the newest map.
  const pin = (id: string, x: number, y: number): boolean => {
    const current = latest.current.pins;
    if (!current.has(id) && current.size >= MAXIMUM_PINS) {
      publishNotice({
        key: `graph-pins-full:${view.id}`,
        message: `This graph keeps at most ${String(MAXIMUM_PINS)} pinned items. Unpin one, or use Reset layout, to pin another.`,
      });
      return false;
    }
    setPins(new Map(current).set(id, { x: Math.round(x), y: Math.round(y) }));
    return true;
  };
  const unpin = (id: string): void => {
    const next = new Map(latest.current.pins);
    next.delete(id);
    setPins(next);
  };

  const graph = loaded.status === 'ready' ? loaded.graph : null;
  const name = (id: string): string => (graph === null ? 'item' : titleOf(graph, id));

  // Pin, unpin and reset made by the person (a drag, Unpin, Reset layout) can be taken back.
  const putBack = (id: string, before: { x: number; y: number } | undefined): void => {
    if (before === undefined) unpin(id);
    else void pin(id, before.x, before.y);
  };
  const dragPin = (id: string, x: number, y: number): void => {
    const before = latest.current.pins.get(id);
    if (!pin(id, x, y)) return;
    undo.push(`Pinned "${name(id)}"`, () => {
      putBack(id, before);
    });
  };
  const releasePin = (id: string): void => {
    const before = latest.current.pins.get(id);
    unpin(id);
    undo.push(`Unpinned "${name(id)}"`, () => {
      putBack(id, before);
    });
  };
  const resetLayout = (): void => {
    const before = latest.current.pins;
    setPins(new Map());
    undo.push('Reset the layout', () => {
      setPins(before);
    });
  };
  const changeScope = (patch: Partial<GraphOptions>): void => {
    const saved = latest.current.view.graph ?? EMPTY_GRAPH_OPTIONS;
    const before: Partial<GraphOptions> = Object.fromEntries(
      Object.keys(patch).map((key) => [key, saved[key as keyof GraphOptions] ?? null]),
    );
    void writeGraph(patch).then((failure) => {
      if (failure !== null) {
        undo.notify(failure.reason);
        return;
      }
      undo.push('Changed what the graph shows', async () => {
        const error = await writeGraph(before);
        if (error !== null) throw new UndoRefusal(error.reason);
      });
    });
  };

  // Notes made here this session. Shown at once, before the read that follows the create returns
  // them, and kept past a type filter that would hide them: a note added here must not vanish.
  const [added, setAdded] = useState<ReadonlyMap<string, GraphNode>>(new Map());
  const [renaming, setRenaming] = useState<string | null>(null);
  // Whether the item takes children (Core also refuses a locked item or a read-only member, with a reason).
  const [accepts, setAccepts] = useState(true);
  useEffect(() => {
    if (itemId === '') return;
    let current = true;
    client.query(coreItems.itemById(itemId)).then(
      (item) => {
        if (current) setAccepts(!item.noChildren);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [client, itemId]);

  const nodes = useMemo(() => {
    if (graph === null) return [];
    const types = options?.types ?? [];
    const known = new Set(graph.nodes.map((node) => node.id));
    const shown =
      types.length === 0
        ? graph.nodes
        : graph.nodes.filter((node) => types.includes(node.type) || added.has(node.id));
    return [...shown, ...[...added.values()].filter((node) => !known.has(node.id))];
  }, [graph, options?.types, added]);
  const links = useMemo(() => {
    const ids = new Set(nodes.map((node) => node.id));
    return (graph?.links ?? []).filter((l) => ids.has(l.sourceId) && ids.has(l.targetId));
  }, [graph, nodes]);
  const quietIds = useMemo(() => new Set(graph?.neighbourIds ?? []), [graph]);

  const refusal = (key: string, reason: unknown): void => {
    publishNotice({
      key,
      message: isNixApiError(reason)
        ? (reason.detail ?? 'That link could not be changed.')
        : 'That link could not be changed. Check the connection and try again.',
    });
  };

  const addLink = async (sourceId: string, targetId: string, undoable = true): Promise<void> => {
    // A text link between the pair does not make the line a reference: only a reference blocks one.
    if (
      graph === null ||
      links.some(
        (l) => l.kind === 'reference' && l.sourceId === sourceId && l.targetId === targetId,
      )
    ) {
      return;
    }
    try {
      const reference = await client.execute(
        agentRecords.addReference(sourceId, { targetItemId: targetId }),
      );
      if (undoable) {
        undo.push(`Linked "${titleOf(graph, sourceId)}" to "${titleOf(graph, targetId)}"`, () =>
          removeLink(sourceId, targetId, reference.id, false),
        );
      }
      reload();
    } catch (reason) {
      refusal(`graph-link-refused:${sourceId}:${targetId}`, reason);
    }
  };

  const removeLink = async (
    sourceId: string,
    targetId: string,
    referenceId: string,
    undoable = true,
  ): Promise<void> => {
    if (graph === null) return;
    try {
      await client.execute(agentRecords.removeReference(sourceId, referenceId));
      if (undoable) {
        undo.push(
          `Removed the link from "${titleOf(graph, sourceId)}" to "${titleOf(graph, targetId)}"`,
          () => addLink(sourceId, targetId, false),
        );
      }
      reload();
    } catch (reason) {
      refusal(`graph-link-refused:${sourceId}:${targetId}`, reason);
    }
  };

  /**
   * Makes a note as a child of the item, pinned at `at`, then asks for its name. With `fromId` it is
   * also linked from that node, and one undo takes back both. The note is made through
   * `container.create`, so locks, `no_children` and offline behaviour are the container's.
   */
  const addNote = async (at: { x: number; y: number }, fromId: string | null): Promise<void> => {
    const made: { id: string | null } = { id: null };
    const refused = await container.create('Untitled', undefined, (created) => {
      made.id = created;
      const now = new Date().toISOString();
      setAdded((current) =>
        new Map(current).set(created, {
          id: created,
          parentId: itemId,
          type: 'note',
          title: 'Untitled',
          createdAt: now,
          lastModifiedAt: now,
        }),
      );
      pin(created, at.x, at.y); // at the pin limit this says so and the layout places the note
      setRenaming(created);
    });
    if (refused !== null || made.id === null) {
      publishNotice({
        key: 'graph-note-refused',
        message: refused ?? 'The note could not be added. Check the connection and try again.',
      });
      return;
    }
    const noteId = made.id;
    let referenceId: string | null = null;
    if (fromId !== null) {
      try {
        referenceId = (
          await client.execute(agentRecords.addReference(fromId, { targetItemId: noteId }))
        ).id;
      } catch (reason) {
        refusal(`graph-link-refused:${fromId}:${noteId}`, reason);
      }
    }
    const workspaceId = loaded.status === 'ready' ? loaded.graph.workspaceId : '';
    undo.push(
      referenceId === null ? 'Added "Untitled"' : 'Added "Untitled" and linked it',
      async () => {
        if (referenceId !== null && fromId !== null) {
          await client.execute(agentRecords.removeReference(fromId, referenceId));
        }
        await client.execute(coreItems.deleteItem(workspaceId, noteId));
        unpin(noteId);
        setAdded((current) => {
          const next = new Map(current);
          next.delete(noteId);
          return next;
        });
        reload();
      },
    );
    reload();
  };

  const renameNote = async (noteId: string, title: string | null): Promise<void> => {
    setRenaming(null);
    if (title === null || title === 'Untitled') return;
    setAdded((current) => {
      const note = current.get(noteId);
      return note === undefined ? current : new Map(current).set(noteId, { ...note, title });
    });
    try {
      await client.execute(
        coreItems.renameItem(
          loaded.status === 'ready' ? loaded.graph.workspaceId : '',
          noteId,
          title,
        ),
      );
      reload();
    } catch (reason) {
      publishNotice({
        key: `graph-rename-refused:${noteId}`,
        message: isNixApiError(reason)
          ? (reason.detail ?? 'That name could not be saved.')
          : 'That name could not be saved. Check the connection and try again.',
      });
    }
  };

  if (container.itemId === null || loaded.status === 'loading') {
    return <LoadingPanel label="this graph" />;
  }
  if (loaded.status === 'error') {
    return <ErrorPanel title="This graph could not be drawn" detail={loaded.message} />;
  }
  const scopeBar = (
    <>
      <GraphScopeBar
        options={options ?? EMPTY_GRAPH_OPTIONS}
        shown={nodes.filter((node) => node.id !== itemId).length}
        pinned={pins.size}
        onChange={changeScope}
        onReset={resetLayout}
      />
      {local?.saving ? (
        <Text variant="note" role="status">
          Saving graph layout…
        </Text>
      ) : null}
      {local?.failure ? (
        <div className="flex flex-wrap items-center gap-2" role="alert">
          <Text variant="bodySmall">This layout is only visible here. {local.failure.reason}</Text>
          {local.failure.retry ? (
            <Button variant="secondary" onClick={save}>
              Retry saving layout
            </Button>
          ) : null}
        </div>
      ) : null}
    </>
  );
  if (nodes.every((node) => node.id === itemId)) {
    const hidden =
      (options?.types ?? []).length > 0 && loaded.graph.nodes.some((n) => n.id !== itemId);
    return (
      <div className="flex min-w-0 flex-col gap-3">
        {scopeBar}
        {hidden ? (
          <EmptyPanel
            title="The kind filter hides every item"
            detail="Items exist in here, but none is of a kind you chose."
            action={
              <Button
                variant="secondary"
                onClick={() => {
                  changeScope({ types: null });
                }}
              >
                Show all kinds
              </Button>
            }
          />
        ) : (
          <EmptyPanel
            title="Nothing in here to graph yet"
            detail="Items added inside this one, and the links between them, are drawn here."
            action={<CreateItemControl label="Add a note" onCreate={container.create} />}
          />
        )}
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {scopeBar}
      {loaded.graph.nodesTruncated && (
        <PartialNotice
          pending={`Showing the first ${String(loaded.graph.nodeLimit)} items. Some items, and any links to them, are not drawn.`}
        />
      )}
      {loaded.graph.linksTruncated && (
        <PartialNotice
          pending={`Showing the first ${String(loaded.graph.linkLimit)} links. Some connections between the items below are not drawn.`}
        />
      )}
      <GraphView
        nodes={nodes}
        links={links}
        onOpen={onOpen}
        partial={loaded.graph.nodesTruncated || loaded.graph.linksTruncated}
        pins={pins}
        onPin={dragPin}
        onUnpin={releasePin}
        kindColours
        connections
        quietIds={quietIds}
        anyItemLinks
        onLink={(sourceId, targetId) => {
          void addLink(sourceId, targetId);
        }}
        onRemoveLink={(sourceId, targetId, referenceId) => {
          void removeLink(sourceId, targetId, referenceId);
        }}
        onAddNote={
          accepts && !container.locked
            ? (at, fromId) => {
                void addNote(at, fromId);
              }
            : undefined
        }
        renaming={renaming}
        onRename={(noteId, title) => {
          void renameNote(noteId, title);
        }}
      />
    </div>
  );
}
