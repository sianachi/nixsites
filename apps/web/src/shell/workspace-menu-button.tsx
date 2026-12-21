import { Avatar, Icon, Menu, Text, cn, focusRing, inkWashStates } from '@nix/ui';
import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';

import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { WorkspaceLockMark } from '@nix/web-workspaces/workspaces/workspace-lock-mark';
import { useWorkspaceMenuEntries } from '@nix/web-workspaces/workspaces/workspace-switcher';

/** One workspace switcher shared by the title bar and the open drawer. */
export function WorkspaceMenuButton({
  onNavigate,
}: {
  readonly onNavigate?: () => void;
}): ReactNode {
  const { workspace } = useWorkspace();
  const menu = useWorkspaceMenuEntries(onNavigate);
  return (
    <>
      <Menu label="Switch workspace" items={menu.entries}>
        {(trigger) => (
          <button
            {...trigger}
            type="button"
            title={workspace.name}
            className={cn(
              'flex min-h-(--control-md) min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-foreground pointer-coarse:min-h-(--control-lg)',
              inkWashStates,
              focusRing,
            )}
          >
            <Avatar
              name={workspace.name}
              size="md"
              className="rounded-md border-0 bg-accent-fill text-background max-sm:size-7"
            />
            <Text as="span" variant="bodySmall" className="font-semibold" truncate>
              {workspace.name}
            </Text>
            <WorkspaceLockMark workspace={workspace} />
            <Icon icon={ChevronDown} size="sm" className="shrink-0 text-muted" />
          </button>
        )}
      </Menu>
      {menu.dialogs}
    </>
  );
}
