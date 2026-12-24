import { createNixClient, type NixClient, type Workspace } from '@nix/api-client';
import { within } from '@testing-library/dom';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';

import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import { WorkspaceProvider } from '@nix/web-workspaces/workspaces/workspace-context';
import { WorkspaceStory } from '../pages/workspace-story';
import { WorkspaceMenuButton } from './workspace-menu-button';
import { ArrangeSidebar, SidebarOrderProvider } from './sidebar-order';
import { NavRail } from './nav-rail';

export default { title: 'Nix/Shell/Navigation rail', parameters: { layout: 'fullscreen' } };

const WORKSPACE = 'd5555555-5555-4555-8555-555555555555';
const noop = (): void => undefined;

/** A client that never reaches a server: the rail's own reads (the pet entry) answer nothing. */
const client: NixClient = createNixClient({
  baseUrl: 'http://nix.invalid',
  tokens: {
    getAccessToken: () => Promise.resolve(null),
    refreshAccessToken: () => Promise.resolve(null),
  },
});

const workspace: Workspace = {
  id: WORKSPACE,
  name: 'Personal',
  versionRetentionDays: 90,
  storageQuotaBytes: 0,
  storageUsedBytes: 0,
  createdAt: '2026-01-01T00:00:00Z',
  kind: 'personal',
  canRename: true,
  canManageMembers: false,
  canLeave: false,
  canUseDailyNotes: true,
  pendingInvitationId: null,
  lifecycleState: 'active',
  archivedAt: null,
  membershipLocked: false,
  collaboration: true,
};

function Example({
  compact = false,
  phone = false,
}: {
  readonly compact?: boolean;
  readonly phone?: boolean;
}): ReactNode {
  return (
    <ApiClientOverrideProvider client={client}>
      <MemoryRouter initialEntries={[`/w/${WORKSPACE}`]}>
        <Routes>
          <Route
            path="/w/:workspaceId"
            element={
              <WorkspaceProvider
                state={{
                  status: 'ready',
                  workspaces: [workspace],
                  error: null,
                  reload: noop,
                  workspaceCreated: noop,
                  workspaceUpdated: noop,
                  workspaceRemoved: noop,
                }}
              >
                <div className="flex h-dvh">
                  <NavRail
                    onImport={noop}
                    compact={compact}
                    phoneMenu={phone ? { unreadNotifications: 2, onOpenInbox: noop } : undefined}
                  />
                </div>
              </WorkspaceProvider>
            }
          />
        </Routes>
      </MemoryRouter>
    </ApiClientOverrideProvider>
  );
}

export const WorkspaceRail = { render: (): ReactNode => <Example /> };
export const CompactRail = { render: (): ReactNode => <Example compact /> };
export const PhoneMenu = { render: (): ReactNode => <Example phone /> };
export const DarkWorkspaceRail = { ...WorkspaceRail, globals: { ground: 'dark' } };
export const DarkCompactRail = { ...CompactRail, globals: { ground: 'dark' } };

export const ExpandedExplorer = {
  play: ({ canvasElement }: { canvasElement: HTMLElement }): void => {
    const list = within(canvasElement).getByRole('list', { name: 'Workspace shortcuts' });
    const rows = within(list).getAllByRole('listitem');
    const fourth = rows[3];
    const fifth = rows[4];
    if (!fourth || !fifth) throw new Error('Expected more than four workspace shortcuts.');
    const bottom = list.getBoundingClientRect().bottom;
    if (
      fourth.getBoundingClientRect().bottom > bottom + 1 ||
      fifth.getBoundingClientRect().top < bottom - 1
    ) {
      throw new Error('The sidebar should display exactly four complete shortcuts.');
    }
    if (list.scrollHeight <= list.clientHeight)
      throw new Error('Further shortcuts must be scrollable.');
  },
  render: (): ReactNode => (
    <WorkspaceStory>
      <div className="flex h-dvh max-w-sm flex-col border-r border-divider bg-surface">
        <WorkspaceMenuButton />
        <NavRail onImport={noop} inbox={{ unreadNotifications: 2, onOpenInbox: noop }}>
          <div className="flex-1" />
        </NavRail>
      </div>
    </WorkspaceStory>
  ),
};

export const ArrangeSections = {
  render: (): ReactNode => (
    <SidebarOrderProvider workspaceId={WORKSPACE}>
      <ArrangeSidebar
        onClose={noop}
        shortcuts={['Homebase', 'My Day', 'Daily notes', 'Bookmarks', 'Inbox'].map((label) => ({
          label,
          id: label,
        }))}
      />
    </SidebarOrderProvider>
  ),
};
