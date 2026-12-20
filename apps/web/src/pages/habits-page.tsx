import { Text } from '@nix/ui';
import type { ReactNode } from 'react';
import { paneScroller } from '@nix/web-foundation/layout/regions';
import { useDocumentTitle } from '@nix/web-foundation/lib/use-document-title';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { DayReadsContext, useWorkspaceDay } from '../productivity/day-reads';
import { WorkspaceHabits } from '../productivity/workspace-habits';

export function HabitsPage(): ReactNode {
  const { workspace, workspaceId } = useWorkspace();
  const { reads } = useWorkspaceDay(workspaceId);
  useDocumentTitle('Habits', workspace.name);
  return (
    <div className={`${paneScroller} flex min-w-0 flex-col gap-6 p-3 sm:p-4`}>
      <header className="flex flex-col gap-1">
        <Text as="h1" variant="h3">
          Habits
        </Text>
        <Text variant="body" tone="muted">
          All your habits, wherever they live.
        </Text>
      </header>
      <Text as="h2" variant="h6" className="sr-only">
        Workspace habits
      </Text>
      <DayReadsContext value={reads}>
        <WorkspaceHabits key={workspaceId} />
      </DayReadsContext>
    </div>
  );
}
