import { UndoRefusal, useUndo } from '@nix/ui';
import { createContext, useContext, useRef, useState, type ReactNode } from 'react';

import { announce } from '@nix/web-foundation/a11y/announcer';
import { planBulkDelete, type BulkDeletePlan } from './bulk-delete';
import { publishNotice } from '@nix/web-foundation/lib/notices';
import {
  describeBulkMove,
  dropRefusal,
  executeBulkMove,
  planBulkMove,
  type BulkMoveOutcome,
} from './bulk-move';
import { DeleteItemsDialog } from './delete-items-dialog';
import { MoveItemsDialog } from './move-items-dialog';
import { RenameItemDialog } from './rename-item-dialog';
import type { TreeItem, WorkspaceTree } from './use-workspace-tree';

/**
 * The item commands every view shares (requirement 12): move, rename and delete, run through the
 * shell's one workspace tree so a view does not have to own a second copy of it. Provided by the
 * shell; a view drawn outside it (a story, a dialog preview) sees null and offers none of them.
 */
/** A destination's name for the undo notice; an untitled or unloaded one still reads as a place. */
function nameOf(title: string | undefined): string {
  return title !== undefined && title.length > 0 ? title : 'Untitled';
}

export interface ItemCommands {
  readonly tree: WorkspaceTree;
  /** Opens the destination picker for these ids and moves them; refusals are reported, not hidden. */
  readonly moveItems: (
    ids: readonly string[],
    /** Where each id sits now, for a view that knows it when the tree has not loaded it: it feeds Undo. */
    parents?: ReadonlyMap<string, string | null>,
  ) => void;
  /**
   * Moves these ids into `targetId` after a drag and says what happened in a notice. Settles with
   * the ids that moved (or were carried along), so the view they left can reload.
   */
  readonly dropItems: (ids: readonly string[], targetId: string) => Promise<readonly string[]>;
  readonly renameItem: (itemId: string, title: string) => void;
  /** Deletes with the shell's undo window. */
  readonly deleteItem: (item: Pick<TreeItem, 'id' | 'title' | 'hasChildren'>) => void;
  /**
   * Confirms once, then deletes the top-level selected items with one summary line. Settles with
   * the ids that were deleted (empty when cancelled or refused), so a selection can drop them.
   */
  readonly deleteItems: (items: readonly TreeItem[]) => Promise<readonly string[]>;
}

const ItemCommandsContext = createContext<ItemCommands | null>(null);

export function useOptionalItemCommands(): ItemCommands | null {
  return useContext(ItemCommandsContext);
}

export function ItemCommandsProvider({
  tree,
  onDeleteItem,
  onDeleteItems,
  onMoved,
  children,
}: {
  readonly tree: WorkspaceTree;
  readonly onDeleteItem: (item: Pick<TreeItem, 'id' | 'title' | 'hasChildren'>) => void;
  /** Deletes these items (already planned and confirmed) and answers with the ids that went. */
  readonly onDeleteItems: (items: BulkDeletePlan['items']) => Promise<readonly string[]>;
  /** Told which ids moved, so a selection can drop them. */
  readonly onMoved?: ((ids: readonly string[]) => void) | undefined;
  readonly children: ReactNode;
}): ReactNode {
  const undo = useUndo();
  const knownParents = useRef<ReadonlyMap<string, string | null> | undefined>(undefined);
  const [moving, setMoving] = useState<readonly string[] | null>(null);
  const [deleting, setDeleting] = useState<{
    readonly plan: BulkDeletePlan;
    readonly settle: (deleted: readonly string[]) => void;
  } | null>(null);
  // A collection can show a child before its parent has been expanded in Explorer.
  const [renamed, setRenaming] = useState<Pick<TreeItem, 'id' | 'title'> | null>(null);

  /** A bulk move that lands on the shared undo history, putting each moved item back under its parent. */
  async function moveWithUndo(
    ids: readonly string[],
    targetParentId: string | null,
    where: string,
  ): Promise<BulkMoveOutcome> {
    const known = knownParents.current;
    knownParents.current = undefined;
    const from = new Map(
      ids.map((id) => [id, known?.has(id) === true ? known.get(id) : tree.find(id)?.parentId]),
    );
    const outcome = await executeBulkMove(tree, ids, targetParentId);
    // An item whose old parent is unknown stays out of Undo: guessing the top would misplace it.
    const back = outcome.moved.filter((id) => from.get(id) !== undefined);
    if (back.length > 0) {
      const what = back.length === 1 ? 'item' : 'items';
      const remaining = new Set(back);
      undo.push(`Moved ${String(back.length)} ${what} to ${where}`, async () => {
        let failure: string | null = null;
        for (const id of remaining) {
          const { refusal } = await tree.move(id, from.get(id) ?? null, null);
          if (refusal === null) remaining.delete(id);
          else failure ??= refusal;
        }
        if (failure !== null) throw new UndoRefusal(failure);
      });
    }
    return outcome;
  }

  const commands: ItemCommands = {
    tree,
    moveItems: (ids, parents) => {
      knownParents.current = parents;
      if (ids.length > 0) setMoving(ids);
    },
    dropItems: async (ids, targetId) => {
      knownParents.current = undefined;
      const name = (tree.find(targetId)?.title ?? '') || 'Untitled';
      const refusal = dropRefusal(ids, targetId, tree.find);
      if (refusal !== null) {
        publishNotice({ key: 'move-refused', message: refusal });
        return [];
      }
      const plan = planBulkMove(ids, tree.find);
      const outcome = await moveWithUndo(plan.ids, targetId, name);
      const total = outcome.moved.length + outcome.refused.length;
      // A clean move names where the items went, so a row leaving the list is not a mystery.
      publishNotice({
        key: 'move-done',
        message:
          outcome.refused.length === 0
            ? `${String(total)} ${total === 1 ? 'item' : 'items'} moved into ${name}.`
            : describeBulkMove(outcome, plan.carried.length, tree.find),
      });
      const moved = [...outcome.moved, ...plan.carried];
      onMoved?.(moved);
      return moved;
    },
    renameItem: (id, title) => {
      setRenaming({ id, title });
    },
    deleteItem: onDeleteItem,
    deleteItems: (selected) =>
      new Promise((settle) => {
        const byId = new Map(selected.map((item) => [item.id, item]));
        const plan = planBulkDelete(
          selected.map((item) => item.id),
          {
            ...tree,
            find: (id) => tree.find(id) ?? byId.get(id) ?? null,
          },
        );
        if (plan.items.length === 0 && plan.blocked.length === 0) settle([]);
        else setDeleting({ plan, settle });
      }),
  };

  return (
    <ItemCommandsContext value={commands}>
      {children}
      {moving === null ? null : (
        <MoveItemsDialog
          ids={moving}
          tree={tree}
          onClose={() => {
            setMoving(null);
          }}
          onMove={async (targetParentId) => {
            const plan = planBulkMove(moving, tree.find);
            const outcome = await moveWithUndo(
              plan.ids,
              targetParentId,
              targetParentId === null ? 'the top' : nameOf(tree.find(targetParentId)?.title),
            );
            const sentence = describeBulkMove(outcome, plan.carried.length, tree.find);
            announce(sentence);
            onMoved?.([...outcome.moved, ...plan.carried]);
            // A clean single move closes quietly; anything else is said in the dialog.
            return outcome.refused.length === 0 && plan.carried.length === 0 && moving.length === 1
              ? null
              : sentence;
          }}
        />
      )}
      {deleting === null ? null : (
        <DeleteItemsDialog
          plan={deleting.plan}
          onClose={() => {
            deleting.settle([]);
            setDeleting(null);
          }}
          onConfirm={async () => {
            deleting.settle(await onDeleteItems(deleting.plan.items));
          }}
        />
      )}
      {renamed === null ? null : (
        <RenameItemDialog
          title={renamed.title}
          onClose={() => {
            setRenaming(null);
          }}
          onRename={async (title) => {
            const { refusal } = await tree.rename(renamed.id, title);
            return refusal;
          }}
        />
      )}
    </ItemCommandsContext>
  );
}
