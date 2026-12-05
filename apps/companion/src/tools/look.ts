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
  /** True when the picture can show content from items this result does not name (a view's rows). */
  unbounded?: boolean;
  success: boolean;
}

export interface LookInput {
  core: NixClient;
  collabUrl: string;
  /** The pet turn token; only ever sent as the same bearer a pet read uses. */
  token: string;
  workspaceId: string;
  itemId: string;
  viewId?: string;
  signal: AbortSignal;
  render: (elements: readonly CanvasElement[]) => Promise<Uint8Array>;
  /**
   * A PNG of one view from Core, or undefined when this install does not show pictures of views (the switch is off,
   * the browser service is missing, the item is withheld or locked, or the capture failed). Absent in the browser executor.
   */
  viewPicture?: (
    itemId: string,
    viewId: string,
    signal: AbortSignal,
  ) => Promise<Uint8Array | undefined>;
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
  'This install cannot show pictures of views. Read the structure with read_structure or read_view instead.';

/**
 * One picture of a canvas or a view, or a plain text reason there is none. A view's picture is drawn by Core's
 * browser service under a one-minute look token the companion never sees; the companion only receives the PNG.
 */
export async function lookAtItem(input: LookInput): Promise<LookResult> {
  const request = { signal: input.signal, forceRefresh: true };
  const item = await input.core.query(items.itemById(input.itemId), request);
  if (item.workspaceId !== input.workspaceId)
    return refuse('The item is outside this workspace. No picture was taken.');
  if (item.settings.withholdFromPets || item.withheldFromPets)
    return refuse('This item is unavailable to pets.');
  if (item.type !== 'canvas') return lookAtView(input, item.title, request);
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

async function lookAtView(
  input: LookInput,
  title: string,
  request: { signal: AbortSignal; forceRefresh: boolean },
): Promise<LookResult> {
  if (input.viewPicture === undefined) return refuse(NO_VIEW_PICTURE);
  if (input.viewId === undefined || input.viewId === '')
    return refuse('Name the view: give its viewId from nix_read_structure.');
  // Core refuses a locked item too; this check keeps the request from being made at all.
  const lock = await input.core.query(locks.getItemLock(input.itemId), request).catch(() => null);
  if (lock === null || lock.locked)
    return refuse('This item is locked. No picture was taken.', true);
  const png = await input.viewPicture(input.itemId, input.viewId, input.signal);
  if (png === undefined) return refuse(NO_VIEW_PICTURE);
  return {
    text: `A picture of the view ${JSON.stringify(input.viewId)} of "${title.slice(0, 100)}", as the app draws it.`,
    image: `data:image/png;base64,${Buffer.from(png).toString('base64')}`,
    sourceItemIds: [input.itemId],
    // The rows come from many items, and like an opaque view read the picture holds later writes for the owner.
    lockedContent: true,
    unbounded: true,
    success: true,
  };
}
