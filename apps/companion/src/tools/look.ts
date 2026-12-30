import { items, locks, type NixClient } from '@nix/api-client';
import type { CanvasElement } from '@nix/companion/canvas-plan';
import { readPetCanvasScene } from './pet-canvas.ts';

export interface LookResult {
  text: string;
  /** A `data:image/png;base64` URL, the shape every provider adapter already sends as a picture. */
  image: string;
  /** Items the picture shows content from, so the caller's consent and lock gates see them. */
  sourceItemIds: string[];
  lockedContent: boolean;
  success: boolean;
}

export interface LookInput {
  core: NixClient;
  collabUrl: string;
  /** The pet turn token; only ever sent as the same bearer a pet read uses. */
  token: string;
  workspaceId: string;
  itemId: string;
  signal: AbortSignal;
  render: (elements: readonly CanvasElement[]) => Promise<Uint8Array>;
  fetchImpl?: typeof fetch;
}

const refuse = (text: string, lockedContent = false): LookResult => ({
  text,
  image: '',
  sourceItemIds: [],
  lockedContent,
  success: false,
});

const NO_VIEW_PICTURE =
  'Nix cannot show pictures of views. Read the structure with nix_read_structure or nix_read_view.';

export async function lookAtItem(input: LookInput): Promise<LookResult> {
  const request = { signal: input.signal, forceRefresh: true };
  const item = await input.core.query(items.itemById(input.itemId), request);
  if (item.workspaceId !== input.workspaceId)
    return refuse('The item is outside this workspace. No picture was taken.');
  if (item.settings.withholdFromPets || item.withheldFromPets)
    return refuse('This item is unavailable to companions.');
  if (item.type !== 'canvas') return refuse(NO_VIEW_PICTURE);
  // Fails closed: an unreadable lock state counts as locked, and a locked canvas gives no picture.
  const lock = await input.core.query(locks.getItemLock(input.itemId), request).catch(() => null);
  if (lock === null || lock.locked)
    return refuse('This canvas is locked. No picture was taken.', true);
  const elements = await readPetCanvasScene({
    collabUrl: input.collabUrl,
    itemId: input.itemId,
    token: input.token,
    ...(input.fetchImpl === undefined ? {} : { fetchImpl: input.fetchImpl }),
  });
  if (elements.length === 0) return refuse('The canvas has nothing a picture could show.');
  const png = await input.render(elements);
  return {
    text: `A picture of the canvas "${item.title.slice(0, 100)}" (${String(elements.length)} elements; items it links to are left out).`,
    image: `data:image/png;base64,${Buffer.from(png).toString('base64')}`,
    sourceItemIds: [input.itemId],
    lockedContent: false,
    success: true,
  };
}
