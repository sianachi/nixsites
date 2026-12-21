import { createNixClient, type NixClient, type Workspace } from '@nix/api-client';
import { UndoProvider } from '@nix/ui';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';

import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import { WorkspaceProvider } from '@nix/web-workspaces/workspaces/workspace-context';
export const STORY_WORKSPACE = 'd5555555-5555-4555-8555-555555555555';
const noop = (): void => undefined;
const never = new Promise<never>(() => undefined);
const tokens = {
  getAccessToken: () => Promise.resolve(null),
  refreshAccessToken: () => Promise.resolve(null),
};

const baseClient = createNixClient({
  cache: { staleAfterMs: Infinity },
  baseUrl: 'http://nix.invalid',
  tokens,
});

const workspace: Workspace = {
  id: STORY_WORKSPACE,
  name: 'Shared research',
  versionRetentionDays: 90,
  storageQuotaBytes: 5368709120,
  storageUsedBytes: 0,
  createdAt: '2026-01-01T00:00:00Z',
  kind: 'shared',
  canRename: true,
  canManageMembers: true,
  canLeave: true,
  canUseDailyNotes: true,
  pendingInvitationId: null,
  lifecycleState: 'active',
  archivedAt: null,
  membershipLocked: false,
  collaboration: true,
};

const members = [
  ['Protected owner', 'owner', false],
  ['Working editor', 'editor', true],
  ['Ada Lovelace-Babbage with a rather long display name', 'viewer', true],
].map(([name, role, editable], index) => ({
  subjectType: 'principal',
  subjectId: `4444444${String(index)}-bbbb-4bbb-8bbb-444444444444`,
  subjectDisplayName: name,
  role,
  grantedAt: '2026-03-12T09:00:00+00:00',
  canChangeRole: editable,
  canRemove: editable,
  assignableRoles: editable ? ['editor', 'viewer'] : [],
}));

const invitations = [
  {
    id: '88888888-bbbb-4bbb-8bbb-888888888888',
    emailNormalized: 'new.person@example.test',
    targetPrincipalId: null,
    role: 'editor',
    status: 'pending',
    invitedByPrincipalId: '44444440-bbbb-4bbb-8bbb-444444444444',
    invitedAt: '2026-08-30T09:00:00.000Z',
    acceptedAt: null,
    acceptedByPrincipalId: null,
    revokedAt: null,
  },
];

const invitees = [
  {
    principalId: '66666666-bbbb-4bbb-8bbb-666666666666',
    displayName: 'Grace Hopper',
    email: 'grace@example.test',
    canInvite: true,
    cannotInviteReason: null,
  },
];

const client = {
  ...baseClient,
  query: ({ operation }: { readonly operation: string }) =>
    operation === 'workspaceArrangement.get'
      ? Promise.resolve({ revision: 1, groups: [], pinnedWorkspaceIds: [STORY_WORKSPACE] })
      : never,
  // eslint-disable-next-line @typescript-eslint/require-await -- Justification: an async generator is the contract.
  async *paginate(endpoint: { readonly operation: string }) {
    const rows = endpoint.operation.includes('invitees')
      ? invitees
      : endpoint.operation.includes('invitations')
        ? invitations
        : endpoint.operation.includes('members')
          ? members
          : [];
    yield* rows;
  },
} as unknown as NixClient;

/** A local workspace and a second membership for stories that cross the directory. */
export function WorkspaceStory({
  path = '',
  children,
}: {
  readonly path?: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <ApiClientOverrideProvider client={client}>
      <MemoryRouter initialEntries={[`/w/${STORY_WORKSPACE}${path}`]}>
        <Routes>
          <Route
            path="/w/:workspaceId/*"
            element={
              <WorkspaceProvider
                state={{
                  status: 'ready',
                  workspaces: [
                    workspace,
                    {
                      ...workspace,
                      id: 'e6666666-6666-4666-8666-666666666666',
                      name: 'Design studio',
                      kind: 'personal',
                      canLeave: false,
                    },
                  ],
                  error: null,
                  reload: noop,
                  workspaceCreated: noop,
                  workspaceUpdated: noop,
                  workspaceRemoved: noop,
                }}
              >
                <UndoProvider>{children}</UndoProvider>
              </WorkspaceProvider>
            }
          />
        </Routes>
      </MemoryRouter>
    </ApiClientOverrideProvider>
  );
}
