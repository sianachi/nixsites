import {
  useMemberDirectory,
  type WorkspaceMembersState,
} from '@nix/web-platform/api/use-member-directory';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';

export type {
  WorkspaceMember,
  WorkspaceMembersState,
  WorkspaceMembersStatus,
} from '@nix/web-platform/api/use-member-directory';

export function useWorkspaceMembers(): WorkspaceMembersState {
  return useMemberDirectory(useWorkspace().workspaceId);
}
