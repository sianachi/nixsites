import { z } from 'zod';
import { currentPrincipalSchema } from './current-principal.js';
import { workspaceSchema } from './workspaces.js';
import { cursorPageSchema } from './pagination.js';
import { uiSettingsResponseSchema } from './ui-settings.js';
import { petSettingsResponseSchema } from './pets.js';
import { workspaceArrangementResponseSchema } from './workspace-arrangement.js';
import { shelfSchema } from './bookmarks.js';
import { notificationsPageResponseSchema } from './notifications.js';
import { workspaceOpenSchema } from './workspace-open.js';

export const appBootstrapSchema = z
  .object({
    principal: currentPrincipalSchema,
    workspaces: cursorPageSchema(workspaceSchema),
    uiSettings: uiSettingsResponseSchema,
    petSettings: petSettingsResponseSchema,
    arrangement: workspaceArrangementResponseSchema,
    bookmarks: shelfSchema.nullable(),
    inbox: notificationsPageResponseSchema,
    initialWorkspace: workspaceOpenSchema.nullable(),
  })
  .superRefine(({ workspaces, initialWorkspace }, context) => {
    if (
      workspaces.items.length > 50 ||
      (initialWorkspace &&
        !workspaces.items.some(
          (row) =>
            row.id === initialWorkspace.workspace.id &&
            row.pendingInvitationId === null &&
            row.lifecycleState === 'active' &&
            (!row.passwordProtected || row.unlockedUntil),
        ))
    ) {
      context.addIssue({ code: 'custom', message: 'Unexpected initial workspace.' });
    }
  });
export type AppBootstrap = z.infer<typeof appBootstrapSchema>;
