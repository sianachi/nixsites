import { z } from 'zod';
import { workspaceSchema } from './workspaces.js';
import { itemSchema } from './item.js';
import { cursorPageSchema } from './pagination.js';

export const workspaceOpenSchema = z
  .object({
    workspace: workspaceSchema,
    roots: cursorPageSchema(itemSchema),
    petRunsDisabled: z.boolean(),
  })
  .superRefine(({ workspace, roots }, context) => {
    if (
      workspace.pendingInvitationId ||
      (workspace.passwordProtected && !workspace.unlockedUntil) ||
      roots.items.length > 200 ||
      roots.items.some((row) => row.workspaceId !== workspace.id || row.parentId !== null)
    ) {
      context.addIssue({ code: 'custom', message: 'Unexpected workspace root page.' });
    }
  });
export type WorkspaceOpen = z.infer<typeof workspaceOpenSchema>;
