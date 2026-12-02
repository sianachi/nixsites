import { Icon, Menu, Text, cn, focusRing } from '@nix/ui';
import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';

import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { WorkspaceLockMark } from '@nix/web-workspaces/workspaces/workspace-lock-mark';
import { useWorkspaceMenuEntries } from '@nix/web-workspaces/workspaces/workspace-switcher';

/**
 * The current workspace's name in the phone's top row, and the way to another. The same menu the
 * desktop title row opens, so it is one tap away on every page instead of inside the account menu.
 */
export function PhoneWorkspaceSwitch(): ReactNode {
  const { workspace } = useWorkspace();
  const menu = useWorkspaceMenuEntries();
  return (
    <>
      <Menu label="Switch workspace" items={menu.entries}>
        {(trigger) => (
          <button
            {...trigger}
            type="button"
            className={cn(
              'flex h-(--control-lg) min-w-0 items-center gap-1 rounded-full border border-divider bg-background/75 px-3 text-foreground shadow-md backdrop-blur-md active:bg-foreground/10',
              focusRing,
            )}
          >
            <Text as="span" variant="bodySmall" truncate>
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
