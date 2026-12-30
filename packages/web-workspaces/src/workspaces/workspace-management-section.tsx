import { Button, Dialog, Icon, Text, cn, focusRingInset, inkWashStates } from '@nix/ui';
import {
  Bot,
  ChevronRight,
  FilePlus2,
  Link2,
  LockKeyhole,
  Plus,
  UserPlus,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';

import { PartialNotice } from '@nix/web-foundation/components/states/status-panels';
import { publishNotice } from '@nix/web-foundation/lib/notices';
import { ConfirmationDialog } from './settings/confirmation-dialog';
import { InviteSection } from './settings/invite-section';
import { ItemDefaultsSwitches } from './settings/item-defaults-switches';
import { PeopleList } from './settings/people-list';
import type { Confirmation } from './settings/shared';
import { SharingSwitches } from './settings/sharing-switches';
import { WorkspacePasswordSection } from './settings/workspace-password-section';
import { WorkspaceOverview } from './settings/workspace-overview';
import { useWorkspace } from './workspace-context';
import { useWorkspaceAdministration } from './use-workspace-administration';

/** Load settings on first expansion and keep drafts when the section folds again. */
function SettingsGroup({
  label,
  icon,
  children,
}: {
  readonly label: string;
  readonly icon: LucideIcon;
  readonly children: ReactNode;
}): ReactNode {
  const [visited, setVisited] = useState(false);
  return (
    <details
      className="group"
      onToggle={(event) => {
        if (event.currentTarget.open) setVisited(true);
      }}
    >
      <summary
        className={cn(
          'flex min-h-14 cursor-pointer list-none items-center gap-3 rounded-card px-3 py-2 group-open:bg-accent/5 motion-safe:transition-colors',
          inkWashStates,
          focusRingInset,
        )}
      >
        <span className="grid size-8 shrink-0 place-items-center rounded-md bg-accent/10 text-accent-text group-open:bg-accent/15">
          <Icon icon={icon} size="sm" />
        </span>
        <Text as="span" variant="body" className="flex-1 font-medium">
          {label}
        </Text>
        <Icon
          icon={ChevronRight}
          size="sm"
          className="text-muted group-open:rotate-90 motion-safe:transition-transform"
        />
      </summary>
      {visited ? <div className="flex min-w-0 flex-col gap-3 px-3 py-4">{children}</div> : null}
    </details>
  );
}

// The page supplies controls from web-settings, which sits above workspaces.
export function WorkspaceManagementSection({
  dailyNotesSwitch,
  skills,
}: {
  readonly dailyNotesSwitch: ReactNode;
  readonly skills?: ReactNode;
}): ReactNode {
  const { workspace } = useWorkspace();
  const [inviteeQuery, setInviteeQuery] = useState<string | null>(null);
  const administration = useWorkspaceAdministration(inviteeQuery);
  const [confirmation, setConfirmation] = useState<Confirmation>(null);
  const { mutationNotice, mutationError, membersStatus, invitationsStatus } = administration;
  const pendingCount = administration.invitations.filter((i) => i.status === 'pending').length;
  const canInvite = workspace.canManageMembers && !workspace.membershipLocked;
  const closeInvite = (): void => {
    setInviteeQuery(null);
  };

  useEffect(() => {
    if (mutationNotice !== null) publishNotice({ key: 'workspace-saved', message: mutationNotice });
  }, [mutationNotice]);
  useEffect(() => {
    if (mutationError !== null) publishNotice({ key: 'workspace-refused', message: mutationError });
  }, [mutationError]);

  return (
    <section
      aria-labelledby="workspace-management-heading"
      aria-busy={administration.working}
      className="flex min-w-0 max-w-3xl flex-col gap-6"
    >
      <WorkspaceOverview
        workspace={workspace}
        administration={administration}
        onConfirm={setConfirmation}
      />

      {!workspace.canManageMembers ? (
        <Text tone="muted">You can see this workspace, but you cannot manage its members.</Text>
      ) : (
        <section aria-labelledby="workspace-people-heading" className="flex min-w-0 flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Text id="workspace-people-heading" variant="h4" as="h3">
                People
              </Text>
              {membersStatus === 'ready' ? (
                <Text variant="note" className="rounded-full bg-accent/10 px-2 py-0.5">
                  {administration.members.length}{' '}
                  {administration.members.length === 1 ? 'member' : 'members'}
                  {invitationsStatus === 'ready' && pendingCount > 0
                    ? ` · ${String(pendingCount)} pending`
                    : ''}
                </Text>
              ) : null}
            </div>
            {canInvite ? (
              <Button
                aria-haspopup="dialog"
                disabled={administration.working}
                onClick={() => {
                  setInviteeQuery('');
                }}
              >
                <Icon icon={Plus} size="sm" /> Invite
              </Button>
            ) : null}
          </div>
          {[membersStatus, invitationsStatus].some(
            (status) => status === 'error' || status === 'partial',
          ) ? (
            <PartialNotice pending="Some workspace access information is unavailable. The available section remains usable." />
          ) : null}
          {workspace.membershipLocked ? <Text tone="muted">Closed to new members</Text> : null}
          <PeopleList administration={administration} onConfirm={setConfirmation} />
        </section>
      )}

      <section aria-labelledby="workspace-options-heading" className="flex min-w-0 flex-col gap-2">
        <Text id="workspace-options-heading" variant="h4" as="h3">
          Settings
        </Text>
        {workspace.canRename ? null : (
          <Text variant="note">Only a workspace owner or an administrator can change these.</Text>
        )}
        <div className="divide-y divide-divider rounded-card border border-divider bg-surface-raised">
          <SettingsGroup icon={Link2} label="Sharing">
            <SharingSwitches group="sharing" />
          </SettingsGroup>
          <SettingsGroup icon={FilePlus2} label="New item defaults">
            {dailyNotesSwitch}
            <ItemDefaultsSwitches />
          </SettingsGroup>
          {workspace.canManageMembers || workspace.passwordProtected ? (
            <SettingsGroup icon={LockKeyhole} label="Workspace password">
              <WorkspacePasswordSection embedded />
            </SettingsGroup>
          ) : null}
          <SettingsGroup icon={Bot} label="Agents and companions">
            <SharingSwitches group="agents" />
            {skills}
          </SettingsGroup>
        </div>
      </section>
      {canInvite && inviteeQuery !== null ? (
        <Dialog
          open
          titleIcon={UserPlus}
          title={`Invite to ${workspace.name}`}
          onClose={() => {
            if (!administration.working) closeInvite();
          }}
        >
          <InviteSection
            workspace={workspace}
            administration={administration}
            query={inviteeQuery}
            onInviteeQueryChange={setInviteeQuery}
            onInvited={closeInvite}
          />
        </Dialog>
      ) : null}
      <ConfirmationDialog
        confirmation={confirmation}
        administration={administration}
        onClose={() => {
          setConfirmation(null);
        }}
      />
    </section>
  );
}
