import { UndoRefusal } from '@nix/ui';
import type { MutationOutcome } from '@nix/web-collections/items/use-workspace-tree';

/** Tree mutations resolve even on refusal. Keep the inverse in the shared history for retry. */
export async function undoTreeChange(write: Promise<MutationOutcome>): Promise<void> {
  const { refusal } = await write;
  if (refusal !== null) throw new UndoRefusal(refusal);
}
