import { z } from 'zod';
import { commentsResponseSchema } from './comments.js';
import { itemSchema } from './item.js';
import { itemLockSchema } from './locks.js';
import { cursorPageSchema } from './pagination.js';
import { effectiveSchemaSchema } from './structure.js';
import { containerViewConfigurationsSchema } from './views.js';

// Mirrors Core's ReviewablePage. Visit history applies to every reviewable page,
// independently of whether the item has a note comment snapshot.
export function supportsReview(type: string | undefined): boolean {
  return type === 'note' || type === 'folder' || type === 'spreadsheet' || type === 'canvas';
}

export const itemOpenSchema = z
  .object({
    item: itemSchema,
    lock: itemLockSchema,
    children: cursorPageSchema(itemSchema).nullable(),
    schema: effectiveSchemaSchema.nullable(),
    views: containerViewConfigurationsSchema.nullable(),
    backlinks: z
      .object({ count: z.number().int().min(0).max(25), truncated: z.boolean() })
      .nullable(),
    comments: commentsResponseSchema.nullable(),
    commentsDeferred: z.boolean(),
    activity: z
      .object({
        through: z.number().int().positive(),
        after: z.number().int().nonnegative().optional(),
        count: z.number().int().min(1).max(50),
        more: z.boolean(),
        contributors: z.array(z.string()).max(5),
      })
      .nullish(),
  })
  .superRefine((value, context) => {
    const closed = value.lock.locked && value.lock.unlockedUntil === null;
    const sections = [value.children, value.schema, value.views, value.backlinks];
    if (sections.some((section) => (section === null) !== closed)) {
      context.addIssue({
        code: 'custom',
        message: 'An item needs all its open sections or a closed lock.',
      });
    }
    if (
      value.children &&
      (value.children.items.length > 200 ||
        value.children.items.some(
          (row) => row.parentId !== value.item.id || row.workspaceId !== value.item.workspaceId,
        ))
    ) {
      context.addIssue({ code: 'custom', message: 'Unexpected children in the initial page.' });
    }
    const needsComments = !closed && value.item.type === 'note';
    if (value.activity && (closed || !supportsReview(value.item.type))) {
      context.addIssue({
        code: 'custom',
        message: 'Only an open reviewable page may include a visit summary.',
      });
    }
    if (
      Number(value.comments !== null) + Number(value.commentsDeferred) !==
      Number(needsComments)
    ) {
      context.addIssue({ code: 'custom', message: 'Inconsistent initial comment state.' });
    }
  });
export type ItemOpen = z.infer<typeof itemOpenSchema>;
