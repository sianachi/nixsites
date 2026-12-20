import { createSelection } from './selection';
import type { AppLaunch } from './app-launch';
import { navigation, type NixClient, type WorkspaceOpen, type Workspace } from '@nix/api-client';
import { createContext, use } from 'react';

const selection = createSelection(navigation.openWorkspace);

export function beginWorkspaceSelection(client: NixClient, workspace: Workspace): void {
  if (
    workspace.lifecycleState !== 'active' ||
    workspace.pendingInvitationId !== null ||
    workspace.passwordProtected
  ) {
    selection.cancel(client);
    return;
  }
  selection.begin(client, workspace.id);
}

interface WorkspaceOpening {
  readonly id: string;
  readonly read: (signal: AbortSignal) => Promise<WorkspaceOpen>;
}

export const WorkspaceOpeningContext = createContext<WorkspaceOpening | null>(null);
export function useWorkspaceOpening(id: string | null): WorkspaceOpening | null {
  const opening = use(WorkspaceOpeningContext);
  return opening?.id === id ? opening : null;
}

export function createWorkspaceOpening(
  client: NixClient,
  id: string,
  launch: AppLaunch | null,
): WorkspaceOpening {
  return {
    id,
    read(signal) {
      return client.cache
        .read(
          ['workspaces', id, 'launch'],
          async (shared) => {
            // The tree schedules its first load in a microtask. Let it join the
            // same mount before a synchronous bootstrap answer ends the flight.
            await Promise.resolve();
            shared.throwIfAborted();
            const initial = launch?.takeWorkspace(id);
            return initial ?? selection.read(client, id, shared);
          },
          { signal, forceRefresh: true, retain: false },
        )
        .then((result) => result.data);
    },
  };
}
