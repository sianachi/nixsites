import { z } from 'zod';
import type { components } from '../generated/api.js';
import {
  defineCommand,
  defineQuery,
  type CommandEndpoint,
  type QueryEndpoint,
} from '../endpoints.js';
import { noContentSchema } from '../schemas/index.js';

const address = z.object({
  workspaceId: z.uuid(),
  kind: z.enum(['direct', 'group', 'thread', 'pet']),
  conversationId: z.uuid(),
  messageId: z.string().min(1),
});
const timestamp = z.iso.datetime({ offset: true }).nullable();
const row = address.extend({
  id: z.uuid(),
  bookmarkedAt: timestamp,
  remindAt: timestamp,
  preview: z.string().nullable(),
  position: z.number().int().positive().nullable(),
});
const page = z.object({ items: z.array(row), before: z.uuid().nullable() }) satisfies z.ZodType<
  components['schemas']['ChatFollowUpPage']
>;

export type ChatAddress = z.infer<typeof address>;
export type ChatFollowUp = z.infer<typeof row>;
export type ChatChange =
  | { readonly action: 'remind'; readonly remindAt: string }
  | { readonly action: 'bookmark' | 'unbookmark' | 'cancel' };

const path = '/api/v1/me/chat-follow-ups';
const prefix = ['me', 'chat-follow-ups'] as const;

export function list(before?: string): QueryEndpoint<z.infer<typeof page>> {
  return defineQuery({
    operation: 'chatFollowUps.list',
    path,
    query: { before },
    schema: page,
    cacheKey: [...prefix, before ?? ''],
    retain: false,
  });
}

export function change(target: ChatAddress, change: ChatChange): CommandEndpoint<undefined> {
  // A caller can pass a preview row. Only the address belongs in the request.
  const { workspaceId, kind, conversationId, messageId } = target;
  const body = {
    target: { workspaceId, kind, conversationId, messageId },
    action: change.action,
    ...(change.action === 'remind' ? { remindAt: change.remindAt } : {}),
  } satisfies components['schemas']['ChatFollowUpRequest'];
  return defineCommand({
    operation: 'chatFollowUps.change',
    method: 'PUT',
    path,
    body,
    schema: noContentSchema,
    invalidates: [prefix],
  });
}
