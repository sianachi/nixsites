import { z } from 'zod';
import { workspaceSchema } from './workspaces.js';
import { itemSchema } from './item.js';
import { cursorPageSchema } from './pagination.js';
import { templateCatalogSchema } from './templates.js';

export const workspaceOpenSchema = z
  .object({
    workspace: workspaceSchema,
    roots: cursorPageSchema(itemSchema),
    templates: templateCatalogSchema.nullable(),
    templatesDeferred: z.boolean(),
    petRunsDisabled: z.boolean(),
  })
  .superRefine(({ workspace, roots, templates, templatesDeferred }, context) => {
    if (
      workspace.pendingInvitationId ||
      (workspace.passwordProtected && !workspace.unlockedUntil) ||
      roots.items.length > 200 ||
      roots.items.some((row) => row.workspaceId !== workspace.id || row.parentId !== null)
    ) {
      context.addIssue({ code: 'custom', message: 'Unexpected workspace root page.' });
    }
    if (templates && (templatesDeferred || templates.templates.length > 128)) {
      context.addIssue({ code: 'custom', message: 'Invalid template catalog.' });
    }
  });
export type WorkspaceOpen = z.infer<typeof workspaceOpenSchema>;
