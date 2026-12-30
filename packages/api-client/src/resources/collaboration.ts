import { z } from 'zod';
import {
  defineCommand,
  defineQuery,
  type CommandEndpoint,
  type QueryEndpoint,
} from '../endpoints.js';
import { noContentSchema } from '../schemas/index.js';
import type { components } from '../generated/api.js';

const id = z.uuid();
const date = z.iso.datetime({ offset: true });
const sequence = z.number().int().nonnegative();
const entry = z.object({
  seq: sequence,
  id,
  itemId: id,
  title: z.string(),
  actorId: id,
  actor: z.string(),
  kind: z.string(),
  threadId: id.nullable(),
  detail: z.string().nullable(),
  taskId: id.nullable(),
  reviewId: id.nullable(),
  headSeq: sequence.nullable(),
  createdAt: date,
  dueAt: date.nullable(),
  targets: z.array(z.string()),
  mentioned: z.boolean(),
  directed: z.boolean(),
  following: z.boolean(),
  unseen: z.boolean(),
  done: z.boolean(),
  snoozedUntil: date.nullable(),
  resolved: z.boolean(),
});
const page = z.object({
  entries: z.array(entry),
  before: sequence.nullable(),
  canManage: z.boolean(),
  canComment: z.boolean().default(false),
  requests: z.array(z.object({ id, principalId: id, name: z.string(), createdAt: date })),
}) satisfies z.ZodType<components['schemas']['ActivityPage']>;
const thread = z.object({
  threadId: id,
  assignmentId: id.nullable(),
  assigneeId: id.nullable(),
  assignee: z.string().nullable(),
  dueAt: date.nullable(),
  taskId: id.nullable(),
  following: z.boolean(),
  acknowledged: z.boolean(),
  acknowledgements: sequence,
});
const info = z.object({
  version: z.string(),
  headSeq: sequence.nullable(),
  following: z.boolean(),
  canComment: z.boolean(),
  canEdit: z.boolean(),
  canManage: z.boolean(),
  threads: z.array(thread),
  status: z.enum(['draft', 'pending', 'changes', 'stale', 'approved']),
  review: z
    .object({
      itemId: id,
      id,
      requesterId: id,
      reviewers: z.array(id),
      reviewerNames: z.array(z.string()),
      reviewerNotes: z.array(z.string()).default([]),
      approved: z.array(id),
      changes: z.array(id),
      version: z.string(),
      headSeq: sequence.nullable(),
      dueAt: date.nullable(),
      detail: z.string().nullable(),
    })
    .nullable(),
}) satisfies z.ZodType<components['schemas']['CollaborationInfo']>;
const result = z.object({
  eventId: id.nullable(),
  taskId: id.nullable(),
  hasAccess: z.boolean().nullable(),
}) satisfies z.ZodType<components['schemas']['CollaborationResult']>;

export type ActivityPage = z.infer<typeof page>;
export type ActivityEntry = z.infer<typeof entry>;
export type CollaborationInfo = z.infer<typeof info>;
export type ThreadInfo = z.infer<typeof thread>;
export type CollaborationResult = z.infer<typeof result>;
export type ActivityFilter =
  | 'activity'
  | 'inbox'
  | 'mentions'
  | 'assignments'
  | 'reviews'
  | 'following'
  | 'replies'
  | 'snoozed'
  | 'done'
  | 'decisions'
  | 'edits'
  | 'unseen';
export interface ActivityQuery {
  itemId?: string;
  filter?: ActivityFilter;
  before?: number;
  after?: number;
  person?: string;
  since?: string;
}
export interface CollaborationAction {
  action:
    | 'assign'
    | 'task'
    | 'acknowledge'
    | 'unacknowledge'
    | 'decision'
    | 'review'
    | 'approve'
    | 'changes'
    | 'withdraw'
    | 'invite'
    | 'checkAccess'
    | 'visit'
    | 'follow'
    | 'unfollow'
    | 'done'
    | 'restore'
    | 'snooze';
  threadId?: string;
  eventId?: string;
  targets?: string[];
  detail?: string;
  dueAt?: string | null;
  version?: string;
  reviewId?: string | null;
  through?: number;
  assignmentId?: string | null;
}
export type AccessAction =
  | { action: 'request' }
  | { action: 'decline'; requestId: string }
  | { action: 'invite'; requestId: string; role: 'viewer' | 'commenter' | 'editor' };

const prefix = ['collaboration'] as const;
const itemPath = (itemId: string) => `/api/v1/items/${encodeURIComponent(itemId)}/collaboration`;
const workspacePath = (workspaceId: string) =>
  `/api/v1/workspaces/${encodeURIComponent(workspaceId)}`;

export function read(itemId: string): QueryEndpoint<CollaborationInfo> {
  return defineQuery({
    operation: 'collaboration.read',
    path: itemPath(itemId),
    schema: info,
    cacheKey: [...prefix, itemId],
    staleAfterMs: 0,
  });
}
export function list(workspaceId: string, query: ActivityQuery = {}): QueryEndpoint<ActivityPage> {
  return defineQuery({
    operation: 'collaboration.list',
    path: `${workspacePath(workspaceId)}/activity`,
    schema: page,
    query: { ...query },
    retain: false,
  });
}
export function change(
  itemId: string,
  body: CollaborationAction,
): CommandEndpoint<CollaborationResult> {
  return defineCommand({
    operation: 'collaboration.change',
    path: itemPath(itemId),
    method: 'POST',
    body: body satisfies components['schemas']['CollaborationAction'],
    schema: result,
    invalidates: [prefix],
  });
}
export function access(workspaceId: string, body: AccessAction): CommandEndpoint<undefined> {
  return defineCommand({
    operation: 'collaboration.access',
    path: `${workspacePath(workspaceId)}/access-requests`,
    method: 'POST',
    body: body satisfies components['schemas']['AccessAction'],
    schema: noContentSchema,
    invalidates: [prefix],
  });
}
