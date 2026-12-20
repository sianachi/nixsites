import { z } from 'zod';
import { itemSchema } from './item.js';

const node = itemSchema
  .pick({
    id: true,
    parentId: true,
    type: true,
    title: true,
    seq: true,
    hasChildren: true,
    lifecycleState: true,
    noDelete: true,
    noChildren: true,
    collaboration: true,
    managedBy: true,
    defaultViewKind: true,
  })
  .extend({ hideChildren: z.boolean().nullable() });

export const itemPathSchema = z
  .object({
    workspaceId: z.uuid(),
    path: z.array(node).min(1).max(32),
    truncated: z.boolean(),
    siblings: z.array(node).max(400),
    nextCursor: z.string().min(1).nullable(),
  })
  .superRefine(({ path, siblings, truncated, nextCursor }, context) => {
    const parents = new Set(path.flatMap((row) => (row.parentId ? [row.parentId] : [])));
    if (
      new Set(path.map((row) => row.id)).size !== path.length ||
      path.some(
        (row, i) => row.lifecycleState !== 'active' || (i > 0 && row.parentId !== path[i - 1]?.id),
      ) ||
      (truncated
        ? path.length !== 32 ||
          !path[0]?.parentId ||
          path.some((row) => row.id === path[0]?.parentId)
        : path[0]?.parentId !== null) ||
      (nextCursor && siblings.length !== 400) ||
      siblings.some(
        (row) => row.lifecycleState !== 'active' || !row.parentId || !parents.has(row.parentId),
      ) ||
      new Set(siblings.map((row) => row.id)).size !== siblings.length
    ) {
      context.addIssue({ code: 'custom', message: 'Unexpected tree path.' });
    }
  });

export type ItemPath = z.infer<typeof itemPathSchema>;
