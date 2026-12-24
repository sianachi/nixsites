import { Avatar, Button, Icon, Input, Menu, Text, type MenuEntry } from '@nix/ui';
import { Eye, EyeOff, MoreHorizontal, Pencil } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useHiddenWorkspacePreviewIds, useSetWorkspacePreviewHidden } from '../last-workspace';

import {
  formatBytes,
  type Administration,
  type Confirmation,
  type CurrentWorkspace,
} from './shared';

/** The workspace name, facts and actions. */
export function WorkspaceOverview(props: {
  readonly workspace: CurrentWorkspace;
  readonly administration: Administration;
  readonly onConfirm: (confirmation: Confirmation) => void;
}): ReactNode {
  const { workspace, administration } = props;
  const hiddenFromPreviews = useHiddenWorkspacePreviewIds().has(workspace.id);
  const setHidden = useSetWorkspacePreviewHidden();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(workspace.name);
  const input = useRef<HTMLInputElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);

  useEffect(() => {
    if (editing) input.current?.select();
    else if (returnFocus.current) {
      returnFocus.current = false;
      editButton.current?.focus();
    }
  }, [editing]);

  function stopEditing(): void {
    returnFocus.current = true;
    setEditing(false);
  }

  const actions: MenuEntry[] = [
    {
      label: hiddenFromPreviews
        ? 'Show in Quick previews on this browser'
        : 'Hide from Quick previews on this browser',
      icon: hiddenFromPreviews ? Eye : EyeOff,
      onSelect: () => {
        setHidden(workspace, !hiddenFromPreviews);
      },
    },
    ...(workspace.canLeave
      ? [
          {
            label: 'Leave workspace',
            destructive: true,
            onSelect: () => {
              props.onConfirm({ kind: 'leave' });
            },
          },
        ]
      : []),
    ...(workspace.canRename
      ? [
          {
            label: 'Archive workspace',
            destructive: true,
            onSelect: () => {
              props.onConfirm({ kind: 'archive' });
            },
          },
        ]
      : []),
  ];

  return (
    <div className="flex items-start gap-3 rounded-lg border border-accent/20 bg-surface-raised bg-linear-to-br from-accent/10 to-transparent p-3 sm:p-4">
      {editing ? null : (
        <Avatar
          name={workspace.name}
          size="md"
          className="mt-1 size-(--control-lg) rounded-card border-0 bg-accent-fill text-background"
        />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1">
          {editing ? (
            <Text id="workspace-management-heading" as="h2" variant="h3" className="sr-only">
              {workspace.name}
            </Text>
          ) : null}
          {editing ? (
            <form
              className="flex min-w-0 flex-1 flex-wrap items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const next = name.trim();
                if (next.length === 0 || next === workspace.name) {
                  stopEditing();
                  return;
                }
                void administration.rename(next).then((saved) => {
                  if (saved) stopEditing();
                });
              }}
            >
              <Input
                ref={input}
                aria-label="Workspace name"
                className="min-w-0 flex-1 basis-32"
                value={name}
                disabled={administration.working}
                onChange={(event) => {
                  setName(event.target.value);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    stopEditing();
                  }
                }}
              />
              <Button
                type="button"
                variant="ghost"
                disabled={administration.working}
                onClick={stopEditing}
              >
                Cancel
              </Button>
              <Button type="submit" variant="secondary" disabled={administration.working}>
                Save
              </Button>
            </form>
          ) : (
            <>
              <Text
                id="workspace-management-heading"
                variant="h3"
                as="h2"
                className="min-w-0 wrap-anywhere"
              >
                {workspace.name}
              </Text>
              {workspace.canRename ? (
                <Button
                  ref={editButton}
                  variant="icon"
                  aria-label="Rename workspace"
                  title="Rename workspace"
                  onClick={() => {
                    setName(workspace.name);
                    setEditing(true);
                  }}
                >
                  <Icon icon={Pencil} size="sm" />
                </Button>
              ) : null}
            </>
          )}
          <div className="ml-auto">
            <Menu label="Workspace actions" items={actions}>
              {(trigger) => (
                <Button
                  {...trigger}
                  variant="icon"
                  aria-label="Workspace actions"
                  title="Workspace actions"
                >
                  <Icon icon={MoreHorizontal} size="sm" />
                </Button>
              )}
            </Menu>
          </div>
        </div>
        <Text variant="note" tone="muted">
          {workspace.kind === 'shared' ? 'Shared' : 'Personal'}
          {' · '}
          {workspace.versionRetentionDays} days history
          {' · '}
          {formatBytes(workspace.storageUsedBytes)} of files
          {' · '}
          created {new Date(workspace.createdAt).toLocaleDateString()}
        </Text>
      </div>
    </div>
  );
}
