import { UndoRefusal, type UndoApi } from '@nix/ui';
import type {
  ContainerData,
  PlanOutcome,
  PlanWrite,
} from '@nix/web-collections/core/use-container';

/** Container writes resolve with a refusal. Undo keeps the entry for retry when rejected. */
export function checkUndo(refusal: string | null): void {
  if (refusal !== null) throw new UndoRefusal(refusal);
}

/** Restrict both the first Undo and each retry to rows still owed a reversal. */
export function undoSavedRows(
  reverse: readonly PlanWrite[],
  outcome: PlanOutcome,
  restore: ContainerData['setPropertiesMany'],
): () => Promise<void> {
  const refused = new Set(outcome.refused.map((row) => row.itemId));
  let remaining = outcome.saved === 0 ? [] : reverse.filter((row) => !refused.has(row.itemId));
  return async () => {
    if (remaining.length === 0) return;
    const restored = await restore(remaining);
    const first = restored.refused[0];
    if (!first) {
      remaining = [];
      return;
    }
    const failed = new Set(restored.refused.map((row) => row.itemId));
    // A whole-gesture refusal carries no row IDs and leaves the pending set intact.
    if (!failed.has(null)) remaining = remaining.filter((row) => failed.has(row.itemId));
    throw new UndoRefusal(first.reason);
  };
}

export function rememberSavedRows(
  undo: UndoApi,
  label: (saved: number) => string,
  reverse: readonly PlanWrite[],
  outcome: PlanOutcome,
  restore: ContainerData['setPropertiesMany'],
): void {
  if (outcome.saved > 0) undo.push(label(outcome.saved), undoSavedRows(reverse, outcome, restore));
}
