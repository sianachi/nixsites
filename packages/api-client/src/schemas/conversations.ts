import { z } from 'zod';
import { groupChatSchema } from './group-chat.js';

export const conversationTurnSchema = z.object({
  id: z.uuid(),
  requestId: z.uuid(),
  status: z.enum(['running', 'completed', 'cancelled', 'interrupted', 'failed']),
  error: z.string().nullable(),
  text: z.string().default(''),
});
export const conversationSchema = z.object({
  itemId: z.uuid(),
  workspaceId: z.uuid(),
  title: z.string(),
  sourceWorkspaceIds: z.array(z.uuid()),
  petId: z.uuid(),
  revision: z.number().int().nonnegative(),
  canSend: z.boolean(),
  canEdit: z.boolean().default(false),
  turn: conversationTurnSchema.nullable(),
});
export const conversationMessageSchema = z.object({
  id: z.uuid(),
  role: z.enum(['user', 'assistant', 'system']),
  text: z.string(),
  seq: z.string(),
  createdAt: z.string(),
  authorId: z.uuid().nullable(),
  // The workspaces an assistant reply was answered from; absent on older replies.
  sourceWorkspaceIds: z.array(z.uuid()).nullish(),
});
export const conversationMessagesSchema = z.object({
  items: z.array(conversationMessageSchema),
  nextCursor: z.string().nullable(),
});
export const chatListSchema = z.object({
  items: z.array(
    z.object({
      itemId: z.uuid(),
      kind: z.enum(['chat_note', 'group_chat', 'thread']),
      title: z.string().nullable(),
      /** Only an unlocked group chat in the signed-in app has a participant list. */
      participants: groupChatSchema.nullish(),
      /** The item's last change, including the newest group or thread message. */
      updatedAt: z.iso.datetime({ offset: true }),
      /** A group or thread with a message notification the caller has not read. */
      unread: z.boolean().default(false),
    }),
  ),
  nextCursor: z.string().nullable(),
});
export const createConversationInputSchema = z.object({
  title: z.string().trim().min(1).max(240),
  parentId: z.uuid().nullable(),
  sourceWorkspaceIds: z.array(z.uuid()).min(1),
  petId: z.uuid(),
  groupId: z.uuid().optional(),
  acknowledgeSharedSources: z.boolean().optional(),
  messages: z.array(conversationMessageSchema.pick({ role: true, text: true })).optional(),
});
export type Conversation = z.infer<typeof conversationSchema>;
export type ConversationMessage = z.infer<typeof conversationMessageSchema>;
export type ConversationMessages = z.infer<typeof conversationMessagesSchema>;
export type ChatList = z.infer<typeof chatListSchema>;
export type CreateConversationInput = z.infer<typeof createConversationInputSchema>;
