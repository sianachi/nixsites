import { MessageCircle } from 'lucide-react';
import { useChatActions } from '@nix/web-foundation/layout/chat-actions';
import { useOptionalWorkspace } from '../workspace-context';
import { Avatar, Button, Icon, Select, Text, useFlash } from '@nix/ui';
import type { ReactNode } from 'react';

import { ErrorPanel, LoadingPanel } from '@nix/web-foundation/components/states/status-panels';
import type { Administration, AssignableRole, Confirmation } from './shared';

const ROW =
  'flex min-h-14 flex-wrap items-center gap-2 px-3 py-2 hover:bg-accent/5 focus-within:bg-accent/5 motion-safe:transition-colors';

/** Members, then pending invitations marked "Invited"; accepted and revoked ones are history. */
export function PeopleList(props: {
  readonly administration: Administration;
  readonly onConfirm: (confirmation: Confirmation) => void;
}): ReactNode {
  const { administration } = props;
  const workspace = useOptionalWorkspace();
  const chats = useChatActions();
  const pending = administration.invitations.filter(
    (invitation) => invitation.status === 'pending',
  );
  const retry = (
    <Button variant="secondary" onClick={administration.reload}>
      Try again
    </Button>
  );
  return (
    <div className="flex min-w-0 flex-col divide-y divide-divider rounded-card border border-divider bg-surface-raised">
      {administration.membersStatus === 'loading' ? (
        <LoadingPanel label="workspace members" />
      ) : administration.membersStatus === 'error' ? (
        <ErrorPanel
          title="Members could not be loaded"
          detail={administration.membersError ?? 'Try again.'}
          action={retry}
        />
      ) : administration.membersStatus === 'partial' && administration.members.length === 0 ? (
        <ErrorPanel
          title="Member access could not be checked"
          detail={administration.membersError ?? 'Some member information is unavailable.'}
          action={retry}
        />
      ) : null}
      {administration.invitationsStatus === 'error' ? (
        <ErrorPanel
          title="Invitations could not be loaded"
          detail={administration.invitationsError ?? 'Try again.'}
          action={retry}
        />
      ) : administration.invitationsStatus === 'partial' && pending.length === 0 ? (
        <ErrorPanel
          title="Invitations could not be checked"
          detail={administration.invitationsError ?? 'Some invitation information is unavailable.'}
          action={retry}
        />
      ) : null}
      <ul aria-label="People" className="flex flex-col divide-y divide-divider">
        {administration.members.map((member) => (
          <MemberRow key={`${member.subjectType}:${member.subjectId}`} member={member}>
            <div className="flex min-w-0 flex-1 basis-32 items-center gap-2">
              <Avatar
                name={member.subjectDisplayName}
                size="md"
                className="rounded-full border-0 bg-accent/10 text-accent-text"
              />
              <Text variant="bodySmall" className="min-w-0 wrap-anywhere font-medium">
                {member.subjectDisplayName}
              </Text>
            </div>
            {chats?.viewerId &&
            chats.workspaceId === workspace?.workspaceId &&
            member.subjectType === 'principal' &&
            member.subjectId !== chats.viewerId ? (
              <Button
                variant="icon"
                aria-label={`Message ${member.subjectDisplayName} privately`}
                title={`Message ${member.subjectDisplayName} privately`}
                onClick={() => {
                  chats.message(member.subjectId);
                }}
              >
                <Icon icon={MessageCircle} size="sm" />
              </Button>
            ) : null}
            <Select
              aria-label={`Role for ${member.subjectDisplayName}`}
              value={member.role}
              disabled={!member.canChangeRole || administration.working}
              onChange={(event) =>
                void administration.changeRole(
                  member.subjectId,
                  event.target.value as AssignableRole,
                )
              }
              className="w-auto max-w-full [&>select:disabled+svg]:hidden"
              controlClassName="text-base any-pointer-coarse:text-md disabled:appearance-none disabled:cursor-default disabled:border-transparent disabled:bg-transparent disabled:text-muted disabled:opacity-100"
            >
              {member.assignableRoles.includes('owner') || member.role === 'owner' ? (
                <option value="owner" disabled={!member.assignableRoles.includes('owner')}>
                  Owner
                </option>
              ) : null}
              {member.assignableRoles.includes('commenter') || member.role === 'commenter' ? (
                <option value="commenter" disabled={!member.assignableRoles.includes('commenter')}>
                  Commenter
                </option>
              ) : null}
              {member.assignableRoles.includes('editor') || member.role === 'editor' ? (
                <option value="editor" disabled={!member.assignableRoles.includes('editor')}>
                  Editor
                </option>
              ) : null}
              {member.assignableRoles.includes('viewer') || member.role === 'viewer' ? (
                <option value="viewer" disabled={!member.assignableRoles.includes('viewer')}>
                  Viewer
                </option>
              ) : null}
            </Select>
            {member.canRemove ? (
              <Button
                variant="secondary"
                aria-label={`Remove ${member.subjectDisplayName}`}
                disabled={administration.working}
                onClick={() => {
                  props.onConfirm({
                    kind: 'remove',
                    principalId: member.subjectId,
                    name: member.subjectDisplayName,
                  });
                }}
              >
                Remove
              </Button>
            ) : null}
          </MemberRow>
        ))}
      </ul>
      {administration.invitationsStatus === 'loading' ? (
        <LoadingPanel label="workspace invitations" />
      ) : null}
      {pending.length > 0 ? (
        <section aria-labelledby="workspace-pending-heading">
          <Text
            as="h4"
            variant="note"
            id="workspace-pending-heading"
            tone="muted"
            className="px-3 pt-3 font-medium"
          >
            Pending invitations
          </Text>
          <ul aria-labelledby="workspace-pending-heading" className="divide-y divide-divider">
            {pending.map((invitation) => (
              <li key={invitation.id} className={ROW}>
                <div className="flex min-w-0 flex-1 basis-40 items-center gap-2">
                  <Avatar
                    name={invitation.emailNormalized}
                    size="md"
                    className="rounded-full border-0 bg-accent/10 text-accent-text"
                  />
                  <div className="min-w-0">
                    <Text variant="bodySmall" className="wrap-anywhere">
                      {invitation.emailNormalized}
                    </Text>
                    <Text variant="note" tone="muted">
                      <span>Invited</span> · <span className="capitalize">{invitation.role}</span>
                    </Text>
                  </div>
                </div>
                <Button
                  variant="secondary"
                  aria-label={`Revoke invitation for ${invitation.emailNormalized}`}
                  disabled={administration.working}
                  onClick={() => void administration.revokeInvitation(invitation.id)}
                >
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

/** A member row that tints once when the member's role changes. */
function MemberRow(props: {
  readonly member: Administration['members'][number];
  readonly children: ReactNode;
}): ReactNode {
  const flash = useFlash(props.member.role);
  return (
    <li className={ROW} {...flash}>
      {props.children}
    </li>
  );
}
