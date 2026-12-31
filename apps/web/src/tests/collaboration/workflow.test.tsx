import {
  createNixClient,
  type ActivityEntry,
  type CollaborationInfo,
  type Workspace,
} from '@nix/api-client';
import { StatusLine, UndoProvider } from '@nix/ui';
import { STUB_WORKSPACE } from '@nix/web-foundation/testing/api-stub';
import {
  CapabilitiesProvider,
  NO_CAPABILITIES,
} from '@nix/web-platform/session/capabilities-context';
import { ItemOpeningContext } from '@nix/web-platform/api/item-opening';
import { VisitBanner } from '../../collaboration/visit-banner';
import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import { WorkspaceProvider } from '@nix/web-workspaces/workspaces/workspace-context';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { reportBodyChange } from '@nix/web-editor/editor/body-changes';
import { receivedCollaboration } from '../../collaboration/use-collaboration';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter, Routes, Route } from 'react-router';
import { it, expect } from 'vitest';
import { Activity } from '../../collaboration/activity';
import { ActivityDigest, groupActivity, summarize } from '../../collaboration/activity-digest';
import { ReviewPanel, useReviewDraft } from '../../collaboration/review-panel';
import { ThreadActions } from '../../collaboration/thread-actions';

const workspace: Workspace = {
  ...STUB_WORKSPACE,
  kind: 'shared',
  membershipLocked: false,
  collaboration: true,
};
const itemId = 'a0000000-0000-4000-8000-000000000001';
const threadId = 'a0000000-0000-4000-8000-000000000002';
const person = 'a0000000-0000-4000-8000-000000000003';
const eventId = 'a0000000-0000-4000-8000-000000000004';
const reviewer = 'a0000000-0000-4000-8000-000000000005';
const when = '2026-10-02T10:00:00Z';
const noop = () => undefined;
const entry: ActivityEntry = {
  itemId,
  threadId,
  id: eventId,
  seq: 18,
  kind: 'assign',
  actorId: person,
  actor: 'James',
  title: 'Pilot proposal',
  detail: 'Check the price',
  taskId: null,
  reviewId: null,
  headSeq: null,
  createdAt: when,
  dueAt: null,
  targets: ['Sarah'],
  mentioned: false,
  directed: true,
  following: false,
  unseen: true,
  done: false,
  snoozedUntil: null,
  resolved: false,
};
const thread = {
  threadId,
  assignmentId: eventId,
  assigneeId: reviewer,
  assignee: 'Sarah',
  dueAt: null,
  taskId: null,
  following: false,
  acknowledged: false,
  acknowledgements: 0,
};
const info: CollaborationInfo = {
  version: 'current',
  headSeq: 12,
  following: false,
  canComment: true,
  canEdit: true,
  canManage: false,
  threads: [thread],
  status: 'pending',
  review: {
    itemId,
    id: eventId,
    requesterId: person,
    reviewers: [reviewer],
    reviewerNames: ['Sarah'],
    reviewerNotes: ['Please check the start time.'],
    approved: [],
    changes: [],
    version: 'current',
    headSeq: 12,
    dueAt: null,
    detail: 'Sign off the pilot',
  },
};
function setup(
  initial: ReactNode,
  options: {
    status?: CollaborationInfo['status'];
    reviewId?: string;
    fail?: boolean;
    refuseUndo?: boolean;
    more?: boolean;
    requests?: boolean;
    canComment?: boolean;
    entry?: ActivityEntry;
    canEdit?: boolean;
    canManage?: boolean;
    membershipLocked?: boolean;
    canManageMembers?: boolean;
  } = {},
) {
  const calls: { url: URL; body: unknown }[] = [];
  let refuseUndo = options.refuseUndo;
  let fail = options.fail;
  const user = userEvent.setup();
  const client = createNixClient({
    baseUrl: 'https://nix.test',
    tokens: {
      getAccessToken: () => Promise.resolve(null),
      refreshAccessToken: () => Promise.resolve(null),
    },
    fetch: (input, init) =>
      Promise.resolve().then(() => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        const body =
          typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
        const path = url.pathname;
        calls.push({ url, body });
        if (path.endsWith('/activity')) {
          if (fail) {
            fail = false;
            return Response.json({ title: 'Unavailable' }, { status: 503 });
          }
          const older = url.searchParams.has('before');
          return Response.json({
            entries: [
              older ? { ...entry, id: reviewer, seq: 17, actor: 'Eli' } : (options.entry ?? entry),
            ],
            before: options.more && !older ? 18 : null,
            requests: options.requests
              ? [{ id: eventId, name: 'Ava', principalId: person, createdAt: when }]
              : [],
            canManage: options.requests ?? false,
            canComment: options.canComment ?? true,
          });
        }
        if (path.endsWith('/me'))
          return Response.json({
            id: reviewer,
            tenantId: person,
            displayName: 'Sarah',
            email: null,
            isTenantAdministrator: false,
          });
        if (
          path.endsWith('/members') ||
          path.endsWith('/invitations') ||
          path.endsWith('/invitees')
        )
          return Response.json({ items: [], nextCursor: null });
        if (path.endsWith('/principals'))
          return Response.json({
            items: [{ principalId: person, displayName: 'James', kind: 'user' }],
            nextCursor: null,
          });
        if (path.endsWith('/replies'))
          return Response.json({
            id: threadId,
            anchorStart: null,
            anchorEnd: null,
            quote: null,
            resolvedAt: null,
            resolvedBy: null,
            resolvedByName: null,
            comments: [],
          });
        if (path.endsWith('/access-requests')) return new Response(null, { status: 204 });
        if (path.endsWith('/public-link'))
          return Response.json({ title: 'No link yet' }, { status: 404 });
        if (path.endsWith('/collaboration') && !body)
          return Response.json({
            ...info,
            review: info.review ? { ...info.review, id: options.reviewId ?? info.review.id } : null,
            canEdit: options.canEdit ?? info.canEdit,
            canManage: options.canManage ?? info.canManage,
            status: options.status ?? info.status,
          });
        if (
          refuseUndo &&
          path.endsWith('/collaboration') &&
          body &&
          typeof body === 'object' &&
          'action' in body &&
          body.action === 'unfollow'
        ) {
          refuseUndo = false;
          return Response.json({ code: 'conflict', detail: 'Changed elsewhere.' }, { status: 409 });
        }
        if (path.endsWith('/collaboration'))
          return Response.json({ eventId, taskId: null, hasAccess: null });
        throw new Error(path);
      }),
  });
  const view = (children: ReactNode) => (
    <MemoryRouter initialEntries={['/w/' + workspace.id]}>
      <ApiClientOverrideProvider client={client}>
        <UndoProvider>
          <Routes>
            <Route
              path="/w/:workspaceId"
              element={
                <WorkspaceProvider
                  state={{
                    status: 'ready',
                    workspaces: [
                      {
                        ...workspace,
                        membershipLocked: options.membershipLocked ?? workspace.membershipLocked,
                        canManageMembers: options.canManageMembers ?? workspace.canManageMembers,
                      },
                    ],
                    error: null,
                    reload: noop,
                    workspaceCreated: noop,
                    workspaceUpdated: noop,
                    workspaceRemoved: noop,
                  }}
                >
                  {children}
                </WorkspaceProvider>
              }
            />
          </Routes>
        </UndoProvider>
      </ApiClientOverrideProvider>
    </MemoryRouter>
  );
  const mounted = render(view(initial));
  return {
    calls,
    user,
    change: (next: ReactNode) => {
      mounted.rerender(view(next));
    },
    writes: () => calls.filter((c) => c.body).map((c) => c.body),
  };
}
const action = (name: string) => screen.findByRole('button', { name });
const actions = (state = info) => (
  <ThreadActions itemId={itemId} threadId={threadId} info={state} resolved={false} />
);

it('retries a failed load, follows the deep link and appends older events exactly once', async () => {
  const { calls, user } = setup(<Activity />, { more: true, fail: true });
  await user.click(await action('Try again'));
  expect(await screen.findByRole('link', { name: /James assigned/ })).toHaveAttribute(
    'href',
    '/w/' + workspace.id + '?item=' + itemId + '&thread=' + threadId,
  );
  await user.click(await action('Load more activity'));
  expect(await screen.findByRole('link', { name: /Eli assigned/ })).toBeVisible();
  expect(screen.getAllByRole('article')).toHaveLength(2);
  expect(calls.at(-1)?.url.searchParams.get('before')).toBe('18');
  await user.selectOptions(screen.getByRole('combobox', { name: 'Show activity' }), 'decisions');
  await waitFor(() => {
    expect(calls.at(-1)?.url.searchParams.get('filter')).toBe('decisions');
  });
  expect(calls.at(-1)?.url.searchParams.has('before')).toBe(false);
});

it('allows a viewer to triage a mention without offering to reply', async () => {
  setup(<Activity />, { canComment: false });
  expect(await action('Done')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Reply' })).not.toBeInTheDocument();
});

it('replies to the right thread, snoozes only the event, and sends no accidental assignment', async () => {
  const { user, calls, writes } = setup(<Activity />);
  await user.click(await action('Reply'));
  const reply = screen.getByRole('textbox', { name: 'Reply to discussion' });
  expect(reply).toHaveFocus();
  await user.type(reply, 'Checked');
  await user.click(await action('Send reply'));
  await waitFor(() => {
    expect(calls.find((c) => c.body)?.url.pathname).toBe(
      '/api/v1/items/' + itemId + '/comments/' + threadId + '/replies',
    );
  });
  await user.click(await action('Snooze 1 hour'));
  await waitFor(() => {
    expect(writes()).toEqual([
      { body: 'Checked' },
      { action: 'snooze', eventId, dueAt: expect.any(String) as unknown },
    ]);
  });
});

it('keeps applied date and member filters discoverable when the picker closes', async () => {
  const { user, calls } = setup(<Activity />);
  const filters = await action('Filter activity by date or person');
  expect(filters).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('combobox', { name: 'Activity period' })).not.toBeInTheDocument();
  await user.click(filters);
  await user.selectOptions(screen.getByRole('combobox', { name: 'Activity period' }), '7');
  await user.click(await action('James'));
  expect(filters).toHaveAttribute('aria-expanded', 'false');
  const latest = () =>
    calls.filter((c) => c.url.pathname.endsWith('/activity')).at(-1)?.url.searchParams;
  await waitFor(() => {
    expect(latest()?.get('person')).toBe(person);
  });
  expect(latest()?.has('since')).toBe(true);
  await user.click(await action('Clear date filter'));
  await waitFor(() => {
    expect(latest()?.has('since')).toBe(false);
  });
  expect(latest()?.get('person')).toBe(person);
  await user.click(await action('Remove James'));
  await waitFor(() => {
    expect(latest()?.has('person')).toBe(false);
  });
});

it('expands the complete message and keeps the same inbox actions', async () => {
  const { user, writes } = setup(<Activity />, {
    entry: { ...entry, detail: 'Check the full quote. '.repeat(45) + 'Last line.' },
  });
  const more = await action('Show full message');
  expect(more).toHaveAttribute('aria-expanded', 'false');
  await user.click(more);
  expect(await action('Show less')).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByText(/Last line\.$/)).toBeVisible();
  expect(await action('Reply')).toBeEnabled();
  await user.click(await action('Show less'));
  expect(await action('Done')).toBeEnabled();
  expect(writes()).toEqual([]);
});

it('shows the workspace scope and defaults to a viewer invitation', async () => {
  const { user, writes } = setup(<Activity />, { requests: true });
  expect(await screen.findByText(/Ava requested access to the entire workspace/)).toBeVisible();
  await user.click(await action('Send invitation'));
  await waitFor(() => {
    expect(writes()).toEqual([{ action: 'invite', requestId: eventId, role: 'viewer' }]);
  });
});

it('allows declining a pending request when the workspace closes to new members', async () => {
  const { user, writes } = setup(<Activity />, { requests: true, membershipLocked: true });
  expect(await screen.findByText(/Ava requested access to the entire workspace/)).toBeVisible();
  expect(screen.getByText('This workspace is closed to new members.')).toBeVisible();
  expect(screen.queryByLabelText('Workspace role')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Send invitation' })).not.toBeInTheDocument();
  await user.click(await action('Decline'));
  await waitFor(() => {
    expect(writes()).toEqual([{ action: 'decline', requestId: eventId }]);
  });
});

it('hides earlier access requests when member management is no longer available', async () => {
  const { writes } = setup(<Activity />, { requests: true, canManageMembers: false });
  expect(await action('Done')).toBeVisible();
  expect(screen.queryByText(/Ava requested access/)).not.toBeInTheDocument();
  expect(writes()).toEqual([]);
});

it('uses the observed assignment when replacing an assignee and carries the due date', async () => {
  const { user, writes } = setup(actions());
  await user.click(await action('Reassign'));
  await user.click(await action('James'));
  await user.type(screen.getByLabelText('Due date (optional)'), '2027-01-10');
  await user.click(await action('Save assignment'));
  await waitFor(() => {
    expect(writes()).toEqual([
      {
        action: 'assign',
        threadId,
        assignmentId: eventId,
        targets: [person],
        dueAt: '2027-01-10T12:00:00.000Z',
      },
    ]);
  });
});

it('keeps a draft but prevents an old form from overwriting an incoming reassignment', async () => {
  const { user, writes, change } = setup(actions());
  await user.click(await action('Create task'));
  expect(screen.getByRole('textbox', { name: 'Task title' })).toHaveFocus();
  await user.type(screen.getByRole('textbox', { name: 'Task title' }), 'Verify the price');
  change(actions({ ...info, threads: [{ ...thread, assignmentId: itemId }] }));
  expect(await screen.findByRole('alert')).toHaveTextContent('This discussion changed');
  expect(await action('Save task')).toBeDisabled();
  expect(screen.getByRole('textbox', { name: 'Task title' })).toHaveValue('Verify the price');
  expect(writes()).toEqual([]);
});

it('retries only the refused unfollow for this thread', async () => {
  const { user, writes } = setup(
    <>
      {actions()}
      <StatusLine />
    </>,
    { refuseUndo: true },
  );
  await user.click(await action('Discussion actions'));
  await user.click(await screen.findByRole('menuitem', { name: 'Follow' }));
  await user.click(await action('Undo'));
  await user.click(await action('Retry Undo'));
  await waitFor(() => {
    expect(writes()).toEqual([
      { action: 'follow', threadId },
      { action: 'unfollow', threadId },
      { action: 'unfollow', threadId },
    ]);
  });
});

it('keeps discussion actions scoped to that thread and closes the menu on Escape', async () => {
  const { user, writes } = setup(actions());
  const trigger = await action('Discussion actions');
  await user.click(trigger);
  expect(await screen.findByRole('menuitem', { name: 'Record decision' })).toBeVisible();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
  await user.click(trigger);
  await user.click(await screen.findByRole('menuitem', { name: 'Follow' }));
  await waitFor(() => {
    expect(writes()).toEqual([{ action: 'follow', threadId }]);
  });
});

it.each([{ membershipLocked: true }, { canManageMembers: false }])(
  'keeps review management separate from workspace invitations with %j',
  async (settings) => {
    const { user, writes } = setup(<ReviewPanel itemId={itemId} />, {
      canManage: true,
      ...settings,
    });
    await user.click(await action('Share'));
    expect(await screen.findByRole('menuitem', { name: 'Send to members' })).toBeVisible();
    expect(screen.queryByRole('menuitem', { name: 'Invite to workspace' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.click(await action('Review actions'));
    expect(
      await screen.findByRole('menuitem', { name: 'Withdraw review requirement' }),
    ).toBeVisible();
    expect(writes()).toEqual([]);
  },
);

it('identifies the whole workspace and preserves a private review note on dismiss', async () => {
  const { user, writes } = setup(<ReviewPanel itemId={itemId} />, { canManage: true });
  const notes = await screen.findByRole('textbox', { name: 'Review notes' });
  await user.type(notes, 'Private review note');
  await user.click(await action('Share'));
  await user.click(await screen.findByRole('menuitem', { name: 'Invite to workspace' }));
  const dialog = await screen.findByRole('dialog', { name: `Invite to ${workspace.name}` });
  expect(dialog).toHaveTextContent('access to the entire workspace');
  expect(await action('Send invitation')).toBeDisabled();
  await user.click(within(dialog).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(dialog).not.toBeInTheDocument());
  expect(notes).toHaveValue('Private review note');
  expect(writes()).toEqual([]);
});

it('opens the public link explanation without creating a link or losing a review draft', async () => {
  const { user, writes } = setup(
    <CapabilitiesProvider value={{ ...NO_CAPABILITIES, publicLinks: true }}>
      <ReviewPanel itemId={itemId} title="Pilot proposal" />
    </CapabilitiesProvider>,
  );
  const notes = await screen.findByRole('textbox', { name: 'Review notes' });
  await user.type(notes, 'Please check the date.');
  await user.click(await action('Share'));
  expect(await screen.findByRole('menuitem', { name: 'Send to members' })).toBeVisible();
  expect(screen.queryByRole('menuitem', { name: 'Invite to workspace' })).not.toBeInTheDocument();
  await user.click(await screen.findByRole('menuitem', { name: 'Share public link…' }));
  expect(await screen.findByRole('dialog', { name: 'Share “Pilot proposal”' })).toBeVisible();
  expect(await action('Create public link')).toBeEnabled();
  await user.click(await action('Cancel'));
  expect(notes).toHaveValue('Please check the date.');
  expect(writes()).toEqual([]);
});

it('keeps notes across tool switches only for the review that was being drafted', async () => {
  function Tools({ reviewing }: { reviewing: boolean }): ReactNode {
    const draft = useReviewDraft();
    return reviewing ? <ReviewPanel itemId={itemId} draft={draft} /> : null;
  }
  const active = { reviewId: eventId };
  const { user, change, writes } = setup(<Tools reviewing />, active);
  const notes = () => screen.findByRole('textbox', { name: 'Review notes' });
  await user.type(await notes(), 'Can we confirm the quote?');
  change(<Tools reviewing={false} />);
  change(<Tools reviewing />);
  expect(await notes()).toHaveValue('Can we confirm the quote?');
  change(<Tools reviewing={false} />);
  active.reviewId = 'a0000000-0000-4000-8000-000000000006';
  change(<Tools reviewing />);
  expect(await notes()).toHaveValue('');
  expect(writes()).toEqual([]);
});

it('keeps unsent review notes private while sending a link or recording a decision', async () => {
  const { user, writes } = setup(<ReviewPanel itemId={itemId} />);
  const draft = 'Check the count with finance.';
  const notes = () => screen.findByRole('textbox', { name: 'Review notes' });
  await user.type(await notes(), draft);
  await user.click(await action('Share'));
  await user.click(await screen.findByRole('menuitem', { name: 'Send to members' }));
  await user.click(await action('James'));
  await user.click(await action('Send note link'));
  expect(await notes()).toHaveValue(draft);
  await user.click(await action('Review actions'));
  await user.click(await screen.findByRole('menuitem', { name: 'Record decision' }));
  await user.type(
    await screen.findByRole('textbox', { name: 'Decision and reason' }),
    'Send Tuesday.',
  );
  await user.click(await action('Save decision'));
  expect(await notes()).toHaveValue(draft);
  expect(writes()).toEqual([
    expect.objectContaining({ action: 'invite', detail: '' }),
    expect.objectContaining({ action: 'decision', detail: 'Send Tuesday.' }),
  ]);
  await user.click(await action('Approve version'));
  await waitFor(() => {
    expect(writes().at(-1)).toMatchObject({ action: 'approve', detail: draft });
  });
  await waitFor(() => {
    expect(screen.getByRole('textbox', { name: 'Review notes' })).toHaveValue('');
  });
  expect(screen.getByRole('status', { name: 'Review status' })).toHaveFocus();
});

it('keeps public links out of the menu when disabled or when sharing a non-note', async () => {
  const { user, change } = setup(<ReviewPanel itemId={itemId} />);
  await user.click(await action('Share'));
  expect(await screen.findByRole('menuitem', { name: 'Send to members' })).toBeVisible();
  expect(screen.queryByRole('menuitem', { name: 'Share public link…' })).not.toBeInTheDocument();
  await user.keyboard('{Escape}');
  change(
    <CapabilitiesProvider value={{ ...NO_CAPABILITIES, publicLinks: true }}>
      <ReviewPanel itemId={itemId} textNote={false} />
    </CapabilitiesProvider>,
  );
  await user.click(await action('Share'));
  expect(await screen.findByRole('menuitem', { name: 'Send to members' })).toBeVisible();
  expect(screen.queryByRole('menuitem', { name: 'Share public link…' })).not.toBeInTheDocument();
});

it('keeps viewers out of the sharing and review management menus', async () => {
  setup(
    <CapabilitiesProvider value={{ ...NO_CAPABILITIES, publicLinks: true }}>
      <ReviewPanel itemId={itemId} />
    </CapabilitiesProvider>,
    { canEdit: false },
  );
  expect(await action('Copy note link')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Share' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Review actions' })).not.toBeInTheDocument();
});

it('keeps the arrival window readable after the visible visit saves and when loading older activity', async () => {
  const arrival = { through: 18, after: 10, count: 2, more: false, contributors: ['James'] };
  const opening = {
    id: itemId,
    read: () => Promise.reject(new Error('The editor already loaded this page')),
    visit: () => arrival,
    subscribe: () => noop,
    takeBacklinks: () => null,
    takeComments: () => null,
    discard: noop,
  };
  const view = (show: boolean) => (
    <ItemOpeningContext value={opening}>
      <VisitBanner itemId={itemId} onOpen={noop} />
      {show ? <ReviewPanel itemId={itemId} /> : null}
    </ItemOpeningContext>
  );
  const { calls, user, change, writes } = setup(view(false), { more: true });
  const banner = await screen.findByRole('region', { name: 'Since your last visit' });
  expect(banner).toBeVisible();
  expect(banner).toHaveTextContent(`${String(arrival.count)} update`);
  expect(banner).toHaveTextContent(/since your last visit · James/);
  await waitFor(
    () => {
      expect(writes()).toEqual([{ action: 'visit', through: 18 }]);
    },
    { timeout: 5000 },
  );
  change(view(true));
  await user.click(await action('Load more activity'));
  expect(await screen.findByRole('link', { name: /Eli assigned/ })).toBeVisible();
  const pages = calls.filter((c) => c.url.pathname.endsWith('/activity'));
  expect(pages.map((c) => c.url.searchParams.get('after'))).toEqual(['10', '10']);
  expect(writes()).toHaveLength(1);
});

it('keeps text editing tools out of sheet, collection and canvas reviews', async () => {
  setup(<ReviewPanel itemId={itemId} textNote={false} />, { status: 'stale' });
  expect(await screen.findByText(/Earlier approvals do not cover/)).toBeVisible();
  expect(screen.queryByText(/Writing tools/i)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Compare with revision/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Start new review' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Copy page link' })).toBeVisible();
});

it('sends the response only against the displayed review and revision', async () => {
  const { user, writes } = setup(<ReviewPanel itemId={itemId} />);
  await user.type(
    await screen.findByRole('textbox', { name: 'Review notes' }),
    'Matches the budget',
  );
  await user.click(await action('Approve version'));
  await waitFor(() => {
    expect(writes()).toEqual([
      { action: 'approve', version: 'current', reviewId: eventId, detail: 'Matches the budget' },
    ]);
  });
});
it('refreshes an open review on live arrivals and body edits, keeping the reviewer’s draft', async () => {
  const { calls, user } = setup(<ReviewPanel itemId={itemId} />);
  const note = await screen.findByRole('textbox', { name: 'Review notes' });
  const reads = () =>
    calls.filter((call) => call.url.pathname.endsWith('/collaboration') && !call.body);
  await user.type(note, 'Check the numbers');
  const initialReads = reads().length;
  act(() => {
    receivedCollaboration([
      { itemId, kind: 'comment', collaboration: true },
      { itemId, kind: 'comment', collaboration: true },
      { itemId, kind: 'reminder' },
    ]);
  });
  await waitFor(() => {
    expect(reads()).toHaveLength(initialReads + 1);
  });
  expect(note).toHaveValue('Check the numbers');
  act(() => {
    reportBodyChange(itemId);
    reportBodyChange(itemId);
  });
  await waitFor(
    () => {
      expect(reads()).toHaveLength(initialReads + 2);
    },
    { timeout: 3000 },
  );
  expect(note).toHaveValue('Check the numbers');
});

it('puts publication, review and decision details first for a single note', () => {
  const entries = [
    { ...entry, kind: 'publish', headSeq: 13 },
    { ...entry, kind: 'approve', headSeq: 12, actor: 'Eli', actorId: reviewer },
    { ...entry, kind: 'decision', detail: 'Every partner needs a kit.' },
    { ...entry, kind: 'task' },
    { ...entry, kind: 'reply' },
  ];
  setup(<ActivityDigest entries={entries} more onOpen={undefined} />);
  expect(screen.getByRole('heading', { name: 'Highlights', level: 3 })).toBeVisible();
  expect(screen.getByText('James published revision 13.')).toBeVisible();
  expect(screen.getByText('Eli approved revision 12.')).toBeVisible();
  expect(screen.getByText(/Every partner needs a kit/)).toBeVisible();
  expect(screen.queryByText('Summary by note')).not.toBeInTheDocument();
  expect(screen.getByText(/Loaded so far/)).toHaveTextContent('3 other updates');
});

it('does not offer to approve an outdated review', async () => {
  setup(<ReviewPanel itemId={itemId} />, { status: 'stale' });
  expect(await screen.findByText(/Earlier approvals do not cover/)).toBeVisible();
  expect(screen.getByText('Please check the start time.')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Approve version' })).not.toBeInTheDocument();
});
it('folds bursts without hiding a mention or treating a past approval as current', () => {
  const reply = { ...entry, kind: 'reply' };
  const edit = { ...entry, kind: 'edit', threadId: null };
  const rows = [
    reply,
    { ...reply, mentioned: true },
    reply,
    edit,
    edit,
    { ...edit, createdAt: '2026-10-02T09:12:30Z' },
    { ...entry, kind: 'approve' },
  ];
  expect(groupActivity(rows).map((group) => group.earlier.length)).toEqual([1, 0, 1, 0, 0]);
  expect(summarize(rows)).toBe('1 contributor · 2 editing sessions · 3 comments · 1 approval');
});
