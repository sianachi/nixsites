import { z } from 'zod';
import { itemSchema } from './item.js';
import { messagePetStateSchema } from './messages.js';

export const messageThreadSchema = z
  .object({
    selectedId: z.uuid(),
    root: itemSchema,
    groupCreatorId: z.uuid().nullish(),
    replies: z
      .array(
        z.object({
          id: z.uuid(),
          createdAt: z.iso.datetime({ offset: true }),
          message: z.string().nullish(),
        }),
      )
      .max(300),
    older: z.boolean(),
    turns: z
      .array(
        z.object({
          messageId: z.uuid(),
          pets: z.array(messagePetStateSchema).max(20),
        }),
      )
      .max(301),
  })
  .superRefine(({ root, replies, older, turns }, context) => {
    const ids = new Set([root.id, ...replies.map((row) => row.id)]);
    if (
      (root.type !== 'message' && root.type !== 'chat') ||
      ids.size !== replies.length + 1 ||
      (older && replies.length !== 300) ||
      turns.some((row) => !ids.has(row.messageId)) ||
      new Set(turns.map((row) => row.messageId)).size !== turns.length
    ) {
      context.addIssue({ code: 'custom', message: 'Invalid message thread.' });
    }
  });
export type MessageThread = z.infer<typeof messageThreadSchema>;
