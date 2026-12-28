import type { MessageAddressee } from '@nix/api-client';
import type { SharedChatItem } from '@nix/web-foundation/layout/chat-actions';
import { guardUnsavedWork } from '@nix/web-foundation/lib/pending-work';
import { createContext, use, useEffect, useRef, useState, type RefObject } from 'react';

export interface DraftFile {
  readonly key: string;
  readonly file: File;
  readonly upload: string | null;
  readonly state: 'uploading' | 'ready' | 'failed';
}

export interface DraftAudience {
  readonly to: readonly MessageAddressee[];
  readonly dropped: ReadonlySet<string>;
  readonly discuss: boolean | null;
}

interface Draft {
  readonly audience?: DraftAudience | null;
  readonly text: string;
  readonly links: readonly SharedChatItem[];
  readonly attachments: readonly DraftFile[];
  readonly busy: boolean;
  readonly error: string;
  readonly retry: { readonly text: string; readonly uploads: string; readonly id: string } | null;
}

const empty: Draft = { text: '', links: [], attachments: [], busy: false, error: '', retry: null };

export interface DirectDraft {
  readonly value: Draft;
  readonly update: (change: (current: Draft) => Draft) => void;
  readonly clear: () => void;
  readonly uploads: RefObject<Map<string, AbortController>>;
}

/** Drafts live in memory under the current account and workspace. The panel and full page share them. */
export function useDirectDrafts(): {
  readonly preview: (id: string) => string;
  readonly forThread: (id: string) => DirectDraft;
} {
  const [drafts, setDrafts] = useState<ReadonlyMap<string, Draft>>(() => new Map());
  const uploads = useRef(new Map<string, AbortController>());
  // An idle panel can still hold unsent files or a linked item without any text.
  const unsent = Array.from(drafts.values()).some(
    (draft) => draft.busy || draft.text || draft.attachments.length || draft.links.length,
  );
  useEffect(() => (unsent ? guardUnsavedWork() : undefined), [unsent]);
  useEffect(() => {
    const pending = uploads.current;
    return () => {
      for (const controller of pending.values()) controller.abort();
    };
  }, []);

  function forThread(id: string): DirectDraft {
    function update(change: (current: Draft) => Draft): void {
      setDrafts((current) => {
        const value = change(current.get(id) ?? empty);
        if (value === (current.get(id) ?? empty)) return current;
        const next = new Map(current);
        if (
          !value.text &&
          !value.attachments.length &&
          !value.links.length &&
          !value.audience &&
          !value.busy &&
          !value.error
        )
          next.delete(id);
        else next.set(id, value);
        return next;
      });
    }
    return {
      value: drafts.get(id) ?? empty,
      uploads,
      update,
      clear: () => {
        update(() => empty);
      },
    };
  }

  return {
    preview(id) {
      const draft = drafts.get(id);
      const text = draft?.text.trim();
      if (text) return text;
      return draft?.links[0]?.title ?? draft?.attachments[0]?.file.name ?? '';
    },
    forThread,
  };
}

export const ChatDraftContext = createContext<ReturnType<typeof useDirectDrafts> | null>(null);

export function useChatDrafts(): ReturnType<typeof useDirectDrafts> {
  const shared = use(ChatDraftContext);
  const local = useDirectDrafts();
  return shared ?? local;
}
