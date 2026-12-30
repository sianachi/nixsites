import { readSelection } from './item-selection';
import type { NixClient, ItemOpen, CommentsResponse } from '@nix/api-client';
import { createContext, use } from 'react';

interface ItemOpening {
  readonly id: string;
  readonly read: (signal: AbortSignal) => Promise<ItemOpen>;
  readonly visit: () => ItemOpen['activity'];
  readonly subscribe: (listener: () => void) => () => void;
  readonly takeBacklinks: () => number | null;
  readonly discard: () => void;
  readonly takeComments: () => CommentsResponse | null;
}

// Mounted once for this editor instance. Independent consumers join the client's
// in-flight GET with their own abort signals. No stored lock can open a later editor.
export function createItemOpening(client: NixClient, id: string): ItemOpening {
  let initial: CommentsResponse | null | undefined;
  let backlinks: number | null = null;
  let visit: ItemOpen['activity'] = null;
  const listeners = new Set<() => void>();
  function setVisit(value: ItemOpen['activity']) {
    if (visit === value) return;
    visit = value;
    for (const listener of listeners) listener();
  }
  return {
    id,
    visit: () => visit,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async read(signal) {
      const result = await readSelection(client, id, signal);
      if (!signal.aborted && initial === undefined) {
        initial = result.comments;
        setVisit(result.activity ?? null);
        backlinks = result.backlinks?.count ?? null;
      }
      return result;
    },
    discard() {
      initial = null;
      backlinks = null;
      setVisit(null);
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
