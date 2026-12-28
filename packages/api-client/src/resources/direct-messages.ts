import { z } from 'zod';

import {
  defineCommand,
  defineQuery,
  type CommandEndpoint,
  type QueryEndpoint,
} from '../endpoints.js';
import { noContentSchema } from '../schemas/index.js';

const count = z.number().int().nonnegative();
const conversation = z.object({
  id: z.uuid(),
  otherId: z.uuid(),
  otherName: z.string(),
  updatedAt: z.iso.datetime({ offset: true }),
  preview: z.string().nullish(),
  readPosition: count,
  unread: count,
});
const message = z.object({
  id: z.uuid(),
  position: count,
  text: z.string(),
  mine: z.boolean(),
  createdAt: z.iso.datetime({ offset: true }),
});
const attachment = z.object({
  id: z.uuid(),
  messageId: z.uuid(),
  name: z.string(),
  bytes: count,
  mediaType: z.string(),
  thumbnail: z.boolean(),
});
const capability = z.object({ id: z.uuid(), url: z.url().nullish() });
const conversationList = z.object({
  items: z.array(conversation),
  before: z.string().nullish(),
  beforeId: z.uuid().nullish(),
});
const threadPage = z.object({
  conversation,
  items: z.array(message),
  attachments: z.array(attachment),
  before: count.nullish(),
});
const attachmentState = z.object({
  status: z.enum(['pending', 'ready', 'failed', 'cancelled', 'expired', 'sent']),
  failure: z.string().nullish(),
});

export type DirectConversation = z.infer<typeof conversation>;
export type DirectAttachment = z.infer<typeof attachment>;
export type DirectMessage = z.infer<typeof message>;
export type DirectMessagePage = z.infer<typeof threadPage>;

const base = (workspace: string): string =>
  `/api/v1/workspaces/${encodeURIComponent(workspace)}/direct-messages`;
const thread = (workspace: string, id: string): string =>
  `${base(workspace)}/${encodeURIComponent(id)}`;
const upload = (workspace: string, id: string, file: string): string =>
  `${thread(workspace, id)}/attachments/${encodeURIComponent(file)}`;

export function list(
  workspace: string,
  before?: string,
  beforeId?: string,
): QueryEndpoint<z.infer<typeof conversationList>> {
  return defineQuery({
    operation: 'directMessages.list',
    path: base(workspace),
    schema: conversationList,
    query: { before, beforeId },
    cacheKey: ['directMessages', workspace, before ?? '', beforeId ?? ''],
    retain: false,
  });
}

export function open(workspace: string, personId: string): CommandEndpoint<{ id: string }> {
  return defineCommand({
    operation: 'directMessages.open',
    method: 'POST',
    path: base(workspace),
    body: { personId },
    schema: z.object({ id: z.uuid() }),
  });
}

export function read(
  workspace: string,
  id: string,
  before?: number,
): QueryEndpoint<DirectMessagePage> {
  return defineQuery({
    operation: 'directMessages.read',
    path: thread(workspace, id),
    schema: threadPage,
    query: { before },
    cacheKey: ['directMessages', workspace, id, before === undefined ? '' : String(before)],
    retain: false,
  });
}

export function send(
  workspace: string,
  id: string,
  body: { readonly id: string; readonly text: string; readonly attachments: readonly string[] },
): CommandEndpoint<DirectMessage> {
  return defineCommand({
    operation: 'directMessages.send',
    method: 'POST',
    path: `${thread(workspace, id)}/messages`,
    body,
    schema: message,
    invalidates: [['directMessages', workspace]],
  });
}

export function markRead(
  workspace: string,
  id: string,
  through: number,
): CommandEndpoint<undefined> {
  return defineCommand({
    operation: 'directMessages.markRead',
    method: 'POST',
    path: `${thread(workspace, id)}/read`,
    body: { through },
    schema: noContentSchema,
    invalidates: [['directMessages', workspace]],
  });
}

export function startAttachment(
  workspace: string,
  id: string,
  file: File,
  requestId: string,
): CommandEndpoint<z.infer<typeof capability>> {
  return defineCommand({
    operation: 'directMessages.startAttachment',
    method: 'POST',
    path: `${thread(workspace, id)}/attachments`,
    body: { id: requestId, name: file.name, bytes: file.size, mediaType: file.type },
    schema: capability,
  });
}

export function completeAttachment(
  workspace: string,
  id: string,
  file: string,
): CommandEndpoint<undefined> {
  return defineCommand({
    operation: 'directMessages.completeAttachment',
    method: 'POST',
    path: `${upload(workspace, id, file)}/complete`,
    body: {},
    schema: noContentSchema,
  });
}

export function attachmentStatus(
  workspace: string,
  id: string,
  file: string,
): QueryEndpoint<z.infer<typeof attachmentState>> {
  return defineQuery({
    operation: 'directMessages.attachmentStatus',
    path: `${upload(workspace, id, file)}/status`,
    schema: attachmentState,
    cacheKey: ['directMessages', workspace, id, file, 'status'],
    retain: false,
  });
}

export function download(
  workspace: string,
  id: string,
  file: string,
  thumbnail = false,
): QueryEndpoint<z.infer<typeof capability>> {
  return defineQuery({
    operation: 'directMessages.download',
    path: `${upload(workspace, id, file)}/download`,
    schema: capability,
    query: { thumbnail },
    cacheKey: ['directMessages', workspace, id, file, String(thumbnail)],
    retain: false,
  });
}
