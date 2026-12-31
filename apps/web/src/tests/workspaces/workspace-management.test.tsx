import { screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { vi, beforeEach, describe, expect, it } from 'vitest';

import { App } from '../../app';
import {
  STUB_WORKSPACE,
  stubCoreApi,
  type StubInvitation,
  type StubMember,
  type StubWorkspace,
} from '@nix/web-foundation/testing/api-stub';
import { renderAt, signedIn } from '@nix/web-editor/testing/render-with-router';
import { stubViewport } from '@nix/web-foundation/testing/stub-viewport';
import { readLastWorkspaceId } from '@nix/web-workspaces/workspaces/last-workspace';
import { requestUrl } from '@nix/web-foundation/testing/request-url';
import { openWorkspaceMenu, openWorkspacePanel, profileTrigger } from './workspace-menu';

const OWNER_ID = '44444444-bbbb-4bbb-8bbb-444444444444';
const EDITOR_ID = '55555555-bbbb-4bbb-8bbb-555555555555';
const INVITATION_ID = '88888888-bbbb-4bbb-8bbb-888888888888';
const members: readonly StubMember[] = [
  {
    subjectType: 'principal',
    subjectId: OWNER_ID,
    subjectDisplayName: 'Protected owner',
    role: 'owner',
    grantedAt: '2026-01-05T09:00:00+00:00',
    canChangeRole: false,
    canRemove: false,
    assignableRoles: [],
  },
  {
    subjectType: 'principal',
    subjectId: EDITOR_ID,
    subjectDisplayName: 'Working editor',
    role: 'editor',
    grantedAt: '2026-03-12T09:00:00+00:00',
    canChangeRole: true,
    canRemove: true,
    assignableRoles: ['editor', 'viewer'],
  },
];
const EDITOR_MEMBER: StubMember = {
  subjectType: 'principal',
  subjectId: EDITOR_ID,
  subjectDisplayName: 'Working editor',
  role: 'editor',
  grantedAt: '2026-03-12T09:00:00+00:00',
  canChangeRole: true,
  canRemove: true,
  assignableRoles: ['editor', 'viewer'],
};

const SHARED: StubWorkspace = {
  ...STUB_WORKSPACE,
  id: '00000000-0000-4000-8000-000000000002',
  name: 'Shared research',
  kind: 'shared',
  canLeave: true,
  canUseDailyNotes: false,
};

const PENDING: StubWorkspace = {
  ...SHARED,
  canRename: false,
  canManageMembers: false,
  canLeave: false,
  pendingInvitationId: INVITATION_ID,
};

const PENDING_INVITATION: StubInvitation = {
  id: INVITATION_ID,
  emailNormalized: 'test@example.test',
  targetPrincipalId: '1b1b1b1b-1111-4111-8111-1b1b1b1b1b1b',
  role: 'editor',
  status: 'pending',
  invitedByPrincipalId: OWNER_ID,
  invitedAt: '2026-08-30T09:00:00.000Z',
  acceptedAt: null,
  acceptedByPrincipalId: null,
  revokedAt: null,
};

beforeEach(() => {
  stubViewport(true);
  signedIn();
});

function workspaceButton(name: string): HTMLElement {
  void name;
  const trigger = profileTrigger();
  if (trigger === null) throw new Error('No profile menu trigger.');
  return trigger;
}

async function createWorkspaceFromMenu(user: UserEvent, name: string): Promise<void> {
  await openWorkspaceMenu(user);
  await user.click(screen.getByRole('button', { name: 'New workspace' }));
  await user.type(await screen.findByRole('textbox', { name: 'New workspace name' }), name);
  await user.click(screen.getByRole('button', { name: 'Create' }));
}

async function chooseAction(user: UserEvent, name: string): Promise<void> {
  await user.click(await screen.findByRole('button', { name: 'Workspace actions' }));
  await user.click(screen.getByRole('menuitem', { name }));
}

async function showInvite(user: UserEvent): Promise<HTMLElement> {
  await user.click(await screen.findByRole('button', { name: 'Invite' }));
  return screen.findByRole('dialog', { name: /^Invite to / });
}

async function switchWorkspace(user: UserEvent, to: string): Promise<void> {
  await openWorkspacePanel(user);
  await user.click(
    within(screen.getByRole('region', { name: 'Workspaces' })).getByRole('link', { name: to }),
  );
}

async function renameTo(user: UserEvent, name: string): Promise<void> {
  await user.click(await screen.findByRole('button', { name: 'Rename workspace' }));
  const box = screen.getByRole('textbox', { name: 'Workspace name' });
  await user.clear(box);
  await user.type(box, `${name}{Enter}`);
}

describe('workspace management', () => {
  it.each([820, 1440])(
    'manages a second workspace beside the directory without visiting it at %i',
    async (width) => {
      stubViewport(width, { touch: width === 820 });
      const user = userEvent.setup();
      stubCoreApi({ workspaces: [STUB_WORKSPACE, SHARED], members });
      renderAt(<App />, `/w/${STUB_WORKSPACE.id}/workspaces`);
      const search = await screen.findByRole('searchbox', { name: 'Search workspaces' });
      if (width === 820) expect(search).not.toHaveFocus();
      await user.click(await screen.findByRole('button', { name: 'Rename workspace' }));
      await user.type(screen.getByRole('textbox', { name: 'Workspace name' }), ' draft');
      await user.click(screen.getByRole('link', { name: `Manage ${SHARED.name}` }));
      expect(await screen.findByRole('heading', { name: SHARED.name })).toBeVisible();
      expect(screen.queryByRole('textbox', { name: 'Workspace name' })).not.toBeInTheDocument();
      expect(search).toBeVisible();
      expect(screen.getByRole('link', { name: STUB_WORKSPACE.name })).toHaveAttribute(
        'aria-current',
        'page',
      );
      expect(screen.getByRole('link', { name: `Manage ${SHARED.name}` })).toHaveAttribute(
        'aria-current',
        'true',
      );
      expect(await screen.findByText('Working editor')).toBeVisible();
      expect(fetchCalls().some((call) => call.url.includes(`/${SHARED.id}/members`))).toBe(true);
      expect(fetchCalls().some((call) => call.url.includes('/invitees'))).toBe(false);
      const invitation = within(await showInvite(user));
      expect(await invitation.findByRole('option', { name: 'Owner' })).toBeEnabled();
      await invitation.findByRole('button', { name: /New Person/ });
      expect(fetchCalls().some((call) => call.url.includes(`/${SHARED.id}/invitees`))).toBe(true);
      expect(readLastWorkspaceId()).toBe(STUB_WORKSPACE.id);
    },
  );

  it('cancels an inline rename with Escape before dismissing the workspace directory', async () => {
    const user = userEvent.setup();
    stubCoreApi({ members });
    renderAt(<App />, `/w/${STUB_WORKSPACE.id}/workspaces`);
    await user.click(await screen.findByRole('button', { name: 'Rename workspace' }));
    const name = screen.getByRole('textbox', { name: 'Workspace name' });
    await user.type(name, ' draft{Escape}');
    expect(screen.queryByRole('textbox', { name: 'Workspace name' })).toBeNull();
    expect(screen.getByRole('heading', { name: STUB_WORKSPACE.name })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Rename workspace' })).toHaveFocus();
  });

  it('keeps the phone search and returns focus to Manage without opening the keyboard', async () => {
    stubViewport(390, { touch: true });
    const user = userEvent.setup();
    stubCoreApi({ workspaces: [STUB_WORKSPACE, SHARED], members });
    renderAt(<App />, `/w/${STUB_WORKSPACE.id}/workspaces`);
    const search = await screen.findByRole('searchbox', { name: 'Search workspaces' });
    expect(search).not.toHaveFocus();
    expect(fetchCalls().some((call) => call.url.includes('/members'))).toBe(false);
    await user.type(search, 'research');
    const manage = screen.getByRole('link', { name: `Manage ${SHARED.name}` });
    await user.click(manage);
    expect(await screen.findByRole('heading', { name: SHARED.name })).toBeVisible();
    expect(search).not.toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Workspaces' }));
    expect(search).toHaveValue('research');
    expect(manage).toHaveFocus();
  });

  it.each(['locked', 'invited', 'missing'] as const)(
    'does not request details behind a %s workspace link',
    async (state) => {
      const entry =
        state === 'invited' ? PENDING : { ...SHARED, passwordProtected: true, unlockedUntil: null };
      stubCoreApi({ workspaces: state === 'missing' ? [STUB_WORKSPACE] : [STUB_WORKSPACE, entry] });
      renderAt(<App />, `/w/${STUB_WORKSPACE.id}/workspaces?manage=${SHARED.id}`);
      expect(
        await screen.findByRole('heading', {
          name: state === 'locked' ? /is locked/ : 'Workspace unavailable',
        }),
      ).toBeVisible();
      expect(fetchCalls().some((call) => call.url.includes(`/${SHARED.id}/`))).toBe(false);
      expect(screen.queryByRole('button', { name: 'Invite' })).not.toBeInTheDocument();
    },
  );

  it('uses server-decided row capabilities for protected owner controls', async () => {
    stubCoreApi({ members });
    renderAt(<App />, '/settings');

    const protectedRole = await screen.findByRole('combobox', { name: 'Role for Protected owner' });
    expect(protectedRole).toBeDisabled();
    expect(
      screen.queryByRole('button', { name: 'Remove Protected owner' }),
    ).not.toBeInTheDocument();

    const editorRole = screen.getByRole('combobox', { name: 'Role for Working editor' });
    expect(editorRole).toBeEnabled();
    expect(within(editorRole).queryByRole('option', { name: 'Owner' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove Working editor' })).toBeEnabled();
  });

  it('does not suggest people who cannot be invited', async () => {
    stubCoreApi({
      invitees: [
        {
          principalId: OWNER_ID,
          displayName: 'Existing member',
          email: 'member@example.test',
          canInvite: false,
          cannotInviteReason: 'already_has_access',
        },
        {
          principalId: EDITOR_ID,
          displayName: 'Unverified person',
          email: 'unverified@example.test',
          canInvite: false,
          cannotInviteReason: 'email_unverified',
        },
        {
          principalId: INVITATION_ID,
          displayName: 'Invited person',
          email: 'invited@example.test',
          canInvite: false,
          cannotInviteReason: 'invitation_pending',
        },
        {
          principalId: '99999999-bbbb-4bbb-8bbb-999999999999',
          displayName: 'No email person',
          email: null,
          canInvite: false,
          cannotInviteReason: 'email_missing',
        },
      ],
    });
    renderAt(<App />, '/settings');
    const dialog = within(await showInvite(userEvent.setup()));
    expect(await dialog.findByText(/No people are available/)).toBeVisible();
    expect(dialog.queryByRole('list', { name: 'Available people' })).not.toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Send invitation' })).toBeDisabled();
  });

  it('reviews the selected address, Viewer role and workspace together before sending', async () => {
    const user = userEvent.setup();
    stubCoreApi({ workspaces: [STUB_WORKSPACE, SHARED], members });
    renderAt(<App />, '/settings');
    const invitation = within(await showInvite(user));
    await user.click(
      await invitation.findByRole('button', { name: /New Person.*new.person@example.com/ }),
    );
    await user.selectOptions(invitation.getByRole('combobox', { name: 'Role' }), 'viewer');
    const review = invitation.getByText(/will join/);
    expect(review).toHaveTextContent('new.person@example.com');
    expect(review).toHaveTextContent(STUB_WORKSPACE.name);
    expect(review).toHaveTextContent('as Viewer');
    expect(
      fetchCalls().some((call) => call.method === 'POST' && call.url.includes('/invitations')),
    ).toBe(false);
  });

  it('does not offer owner for a personal-workspace invitation', async () => {
    stubCoreApi();
    renderAt(<App />, '/settings');

    await showInvite(userEvent.setup());
    const role = await screen.findByRole('combobox', { name: 'Role' });
    expect(within(role).queryByRole('option', { name: 'Owner' })).not.toBeInTheDocument();
    expect(within(role).getByRole('option', { name: 'Editor' })).toBeInTheDocument();
    expect(within(role).getByRole('option', { name: 'Viewer' })).toBeInTheDocument();
  });

  it('creates a shared workspace and opens it', async () => {
    const user = userEvent.setup();
    stubCoreApi();
    renderAt(<App />, '/settings');

    await waitFor(() => {
      expect(profileTrigger()).not.toBeNull();
    });
    await createWorkspaceFromMenu(user, 'Project Atlas');

    await waitFor(() => {
      expect(
        fetchCalls().filter(
          (call) => call.method === 'POST' && call.url.endsWith('/api/v1/workspaces'),
        ),
      ).toHaveLength(1);
      expect(workspaceButton('Project Atlas')).toBeVisible();
    });
  });

  it('leaves a shared workspace and returns to an accessible workspace', async () => {
    const user = userEvent.setup();
    stubCoreApi({ workspaces: [STUB_WORKSPACE, SHARED] });
    renderAt(<App />, `/w/${SHARED.id}/settings`);

    await chooseAction(user, 'Leave workspace');
    const confirmation = await screen.findByRole('dialog', { name: 'Leave workspace?' });
    await user.click(within(confirmation).getByRole('button', { name: 'Leave workspace' }));

    await waitFor(() => {
      expect(workspaceButton(STUB_WORKSPACE.name)).toBeVisible();
    });
    await openWorkspacePanel(user);
    expect(
      within(screen.getByRole('region', { name: 'Workspaces' })).queryByRole('link', {
        name: SHARED.name,
      }),
    ).not.toBeInTheDocument();
  });

  it('archives a workspace before it can be permanently deleted', async () => {
    const user = userEvent.setup();
    stubCoreApi({ workspaces: [STUB_WORKSPACE, SHARED] });
    renderAt(<App />, '/settings');

    await chooseAction(user, 'Archive workspace');
    const dialog = await screen.findByRole('dialog', { name: 'Archive workspace?' });
    await user.click(within(dialog).getByRole('button', { name: 'Archive workspace' }));

    expect(await screen.findByRole('heading', { name: 'Archived workspaces' })).toBeVisible();
    expect(screen.getByText(STUB_WORKSPACE.name)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Restore workspace' })).toBeVisible();
    expect(
      fetchCalls().some((call) => call.url.endsWith(`/workspaces/${STUB_WORKSPACE.id}/archive`)),
    ).toBe(true);
  });

  it('shows an invited user only the invitation until they accept it', async () => {
    const user = userEvent.setup();
    stubCoreApi({ workspaces: [STUB_WORKSPACE, PENDING], invitations: [PENDING_INVITATION] });
    renderAt(<App />, `/w/${PENDING.id}`);

    expect(
      await screen.findByRole('complementary', { name: 'Workspace invitation' }),
    ).toHaveTextContent(/You were invited/i);
    expect(screen.queryByRole('main')).not.toBeInTheDocument();
    expect(
      fetchCalls().filter(
        (call) =>
          call.url.includes('/' + PENDING.id + '/') &&
          /\/(items|pet-runs|activity)([/?]|$)/.test(call.url),
      ),
    ).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Accept' }));

    await waitFor(() => {
      expect(
        screen.queryByRole('complementary', { name: 'Workspace invitation' }),
      ).not.toBeInTheDocument();
    });
    expect(workspaceButton(PENDING.name)).toBeVisible();
  });

  it('lets the invited user decline and removes the invited workspace', async () => {
    const user = userEvent.setup();
    stubCoreApi({ workspaces: [STUB_WORKSPACE, PENDING], invitations: [PENDING_INVITATION] });
    renderAt(<App />, `/w/${PENDING.id}`);

    await user.click(await screen.findByRole('button', { name: 'Decline' }));

    await waitFor(() => {
      expect(workspaceButton(STUB_WORKSPACE.name)).toBeVisible();
    });
    await openWorkspacePanel(user);
    expect(
      within(screen.getByRole('region', { name: 'Workspaces' })).queryByRole('link', {
        name: PENDING.name,
      }),
    ).not.toBeInTheDocument();
  });

  it('renders a permission-filtered workspace without management controls', async () => {
    stubCoreApi({
      workspaces: [{ ...STUB_WORKSPACE, canManageMembers: false, canRename: false }],
    });
    renderAt(<App />, '/settings');

    await waitFor(() => expect(screen.getByText(/cannot manage its members/i)).toBeVisible());
    expect(
      fetchCalls().filter((call) =>
        /\/workspaces\/[^/]+\/(invitations|access-requests|invitees)([/?]|$)/.test(call.url),
      ),
    ).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Rename workspace' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Invite' })).not.toBeInTheDocument();
  });

  it('shows pending invitations as Invited rows and replaces the invite row when closed to new members', async () => {
    stubCoreApi({
      workspaces: [{ ...STUB_WORKSPACE, membershipLocked: true }],
      invitations: [
        PENDING_INVITATION,
        { ...PENDING_INVITATION, id: '99999999-bbbb-4bbb-8bbb-999999999999', status: 'revoked' },
      ],
    });
    renderAt(<App />, '/settings');

    await waitFor(() => expect(screen.getByText('Closed to new members')).toBeVisible());
    expect(screen.queryByRole('button', { name: 'Invite' })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Invited')).toBeVisible());
  });

  it('keeps member and invitation failures independent', async () => {
    stubCoreApi({ members, invitationsFail: true });
    renderAt(<App />, '/settings');

    expect(await screen.findByText('Working editor')).toBeVisible();
    const failure = screen.getByRole('heading', { name: 'Invitations could not be loaded' });
    expect(failure).toBeVisible();
    // Other sections on the page have their own retry.
    const panel = failure.parentElement;
    if (!panel) throw new Error('The failure heading has no panel.');
    expect(within(panel).getByRole('button', { name: 'Try again' })).toBeVisible();
    expect(screen.queryByText('No invitation history yet.')).not.toBeInTheDocument();
  });

  it('offers the commenter role for assignment and invitation', async () => {
    stubCoreApi({
      members: [
        {
          ...EDITOR_MEMBER,
          subjectDisplayName: 'Legacy commenter',
          role: 'commenter',
          assignableRoles: ['editor', 'commenter', 'viewer'],
        },
      ],
    });
    renderAt(<App />, '/settings');

    const role = await screen.findByRole('combobox', { name: 'Role for Legacy commenter' });
    expect(within(role).getByRole('option', { name: 'Commenter' })).toBeEnabled();
    await showInvite(userEvent.setup());
    expect(await screen.findByRole('combobox', { name: 'Role' })).toContainHTML('commenter');
  });

  it('remounts workspace-owned form, notice and confirmation state on a switch', async () => {
    const user = userEvent.setup();
    stubCoreApi({ workspaces: [STUB_WORKSPACE, SHARED], members });
    renderAt(<App />, '/settings');

    await user.click(await screen.findByRole('button', { name: 'Rename workspace' }));
    await user.type(screen.getByRole('textbox', { name: 'Workspace name' }), ' unsaved');
    const invitation = within(await showInvite(user));
    await user.click(
      await invitation.findByRole('button', { name: /New Person.*new.person@example.com/ }),
    );
    await user.click(invitation.getByRole('button', { name: 'Send invitation' }));
    expect(await screen.findAllByText(/New Person was invited/i)).not.toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Remove Working editor' }));
    expect(await screen.findByRole('dialog', { name: 'Remove Working editor?' })).toBeVisible();

    await switchWorkspace(user, SHARED.name);

    await waitFor(() => {
      expect(workspaceButton(SHARED.name)).toBeVisible();
    });
    expect(
      screen.queryByRole('dialog', { name: 'Remove Working editor?' }),
    ).not.toBeInTheDocument();
    await user.click(
      within(screen.getByRole('navigation', { name: 'Destinations' })).getByRole('link', {
        name: 'Settings',
      }),
    );
    expect(await screen.findByRole('heading', { name: SHARED.name })).toBeVisible();
    expect(screen.queryByRole('textbox', { name: 'Workspace name' })).not.toBeInTheDocument();
    const next = within(await showInvite(user));
    expect(next.getByRole('searchbox', { name: 'Person' })).toHaveValue('');
    expect(
      next.queryByRole('button', { name: /New Person/, pressed: true }),
    ).not.toBeInTheDocument();
    expect(next.getByRole('button', { name: 'Send invitation' })).toBeDisabled();
  });

  it('undoes a role change from the Undo bar and counts members', async () => {
    const user = userEvent.setup();
    stubCoreApi({ members });
    renderAt(<App />, '/settings');

    expect(await screen.findByText(/2 members/)).toBeVisible();
    const role = await screen.findByRole('combobox', { name: 'Role for Working editor' });
    await user.selectOptions(role, 'viewer');
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Role for Working editor' })).toHaveValue(
        'viewer',
      );
    });
    await user.click(await screen.findByRole('button', { name: /^Undo/ }));
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Role for Working editor' })).toHaveValue(
        'editor',
      );
    });
  });

  it('keeps a failed removal confirmation open and reports the refusal live', async () => {
    const user = userEvent.setup();
    stubCoreApi({ members, memberMutationFails: true });
    renderAt(<App />, '/settings');

    await user.click(await screen.findByRole('button', { name: 'Remove Working editor' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove Working editor?' });
    await user.click(within(dialog).getByRole('button', { name: 'Remove member' }));

    expect(dialog).toBeVisible();
    expect(await screen.findAllByText('The member could not be removed.')).not.toHaveLength(0);
  });

  it('does not let a delayed workspace refresh erase a workspace created while it was loading', async () => {
    const user = userEvent.setup();
    stubCoreApi();
    const fallbackFetch = fetch;
    let listRequests = 0;
    const refresh = { finish: null as ((response: Response) => void) | null };
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const request = input instanceof Request ? input : null;
        const url = requestUrl(input);
        const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
        if (method === 'GET' && new URL(url, location.origin).pathname === '/api/v1/workspaces') {
          listRequests += 1;
          if (listRequests === 1) {
            return new Promise<Response>((resolve) => {
              refresh.finish = resolve;
            });
          }
        }
        return fallbackFetch(input, init);
      }),
    );
    renderAt(<App />, '/settings');

    await renameTo(user, 'Renamed personal workspace');
    await waitFor(() => {
      expect(refresh.finish).not.toBeNull();
    });

    await createWorkspaceFromMenu(user, 'New local project');
    await waitFor(() => {
      expect(workspaceButton('New local project')).toBeVisible();
    });

    refresh.finish?.(
      new Response(JSON.stringify({ items: [STUB_WORKSPACE], nextCursor: null }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await waitFor(() => {
      expect(workspaceButton('New local project')).toBeVisible();
    });
  });

  it('keeps a stale list behind a local rename, then accepts a later authoritative name and capability', async () => {
    const user = userEvent.setup();
    stubCoreApi({ workspaces: [STUB_WORKSPACE, SHARED] });
    const fallbackFetch = fetch;
    let listRequests = 0;
    const deferred = new Map<number, (response: Response) => void>();
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const request = input instanceof Request ? input : null;
        const url = requestUrl(input);
        const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
        if (method === 'GET' && new URL(url, location.origin).pathname === '/api/v1/workspaces') {
          listRequests += 1;
          if (listRequests === 1 || listRequests === 2) {
            return new Promise<Response>((resolve) => {
              deferred.set(listRequests, resolve);
            });
          }
        }
        return fallbackFetch(input, init);
      }),
    );
    renderAt(<App />, '/settings');

    await renameTo(user, 'Locally renamed');
    await waitFor(() => {
      expect(deferred.has(1)).toBe(true);
    });
    deferred.get(1)?.(
      new Response(JSON.stringify({ items: [STUB_WORKSPACE, SHARED], nextCursor: null }), {
        headers: { 'content-type': 'application/json' },
      }),
    );
    await waitFor(() => {
      expect(workspaceButton('Locally renamed')).toBeVisible();
    });

    await switchWorkspace(user, SHARED.name);
    await user.click(
      within(await screen.findByRole('navigation', { name: 'Destinations' })).getByRole('link', {
        name: 'Settings',
      }),
    );
    await chooseAction(user, 'Leave workspace');
    await user.click(
      within(await screen.findByRole('dialog', { name: 'Leave workspace?' })).getByRole('button', {
        name: 'Leave workspace',
      }),
    );
    await waitFor(() => {
      expect(deferred.has(2)).toBe(true);
    });
    deferred.get(2)?.(
      new Response(
        JSON.stringify({
          items: [
            {
              ...STUB_WORKSPACE,
              name: 'Authoritative workspace',
              canRename: false,
              canManageMembers: false,
            },
          ],
          nextCursor: null,
        }),
        { headers: { 'content-type': 'application/json' } },
      ),
    );

    await waitFor(() => {
      expect(workspaceButton('Authoritative workspace')).toBeVisible();
    });
    await user.click(
      within(screen.getByRole('navigation', { name: 'Destinations' })).getByRole('link', {
        name: 'Settings',
      }),
    );
    await waitFor(() => expect(screen.getByText(/cannot manage its members/i)).toBeVisible());
    expect(screen.queryByRole('textbox', { name: 'Workspace name' })).not.toBeInTheDocument();
  });
});

function fetchCalls(): readonly { readonly url: string; readonly method: string }[] {
  return (
    fetch as unknown as { mock: { calls: [RequestInfo | URL, RequestInit | undefined][] } }
  ).mock.calls.map(([input, init]) => ({
    url: requestUrl(input),
    method: (init?.method ?? 'GET').toUpperCase(),
  }));
}
