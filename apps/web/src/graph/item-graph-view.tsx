import {
  agentRecords,
  isCanceledError,
  isNixApiError,
  itemGraph as coreItemGraph,
  type ItemGraph,
} from '@nix/api-client';
import { useUndo } from '@nix/ui';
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

import { GraphView } from './graph-view';

/** The most positions a view may keep (Core refuses more). */
export const MAXIMUM_PINS = 500;

/** How long after the last drag a view's pins are saved: one save for a run of drags. */
const SAVE_DELAY_MS = 600;

type Pins = ReadonlyMap<string, { readonly x: number; readonly y: number }>;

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
 * may not edit the views still drags; Core refuses the save and nothing is said, because the drag
 * was theirs to try and the picture is theirs for the session.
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
  const [local, setLocal] = useState<{ readonly of: unknown; readonly pins: Pins } | null>(null);
  const pins = local !== null && local.of === savedPositions ? local.pins : pinsOf(options);

  const latest = useRef({ container, view, pins });
  useEffect(() => {
    latest.current = { container, view, pins };
  });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const save = useCallback((): void => {
    timer.current = null;
    const { container: current, view: shown, pins: next } = latest.current;
    const stored = current.views?.views ?? [];
    const target = stored.find((candidate) => candidate.id === shown.id);
    if (target === undefined) return;
    const graph: GraphOptions = {
      ...(target.graph ?? EMPTY_GRAPH_OPTIONS),
      positions: next.size === 0 ? null : [...next].map(([id, p]) => ({ itemId: id, ...p })),
    };
    // A refusal (a member who cannot edit the views) is dropped on purpose: see the component note.
    void current.setViews(
      stored.map((candidate) => (candidate.id === shown.id ? { ...candidate, graph } : candidate)),
    );
  }, []);

  const setPins = (next: Pins): void => {
    setLocal({ of: savedPositions, pins: next });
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

  const pin = (id: string, x: number, y: number): void => {
    if (!pins.has(id) && pins.size >= MAXIMUM_PINS) {
      publishNotice({
        key: `graph-pins-full:${view.id}`,
        message: `This graph keeps at most ${String(MAXIMUM_PINS)} pinned items. Unpin one, or reset the layout in the view's settings, to pin another.`,
      });
      return;
    }
    setPins(new Map(pins).set(id, { x: Math.round(x), y: Math.round(y) }));
  };
  const unpin = (id: string): void => {
    const next = new Map(pins);
    next.delete(id);
    setPins(next);
  };

  const graph = loaded.status === 'ready' ? loaded.graph : null;

  const nodes = useMemo(() => {
    const types = options?.types ?? [];
    return graph === null
      ? []
      : types.length === 0
        ? graph.nodes
        : graph.nodes.filter((node) => types.includes(node.type));
  }, [graph, options?.types]);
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

  if (container.itemId === null || loaded.status === 'loading') {
    return <LoadingPanel label="this graph" />;
  }
  if (loaded.status === 'error') {
    return <ErrorPanel title="This graph could not be drawn" detail={loaded.message} />;
  }
  if (nodes.every((node) => node.id === itemId)) {
    return (
      <EmptyPanel
        title="Nothing in here to graph yet"
        detail="Items added inside this one, and the links between them, are drawn here."
        action={<CreateItemControl label="Add a note" onCreate={container.create} />}
      />
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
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
        onPin={pin}
        onUnpin={unpin}
        quietIds={quietIds}
        anyItemLinks
        onLink={(sourceId, targetId) => {
          void addLink(sourceId, targetId);
        }}
        onRemoveLink={(sourceId, targetId, referenceId) => {
          void removeLink(sourceId, targetId, referenceId);
        }}
      />
    </div>
  );
}
