import {
  navigation,
  type AppBootstrap,
  type Workspace,
  type WorkspaceGroup,
} from '@nix/api-client';

export function chatBootstrap({
  workspaces,
  activePetId,
  secondPetId,
  groups = [],
}: {
  readonly workspaces: readonly Workspace[];
  readonly activePetId: string;
  readonly secondPetId?: string;
  readonly groups?: readonly WorkspaceGroup[];
}): AppBootstrap {
  return navigation.bootstrap().schema.parse({
    principal: {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      tenantId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      displayName: 'Researcher',
      email: null,
      isTenantAdministrator: false,
    },
    workspaces: { items: workspaces, nextCursor: null },
    uiSettings: { settings: {}, revision: 0 },
    petSettings: {
      revision: 1,
      settings: {
        enabled: true,
        activePetId,
        profiles: [
          { id: activePetId, name: 'Owl', appearance: 'owl', instructions: '' },
          ...(secondPetId
            ? [{ id: secondPetId, name: 'Fox', appearance: 'fox', instructions: '' }]
            : []),
        ],
      },
    },
    arrangement: { groups, pinnedWorkspaceIds: [], revision: 0 },
    bookmarks: { items: [], hidden: 0 },
    inbox: { items: [], unread: 0, revision: 0, nextCursor: null },
    initialWorkspace: null,
  });
}
