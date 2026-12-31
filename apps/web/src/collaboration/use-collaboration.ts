import {
  collaboration,
  isNixApiError,
  type CollaborationAction,
  type CollaborationInfo,
  type CollaborationResult,
  type NotificationDto,
} from '@nix/api-client';
import { UndoRefusal, useUndo } from '@nix/ui';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useOptionalWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { useEffect, useRef, useState } from 'react';

export function collaborationHref(
  workspaceId: string,
  itemId: string,
  threadId?: string | null,
): string {
  const query = new URLSearchParams({ item: itemId });
  if (threadId) query.set('thread', threadId);
  else query.set('review', 'open');
  return `/w/${encodeURIComponent(workspaceId)}?${query.toString()}`;
}

export function explain(reason: unknown): string {
  return isNixApiError(reason) && reason.detail
    ? reason.detail
    : 'Could not reach the workspace. Try again.';
}

export const changes = new EventTarget();

/** Refresh the panels affected by a live delivery, once per item in the batch. */
export function receivedCollaboration(
  arrivals: readonly Pick<NotificationDto, 'itemId' | 'collaboration' | 'kind'>[],
): void {
  const affected = new Set<string>();
  for (const row of arrivals) {
    if (row.itemId && (row.collaboration || row.kind === 'comment')) affected.add(row.itemId);
  }
  for (const id of affected) changes.dispatchEvent(new Event(id));
  if (affected.size > 0) changes.dispatchEvent(new Event('arrivals'));
}

export function useCollaboration(
  itemId: string,
  revision?: number,
): { info: CollaborationInfo | null; error: string | null; retry: () => void } {
  const client = useApiClient();
  const workspace = useOptionalWorkspace();
  const workspaceId = workspace?.workspaceId;
  const [data, setData] = useState<{ key: string; info: CollaborationInfo } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const key = `${workspaceId ?? ''}:${itemId}`;
  useEffect(() => {
    if (!workspaceId) return;
    let request: AbortController | undefined;
    const load = () => {
      request?.abort();
      const next = new AbortController();
      request = next;
      void client
        .query(collaboration.read(itemId), { signal: next.signal, forceRefresh: true })
        .then((info) => {
          if (next.signal.aborted) return;
          setData({ key, info });
          setError(null);
        })
        .catch((reason: unknown) => {
          if (next.signal.aborted) return;
          setData(null);
          setError(explain(reason));
        });
    };
    const update = () => {
      if (!document.hidden) load();
    };
    load();
    changes.addEventListener(itemId, load);
    document.addEventListener('visibilitychange', update);
    const timer = window.setInterval(update, 30000);
    return () => {
      request?.abort();
      changes.removeEventListener(itemId, load);
      document.removeEventListener('visibilitychange', update);
      window.clearInterval(timer);
    };
  }, [client, itemId, key, workspaceId, revision, refresh]);
  return {
    info: data?.key === key ? data.info : null,
    error,
    retry: () => {
      setRefresh((n) => n + 1);
    },
  };
}

export function useCollaborationWrite(itemId: string): {
  save: (
    action: CollaborationAction,
    message: string,
    reverse?: (saved: CollaborationResult) => CollaborationAction,
  ) => Promise<CollaborationResult | null>;
  busy: boolean;
  error: string | null;
} {
  const client = useApiClient();
  const undo = useUndo();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const execute = async (action: CollaborationAction) => {
    const saved = await client.execute(collaboration.change(itemId, action));
    changes.dispatchEvent(new Event(itemId));
    changes.dispatchEvent(new Event('activity'));
    return saved;
  };
  const save = async (
    action: CollaborationAction,
    message: string,
    reverse?: (saved: CollaborationResult) => CollaborationAction,
  ) => {
    if (pending.current) return null;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      const saved = await execute(action);
      if (reverse)
        undo.push(message, async () => {
          try {
            await execute(reverse(saved));
          } catch (reason) {
            throw new UndoRefusal(explain(reason));
          }
        });
      else undo.notify(message);
      return saved;
    } catch (reason) {
      setError(explain(reason));
      if (isNixApiError(reason) && reason.status === 409) changes.dispatchEvent(new Event(itemId));
      return null;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return { save, busy, error };
}
