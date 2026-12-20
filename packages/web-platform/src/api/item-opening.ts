import { readSelection } from './item-selection';
import type { NixClient, ItemOpen, CommentsResponse } from '@nix/api-client';
import { createContext, use } from 'react';

interface ItemOpening {
  readonly id: string;
  readonly read: (signal: AbortSignal) => Promise<ItemOpen>;
  readonly takeBacklinks: () => number | null;
  readonly discard: () => void;
  readonly takeComments: () => CommentsResponse | null;
}

// Mounted once for this editor instance. Independent consumers join the client's
// in-flight GET with their own abort signals. No stored lock can open a later editor.
export function createItemOpening(client: NixClient, id: string): ItemOpening {
  let initial: CommentsResponse | null | undefined;
  let backlinks: number | null = null;
  return {
    id,
    async read(signal) {
      const result = await readSelection(client, id, signal);
      if (!signal.aborted && initial === undefined) {
        initial = result.comments;
        backlinks = result.backlinks?.count ?? null;
      }
      return result;
    },
    discard() {
      initial = null;
      backlinks = null;
    },
    takeBacklinks() {
      const count = backlinks;
      backlinks = null;
      return count;
    },
    takeComments() {
      const result = initial ?? null;
      initial = null;
      return result;
    },
  };
}
export const ItemOpeningContext = createContext<ItemOpening | null>(null);

export function useItemOpening(itemId: string | null): ItemOpening | null {
  const opening = use(ItemOpeningContext);
  return opening?.id === itemId ? opening : null;
}
