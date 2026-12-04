import type { CompanionCanvas } from '@nix/companion';
import { applyPetCanvas, previewPetCanvas, readPetCanvas, readQuery } from './pet-canvas.ts';

/**
 * The canvas port for server-side tools: the acting token goes to the collaboration service only, as the pet's
 * canvas jobs send it. Reading uses the job's own guarded read, filter and paging. Drawing uses the job's own
 * preview (validation, limits, link check) and apply (exact bytes, receipt); there is no second apply path.
 */
export function createServerCanvas(
  collabUrl: string,
  token: string,
  fetchImpl?: typeof fetch,
): CompanionCanvas {
  const source = (itemId: string) => ({
    collabUrl,
    itemId,
    token,
    ...(fetchImpl === undefined ? {} : { fetchImpl }),
  });
  return {
    read: (itemId, query) => readPetCanvas(source(itemId), readQuery.parse(query)),
    async edit(itemId, plan) {
      const preview = await previewPetCanvas({ ...source(itemId), plan });
      const receipt = await applyPetCanvas({
        ...source(itemId),
        preview,
        actionId: crypto.randomUUID(),
      });
      const removed = receipt.changes.filter(({ after }) => after.isDeleted === true).length;
      const added = receipt.changes.filter(({ before }) => before === null).length;
      return {
        added,
        removed,
        changed: receipt.changes.length - added - removed,
        docId: receipt.docId,
        seq: receipt.seq,
      };
    },
  };
}
