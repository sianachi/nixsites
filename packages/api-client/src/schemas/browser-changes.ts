import { z } from 'zod';

const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const cursor = z.strictObject({ itemId: z.uuid(), revision });

export const changeRequestSchema = z
  .strictObject({
    inbox: revision.nullable(),
    unread: z.number().int().nonnegative().max(2147483647).nullable(),
    comments: z.array(cursor).max(4),
  })
  .refine(
    (request) =>
      (request.inbox === null) === (request.unread === null) &&
      (request.inbox !== null || request.comments.length > 0) &&
      new Set(request.comments.map((entry) => entry.itemId)).size === request.comments.length,
  );

export const changeFrameSchema = z.strictObject({
  state: z.enum(['ok', 'renew', 'ended']),
  inbox: revision.nullable(),
  comments: z.array(cursor).max(4),
  denied: z.array(z.uuid()).max(4),
});

export type ChangeRequest = z.infer<typeof changeRequestSchema>;
export type ChangeFrame = z.infer<typeof changeFrameSchema>;
