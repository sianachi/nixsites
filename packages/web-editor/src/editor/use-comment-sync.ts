import { followChanges } from '@nix/web-platform/api/change-feed';
import { isAborted } from '@nix/web-foundation/lib/guards';
import { useItemOpening } from '@nix/web-platform/api/item-opening';
import {
  comments,
  isNixApiError,
  type CommentsResponse,
  type CommentThread,
  type NixClient,
} from '@nix/api-client';
import type { Editor } from '@tiptap/core';
import { useEffect } from 'react';

import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import {
  bindCommentItem,
  dropComments,
  editorHandle,
  encodeRange,
  findQuote,
  isAnchoredThread,
  patchComments,
  readComments,
  useItemComments,
} from './comment-anchors';
import { listSuggestions } from './suggesting';

const SUGGESTION_DEBOUNCE_MS = 300;

interface Feed {
  owners: number;
  stop: () => void;
}

/** Editors and the comments pane share one subscription for each open note. */
const feedsByClient = new WeakMap<NixClient, Map<string, Feed>>();

function runFeed(
  client: NixClient,
  itemId: string,
  initial: CommentsResponse | null,
  hasOpening: boolean,
): () => void {
  // A late snapshot cannot replace a newer revision.
  const apply = (answer: CommentsResponse): void => {
    if (answer.revision < readComments(itemId).revision) return;
    patchComments(itemId, {
      // Kept on the server while comments are off, and shown nowhere until they are back on.
      threads: answer.enabled ? answer.threads : [],
      revision: answer.revision,
      canComment: answer.canComment,
      status: 'ready',
      errorCode: null,
      errorDetail: null,
    });
  };
  let latest = initial;
  if (initial) apply(initial);
  else patchComments(itemId, { status: 'loading' });
  const handle = followChanges(client, {
    itemId,
    applied: () => latest,
    read: async (readSignal) => {
      const answer = await client.query(
        { ...comments.list(itemId), retain: false },
        { signal: readSignal, forceRefresh: true },
      );
      if (isAborted(readSignal) || answer.revision < (latest?.revision ?? -1)) return;
      // Other editors can change these switches while this note is open. Refresh the item
      // once for a deferred opening, then only when the switches move, never on every reply.
      const switchesChanged =
        latest === null
          ? hasOpening
          : latest.enabled !== answer.enabled || latest.suggesting !== answer.suggesting;
      latest = answer;
      apply(answer);
      if (switchesChanged) client.cache.invalidate(['items', itemId]);
    },
    denied: (reason, snapshotRefused) => {
      latest = null;
      client.cache.evict(['items', itemId, 'comments']);
      // A refused subscription can mean a new ancestor lock. Close each mounted
      // copy of this item until Core checks access again.
      // The permission can also change after an invalidation and before the
      // follow-up read. A rejected transport alone says nothing about this note.
      const status = isNixApiError(reason) ? reason.status : undefined;
      if (
        reason === undefined ||
        status === 401 ||
        status === 423 ||
        (snapshotRefused && (status === 403 || status === 404))
      )
        client.cache.evict(['items', itemId, 'open']);
      dropComments(itemId);
      patchComments(itemId, {
        status: 'error',
        errorCode: isNixApiError(reason) ? reason.code : null,
        errorDetail: isNixApiError(reason) ? (reason.detail ?? null) : null,
      });
    },
  });
  patchComments(itemId, { refresh: handle.refresh });
  return handle.stop;
}

/** Use the opening snapshot if available. Forget the note when its last owner leaves. */
export function useCommentFeed(itemId: string): void {
  const opening = useItemOpening(itemId);
  const client = useApiClient();
  useEffect(() => {
    const feeds = feedsByClient.get(client) ?? new Map<string, Feed>();
    feedsByClient.set(client, feeds);
    const initial = opening?.takeComments() ?? null;
    const feed = feeds.get(itemId) ?? {
      owners: 0,
      stop: runFeed(client, itemId, initial, opening !== null),
    };
    feed.owners += 1;
    feeds.set(itemId, feed);
    return () => {
      feed.owners -= 1;
      if (feed.owners > 0) return;
      feed.stop();
      feeds.delete(itemId);
      dropComments(itemId);
    };
  }, [client, itemId, opening]);
}

/** The editors showing each note, so closing one pane leaves the other's handle in place. */
const editors = new Map<string, Set<Editor>>();

function publishEditor(itemId: string, editor: Editor): void {
  if (editor.isDestroyed) return;
  patchComments(itemId, {
    suggestions: listSuggestions(editor.state.doc),
    editor: editorHandle(editor),
    ready: true,
  });
}

/**
 * Publishes the open editor into the comments store (suggestions, the handle the pane acts
 * through) and re-anchors threads that lost their text. `ready` gates the highlights: before the
 * body has synced every anchor would decode to nothing and look detached.
 */
export function useCommentSync(editor: Editor, itemId: string, ready: boolean): void {
  const client = useApiClient();

  useEffect(() => {
    bindCommentItem(editor, itemId);
  }, [editor, itemId]);

  // The suggestions the document holds, and the handle the pane uses to act on them.
  useEffect(() => {
    if (!ready) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const owners = editors.get(itemId) ?? new Set<Editor>();
    owners.add(editor);
    editors.set(itemId, owners);
    const schedule = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        publishEditor(itemId, editor);
      }, SUGGESTION_DEBOUNCE_MS);
    };
    publishEditor(itemId, editor);
    editor.on('update', schedule);
    return () => {
      clearTimeout(timer);
      editor.off('update', schedule);
      owners.delete(editor);
      const [next] = owners;
      if (next !== undefined) {
        publishEditor(itemId, next);
      } else {
        editors.delete(itemId);
        patchComments(itemId, { ready: false, editor: null });
      }
    };
  }, [editor, itemId, ready]);

  // Re-anchor the threads that lost their text, one at a time, and only for someone who may
  // comment (the server says so with every list). Only detached threads get here
  // (never anchored, or anchors that decode to nothing), and `findQuote` answers only for a
  // quote that occurs exactly once.
  const { detached: lost, threads, canComment } = useItemComments(itemId);
  useEffect(() => {
    if (!ready || canComment !== true) return;
    const detached = reanchorCandidates(itemId, threads, lost);
    if (detached.length === 0) return;
    let cancelled = false;
    void (async () => {
      for (const id of detached) {
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- set by the effect cleanup between awaits
        if (cancelled) return;
        if (attempted.has(`${itemId}:${id}`)) continue;
        attempted.add(`${itemId}:${id}`);
        const quote = readComments(itemId).threads.find((thread) => thread.id === id)?.quote;
        const found =
          quote === null || quote === undefined ? null : findQuote(editor.state.doc, quote);
        const range = found === null ? null : encodeRange(editor.state, found.from, found.to);
        if (range === null) continue;
        try {
          await client.execute(comments.setAnchor(itemId, id, range.start, range.end));
          readComments(itemId).refresh();
        } catch {
          // Only the author may move an anchor, or the thread is gone: it is in `attempted`, so it is not retried.
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client, lost, threads, canComment, editor, itemId, ready]);

  // Last, so it cleans up last on unmount and no cleanup above writes into a forgotten entry.
  useCommentFeed(itemId);
}

/** Threads seen attached to text this session, so one that loses its text later stays detached. */
const attached = new Set<string>();

/**
 * The detached threads worth re-anchoring: never anchored (MCP, import) or detached when first
 * seen. A thread seen attached whose text was then deleted stays detached rather than jumping to
 * another copy of its quote. Also records which threads are attached now.
 */
export function reanchorCandidates(
  itemId: string,
  threads: readonly CommentThread[],
  detached: readonly string[],
): string[] {
  const eligible = detached.filter((id) => {
    const thread = threads.find((candidate) => candidate.id === id);
    return (
      thread !== undefined && (thread.anchorStart === null || !attached.has(`${itemId}:${id}`))
    );
  });
  for (const thread of threads) {
    if (isAnchoredThread(thread) && !detached.includes(thread.id)) {
      attached.add(`${itemId}:${thread.id}`);
    }
  }
  return eligible;
}

/** Threads already tried this session, so a failed or repeated re-anchor never loops. */
const attempted = new Set<string>();
