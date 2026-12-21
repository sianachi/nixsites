import type { ReactNode } from 'react';

import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { DailyNotesSection } from '@nix/web-settings/settings/daily-notes/daily-notes-section';
import { DailyNotesSwitch } from '@nix/web-settings/settings/daily-notes/daily-notes-switch';
import { SkillLibrary } from '@nix/web-settings/settings/skills/skill-library';
import { WorkspaceManagementSection } from '@nix/web-workspaces/workspaces/workspace-management-section';

export function WorkspaceDetails(): ReactNode {
  // The normal switch links to the open workspace's Settings tab. In a different workspace
  // show that form in place so changing a daily note preference never switches the editor.
  const { directoryWorkspaceId } = useWorkspace();
  return (
    <WorkspaceManagementSection
      dailyNotesSwitch={directoryWorkspaceId ? <DailyNotesSection /> : <DailyNotesSwitch />}
      skills={<SkillLibrary scope="workspace" />}
    />
  );
}
