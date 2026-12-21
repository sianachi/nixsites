import { navigation, type ItemOpen } from '@nix/api-client';
import { useEffect, useState } from 'react';

import { EffectiveSchemaSchema, readSelectValue } from '@nix/web-collections/core/container-model';
import { canGroupBy } from '@nix/web-collections/core/property-types';
import { onItemChildrenChanged } from '@nix/web-foundation/lib/item-children-changed';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { boardFields, doneColumnValue } from '@nix/web-views/board/board-fields';

export interface BoardPreview {
  readonly progress: string | null;
  readonly columns: readonly { readonly name: string; readonly titles: readonly string[] }[];
}

/** A preview never follows a cursor or estimates totals from a partial or filtered board. */
export function summarizeBoard(
  snapshot: ItemOpen,
  viewId: string | undefined,
  hidden: ReadonlySet<string>,
): BoardPreview | null {
  const { children, views, lock } = snapshot;
  if (
    !children ||
    !views ||
    lock.locked ||
    children.nextCursor ||
    snapshot.item.lifecycleState !== 'active'
  )
    return null;
  const view = views.views.find((candidate) => candidate.id === (viewId ?? views.default));
  if (view?.kind !== 'board' || view.filters.length || views.unrenderable.includes(view.id))
    return null;
  const schema = EffectiveSchemaSchema.safeParse(snapshot.schema);
  if (!schema.success) return null;
  const fields = schema.data.properties;
  const group = fields.find((property) => property.key === view.groupBy);
  if (!group || !canGroupBy(group.type)) return null;
  const order = [...new Set(view.groupOrder.length ? view.groupOrder : group.options)];
  const done = doneColumnValue(order.map((value) => ({ value, label: value, items: [] })));
  const { completion } = boardFields(fields, group.key);
  const cards = children.items.filter(
    (card) => !hidden.has(card.id) && card.lifecycleState === 'active',
  );
  if (!cards.length) return null;
  const finished = cards.filter(
    (card) =>
      (completion !== null && card.properties[completion.key] === true) ||
      (done !== null && readSelectValue(card, group.key) === done),
  ).length;
  const progress =
    completion || done
      ? `${String(finished)} of ${String(cards.length)} ${cards.length === 1 ? 'task' : 'tasks'} done`
      : null;
  const columns = order.slice(0, 3).map((name) => ({
    name,
    titles: cards
      .filter((card) => readSelectValue(card, group.key) === name)
      .slice(0, 2)
      .map((card) => card.title || 'Untitled'),
  }));
  return { progress, columns };
}

/** Only the last board needs an authorized read. Keep the summary in this mounted card only. */
export function useBoardPreview(
  workspaceId: string,
  boardId: string | null,
  viewId: string | undefined,
  hidden: ReadonlySet<string>,
): BoardPreview | null {
  const client = useApiClient();
  const [preview, setPreview] = useState<BoardPreview | null>(null);
  useEffect(() => {
    if (!boardId) return;
    let controller: AbortController | undefined;
    function load(id: string): void {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      void client
        .query(navigation.openItem(id), { signal })
        .then((snapshot) => {
          if (!signal.aborted)
            setPreview(
              snapshot.item.workspaceId === workspaceId
                ? summarizeBoard(snapshot, viewId, hidden)
                : null,
            );
        })
        .catch(() => {
          // Continue still works offline. A failed read must not leave stale details onscreen.
          if (!signal.aborted) setPreview(null);
        });
    }
    load(boardId);
    const unsubscribe = onItemChildrenChanged((change) => {
      if (
        change.workspaceId === workspaceId &&
        (change.parentId === null || change.parentId === boardId)
      )
        load(boardId);
    });
    return () => {
      controller?.abort();
      unsubscribe();
    };
  }, [client, workspaceId, boardId, viewId, hidden]);
  return boardId ? preview : null;
}
