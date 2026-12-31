import {
  isCanceledError,
  isNixApiError,
  workspaces as coreWorkspaces,
  type WorkspaceMember,
} from '@nix/api-client';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useApiClient } from './api-client-provider';

export type { WorkspaceMember };
export type WorkspaceMembersStatus = 'loading' | 'ready' | 'error';

export interface WorkspaceMembersState {
  readonly status: WorkspaceMembersStatus;
  readonly members: readonly WorkspaceMember[];
  readonly truncated: boolean;
  readonly error: string | null;
  readonly reload: () => Promise<void>;
}

// Names can collide. Show an address or a stable ID when a name alone cannot identify someone.
export function memberChoices(
  members: readonly WorkspaceMember[],
): { id: string; label: string }[] {
  const counts = new Map<string, number>();
  for (const member of members) {
    const name = member.subjectDisplayName.trim().toLowerCase();
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return members.map(({ subjectId, subjectDisplayName, email }) => ({
    id: subjectId,
    label:
      counts.get(subjectDisplayName.trim().toLowerCase()) === 1
        ? subjectDisplayName
        : `${subjectDisplayName} (${email?.trim() ? email : subjectId})`,
  }));
}

const MAX_MEMBERS = 1000;

export function useMemberDirectory(workspaceId: string | undefined): WorkspaceMembersState {
  const client = useApiClient();
  const [loadedWorkspace, setLoadedWorkspace] = useState<string>();
  const activeLoad = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<WorkspaceMembersStatus>('loading');
  const [members, setMembers] = useState<readonly WorkspaceMember[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    activeLoad.current?.abort();
    if (workspaceId === undefined) return;
    const controller = new AbortController();
    activeLoad.current = controller;
    setStatus('loading');
    setError(null);

    const collected: WorkspaceMember[] = [];
    try {
      for await (const member of client.paginate(coreWorkspaces.listMembers(workspaceId), {
        signal: controller.signal,
      })) {
        if (controller.signal.aborted || activeLoad.current !== controller) return;
        collected.push(member);
        if (collected.length >= MAX_MEMBERS) break;
      }
      if (controller.signal.aborted || activeLoad.current !== controller) return;
      setLoadedWorkspace(workspaceId);
      setMembers(collected);
      setTruncated(collected.length >= MAX_MEMBERS);
      setStatus('ready');
    } catch (reason) {
      if (controller.signal.aborted || activeLoad.current !== controller || isCanceledError(reason))
        return;
      setLoadedWorkspace(workspaceId);
      setMembers([]);
      setTruncated(false);
      setError(
        isNixApiError(reason)
          ? (reason.detail ?? 'The members could not be loaded.')
          : 'Core could not be reached.',
      );
      setStatus('error');
    } finally {
      if (activeLoad.current === controller) activeLoad.current = null;
    }
  }, [client, workspaceId]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) void load();
    });
    return () => {
      active = false;
      activeLoad.current?.abort();
    };
  }, [load]);

  if (workspaceId === undefined || workspaceId !== loadedWorkspace) {
    return { status: 'loading', members: [], truncated: false, error: null, reload: load };
  }
  return { status, members, truncated, error, reload: load };
}
