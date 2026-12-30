import {
  createNixClient,
  type ActivityEntry,
  type CollaborationInfo,
  type Workspace,
} from '@nix/api-client';
import { within } from '@testing-library/dom';
import { ThreadCard } from '../panel/comment-thread-card';
import { useMemo, type ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import { WorkspaceProvider } from '@nix/web-workspaces/workspaces/workspace-context';
import { Activity } from './activity';
import { ReviewPanel } from './review-panel';
import { ThreadActions } from './thread-actions';

export default { title: 'Nix/Collaboration', parameters: { layout: 'fullscreen' } };

const workspace: Workspace = {
  id: 'a0000000-0000-4000-8000-000000000010',
  name: 'Product design',
  kind: 'shared',
  storageUsedBytes: 0,
  storageQuotaBytes: 0,
  versionRetentionDays: 90,
  createdAt: '2026-01-12T08:00:00Z',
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
const note = 'a0000000-0000-4000-8000-000000000001';
const threadId = 'a0000000-0000-4000-8000-000000000002';
const author = 'a0000000-0000-4000-8000-000000000003';
const assignment = 'a0000000-0000-4000-8000-000000000004';
const me = 'a0000000-0000-4000-8000-000000000005';
const noop = () => undefined;
const entry: ActivityEntry = {
  seq: 3,
  id: assignment,
  itemId: note,
  title: 'Spring pilot',
  actorId: author,
  actor: 'James',
  kind: 'assign',
  threadId,
  detail: 'Can we confirm the quote covers all twelve partners?',
  taskId: null,
  reviewId: null,
  headSeq: null,
  createdAt: '2026-12-30T11:00:00Z',
  dueAt: '2027-01-05T12:00:00Z',
  targets: ['Sarah'],
  mentioned: false,
  directed: true,
  following: false,
  unseen: true,
  done: false,
  snoozedUntil: null,
  resolved: false,
};
const history: ActivityEntry[] = [
  {
    ...entry,
    kind: 'decision',
    seq: 5,
    id: author,
    actor: 'Sarah',
    actorId: me,
    targets: [],
    dueAt: null,
    detail: 'We chose the second quote because it covers all twelve partners.',
  },
  {
    ...entry,
    kind: 'reply',
    seq: 4,
    id: threadId,
    actor: 'Sarah',
    actorId: me,
    targets: [],
    dueAt: null,
    detail: 'Yes, the second quote includes everyone.',
  },
  entry,
];
const info: CollaborationInfo = {
  version: 'latest',
  headSeq: 12,
  canComment: true,
  canEdit: true,
  canManage: false,
  following: false,
  threads: [
    {
      threadId,
      assignmentId: assignment,
      assigneeId: me,
      assignee: 'Sarah',
      dueAt: entry.dueAt,
      taskId: null,
      following: true,
      acknowledged: false,
      acknowledgements: 0,
    },
  ],
  status: 'pending',
  review: {
    id: author,
    itemId: note,
    headSeq: 12,
    version: 'latest',
    requesterId: author,
    reviewers: [me],
    reviewerNames: ['Sarah'],
    reviewerNotes: [''],
    approved: [],
    changes: [],
    detail: 'Please check the revised budget.',
    dueAt: entry.dueAt,
  },
};

type Mode =
  | 'inbox'
  | 'summary'
  | 'empty'
  | 'error'
  | 'review'
  | 'assignment'
  | 'discussion'
  | 'access'
  | 'stale'
  | 'narrow';
function Preview({ mode }: { mode: Mode }): ReactNode {
  const client = useMemo(
    () =>
      createNixClient({
        baseUrl: 'https://nix.invalid',
        tokens: {
          getAccessToken: () => Promise.resolve(null),
          refreshAccessToken: () => Promise.resolve(null),
        },
        fetch: (input, init) =>
          Promise.resolve().then(() => {
            const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
            if (mode === 'error')
              return Response.json({ title: 'Workspace unavailable' }, { status: 503 });
            if (init?.method === 'POST')
              return Response.json({ taskId: null, eventId: assignment, hasAccess: null });
            if (path.endsWith('/me'))
              return Response.json({
                id: me,
                displayName: 'Sarah',
                tenantId: workspace.id,
                email: null,
                isTenantAdministrator: false,
              });
            if (path.endsWith('/principals'))
              return Response.json({
                items: [{ principalId: author, displayName: 'James', kind: 'user' }],
                nextCursor: null,
              });
            if (path.endsWith('/activity'))
              return Response.json({
                entries:
                  mode === 'empty' ? [] : mode === 'inbox' || mode === 'access' ? [entry] : history,
                before: null,
                canManage: mode === 'access',
                requests:
                  mode === 'access'
                    ? [
                        {
                          id: author,
                          principalId: author,
                          name: 'James',
                          createdAt: entry.createdAt,
                        },
                      ]
                    : [],
                canComment: true,
              });
            return Response.json(
              mode === 'stale' ? { ...info, status: 'stale', headSeq: 13 } : info,
            );
          }),
      }),
    [mode],
  );
  return (
    <ApiClientOverrideProvider client={client}>
      <MemoryRouter initialEntries={['/w/' + workspace.id]}>
        <Routes>
          <Route
            path="/w/:workspaceId"
            element={
              <WorkspaceProvider
                state={{
                  status: 'ready',
                  error: null,
                  workspaces: [workspace],
                  reload: noop,
                  workspaceCreated: noop,
                  workspaceRemoved: noop,
                  workspaceUpdated: noop,
                }}
              >
                <div className="flex max-w-md flex-col gap-3 bg-surface p-3">
                  {mode === 'review' || mode === 'stale' || mode === 'narrow' ? (
                    <div
                      className={
                        mode === 'narrow'
                          ? 'flex max-w-64 flex-col gap-3'
                          : 'flex max-w-xs flex-col gap-3'
                      }
                    >
                      <ReviewPanel itemId={note} />
                    </div>
                  ) : mode === 'discussion' ? (
                    <div className="max-h-48 max-w-64 overflow-y-auto p-1">
                      <ThreadCard
                        workflow={info}
                        itemId={note}
                        me={me}
                        active
                        canComment
                        detached={false}
                        canJump={false}
                        act={() => Promise.resolve(true)}
                        thread={{
                          id: threadId,
                          anchorStart: null,
                          anchorEnd: null,
                          quote: null,
                          resolvedAt: null,
                          resolvedBy: null,
                          resolvedByName: null,
                          comments: [entry, history[1] ?? entry].map((row) => ({
                            id: row.id,
                            authorId: row.actorId,
                            authorName: row.actor,
                            importedAuthor: null,
                            body: row.detail ?? '',
                            mentionIds: [],
                            createdAt: row.createdAt,
                            editedAt: null,
                            deleted: false,
                          })),
                        }}
                      />
                    </div>
                  ) : mode === 'assignment' ? (
                    <ThreadActions itemId={note} threadId={threadId} info={info} resolved={false} />
                  ) : (
                    <Activity initialFilter={mode === 'summary' ? 'activity' : 'inbox'} />
                  )}
                </div>
              </WorkspaceProvider>
            }
          />
        </Routes>
      </MemoryRouter>
    </ApiClientOverrideProvider>
  );
}

export const Inbox = { render: (): ReactNode => <Preview mode="inbox" /> };
export const CatchUp = { render: (): ReactNode => <Preview mode="summary" /> };
export const Review = { render: (): ReactNode => <Preview mode="review" /> };
export const Assignment = { render: (): ReactNode => <Preview mode="assignment" /> };
export const StaleReview = { render: (): ReactNode => <Preview mode="stale" /> };
export const AccessRequest = { render: (): ReactNode => <Preview mode="access" /> };
export const NarrowReview = {
  render: (): ReactNode => <Preview mode="narrow" />,
  play: async ({ canvasElement }: { readonly canvasElement: HTMLElement }): Promise<void> => {
    const canvas = within(canvasElement);
    const approve = await canvas.findByRole('button', { name: 'Approve version' });
    const changes = canvas.getByRole('button', { name: 'Request changes' });
    if ([approve, changes].some((button) => button.scrollWidth > button.clientWidth + 1))
      throw new Error('A review action overflows its button.');
  },
};
export const NarrowDiscussion = {
  render: (): ReactNode => <Preview mode="discussion" />,
  play: ({ canvasElement }: { readonly canvasElement: HTMLElement }): void => {
    const canvas = within(canvasElement);
    const reply = canvas.getByRole('textbox', { name: 'Reply' });
    const actions = canvas.getByRole('button', { name: 'Discussion actions' });
    if (reply.getBoundingClientRect().top < actions.getBoundingClientRect().bottom)
      throw new Error('The reply field covers the discussion.');
  },
};
export const Empty = { render: (): ReactNode => <Preview mode="empty" /> };
export const Unavailable = { render: (): ReactNode => <Preview mode="error" /> };
