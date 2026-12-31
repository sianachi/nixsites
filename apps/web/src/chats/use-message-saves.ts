import {
  chatFollowUps,
  type ChatAddress,
  type ChatChange,
  type ChatFollowUp,
} from '@nix/api-client';
import { UndoRefusal, useUndo } from '@nix/ui';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useCacheInvalidation } from '@nix/web-platform/api/use-cache-invalidation';
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { messageKey, reminderTime } from './message-target';
import { useLoad } from './use-load';

const empty: readonly ChatFollowUp[] = [];

/** One account-scoped read per surface. Never persist previews or put them in the query cache. */
export function useMessageSaves({ watchPreviews = false } = {}): MessageSaves {
  const client = useApiClient();
  const undo = useUndo();
  const pending = useRef(new Set<string>());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const { state, reload } = useLoad('message-saves', async (api, signal) => {
    const saved: ChatFollowUp[] = [];
    let before: string | undefined;
    do {
      const page = await api.query(chatFollowUps.list(before), { signal, forceRefresh: true });
      saved.push(...page.items);
      before = page.before ?? undefined;
    } while (before && !signal.aborted);
    return saved;
  });
  useCacheInvalidation(
    (prefix) =>
      (prefix[0] === 'me' && prefix[1] === 'chat-follow-ups') ||
      (prefix[0] === 'conversations' && prefix[1] === 'chats'),
    reload,
  );
  const refresh = useEffectEvent(() => {
    if (!document.hidden) reload();
  });
  useEffect(() => {
    const onFocus = () => {
      refresh();
    };
    document.addEventListener('visibilitychange', onFocus);
    window.addEventListener('focus', onFocus);
    return () => {
      document.removeEventListener('visibilitychange', onFocus);
      window.removeEventListener('focus', onFocus);
    };
  }, []);
  const rows = state.status === 'ready' ? state.data : empty;
  // A teammate can remove access in another session while Bookmarks is in the foreground.
  // Revalidate visible previews after each completed read, without overlapping slow reads.
  useEffect(() => {
    if (!watchPreviews || !rows.length) return;
    const timer = window.setTimeout(() => {
      refresh();
    }, 10_000);
    return () => {
      window.clearTimeout(timer);
    };
  }, [rows, watchPreviews]);
  // Keep the lookup stable for every message in the thread between page changes.
  const byMessage = useMemo(() => new Map(rows.map((row) => [messageKey(row), row])), [rows]);

  async function change(target: ChatAddress, change: ChatChange): Promise<boolean> {
    const key = messageKey(target);
    if (pending.current.has(key)) return false;
    pending.current.add(key);
    setBusy(new Set(pending.current));
    const previous = byMessage.get(key);
    try {
      await client.execute(chatFollowUps.change(target, change));
      const label =
        change.action === 'bookmark'
          ? 'Message bookmarked'
          : change.action === 'unbookmark'
            ? 'Bookmark removed'
            : change.action === 'remind'
              ? `Reminder set for ${reminderTime(change.remindAt)}`
              : 'Reminder removed';
      const inverse: ChatChange =
        change.action === 'bookmark'
          ? { action: 'unbookmark' }
          : change.action === 'unbookmark'
            ? { action: 'bookmark' }
            : previous?.remindAt && Date.parse(previous.remindAt) > Date.now()
              ? { action: 'remind', remindAt: previous.remindAt }
              : { action: 'cancel' };
      if (change.action === 'cancel' && inverse.action === 'cancel') undo.notify(label);
      else {
        const revert = chatFollowUps.change(target, inverse);
        undo.push(label, async () => {
          try {
            await client.execute(revert);
          } catch {
            throw new UndoRefusal('Could not undo this change. Check your saved messages.');
          }
        });
      }
      return true;
    } catch {
      undo.notify('Could not update this message. Check your connection and access.');
      return false;
    } finally {
      pending.current.delete(key);
      setBusy(new Set(pending.current));
    }
  }
  return { status: state.status, rows, byMessage, change, busy, reload };
}

export interface MessageSaves {
  readonly status: 'loading' | 'error' | 'ready';
  readonly rows: readonly ChatFollowUp[];
  readonly byMessage: ReadonlyMap<string, ChatFollowUp>;
  readonly change: (target: ChatAddress, change: ChatChange) => Promise<boolean>;
  readonly busy: ReadonlySet<string>;
  readonly reload: () => void;
}
