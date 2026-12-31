import {
  Avatar,
  Button,
  Field,
  Icon,
  Input,
  Select,
  Text,
  cn,
  focusRingInset,
  inkWashStates,
} from '@nix/ui';
import { Check } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { ErrorPanel } from '@nix/web-foundation/components/states/status-panels';
import { useCoarsePointer } from '@nix/web-foundation/layout/viewport';
import type { Administration, AssignableRole, CurrentWorkspace } from './shared';

const roleNames: Record<AssignableRole, string> = {
  owner: 'Owner',
  editor: 'Editor',
  commenter: 'Commenter',
  viewer: 'Viewer',
};

const roleHelp: Record<AssignableRole, string> = {
  owner: 'Can manage workspace settings and access, and edit items.',
  editor: 'Can create and edit items.',
  commenter: 'Can read items and leave comments.',
  viewer: 'Can read items.',
};

/** Pick an eligible principal by ID. Two people can have the same name. */
export function InviteSection(props: {
  readonly workspace: CurrentWorkspace;
  readonly administration: Administration;
  readonly query: string;
  readonly onInviteeQueryChange: (query: string) => void;
  readonly onInvited: () => void;
}): ReactNode {
  const { workspace, administration, query } = props;
  const [person, setPerson] = useState<string | null>(null);
  const [role, setRole] = useState<AssignableRole>('editor');
  const [submitted, setSubmitted] = useState(false);
  const touch = useCoarsePointer();
  const candidates = administration.invitees.filter((candidate) => candidate.canInvite);
  const picked = candidates.find((candidate) => candidate.principalId === person);
  const loading = administration.inviteesStatus === 'loading';

  return (
    <form
      className="flex min-w-0 flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!picked || administration.working || loading) return;
        setSubmitted(true);
        void administration.invite(picked.principalId, role).then((saved) => {
          if (saved) props.onInvited();
        });
      }}
    >
      <Field label="Person">
        {(control) => (
          <Input
            {...control}
            type="search"
            placeholder="Search by name or email"
            maxLength={160}
            autoComplete="off"
            data-autofocus={touch ? undefined : true}
            disabled={administration.working}
            value={query}
            onChange={(event) => {
              setPerson(null);
              setSubmitted(false);
              props.onInviteeQueryChange(event.target.value);
            }}
          />
        )}
      </Field>
      {loading ? (
        <Text role="status" variant="note">
          Looking for people…
        </Text>
      ) : administration.inviteesStatus === 'error' ? (
        <ErrorPanel
          title="People could not be loaded"
          detail={administration.inviteesError ?? 'Try again.'}
          action={
            <Button type="button" variant="secondary" onClick={administration.reload}>
              Try again
            </Button>
          }
        />
      ) : candidates.length === 0 ? (
        <Text role="status" tone="muted">
          {query.trim().length === 0
            ? 'No people are available. They must sign in to Nix in this organization before they appear here.'
            : 'No people match this search. Try another name or email.'}
        </Text>
      ) : (
        <ul
          aria-label="Available people"
          className="max-h-44 divide-y divide-divider overflow-y-auto overscroll-contain rounded-lg border border-divider"
        >
          {candidates.map((candidate) => {
            const selected = person === candidate.principalId;
            return (
              <li key={candidate.principalId}>
                <button
                  className={cn(
                    'flex min-h-(--control-lg) w-full items-center gap-2 px-3 py-2 text-left',
                    inkWashStates,
                    focusRingInset,
                    selected && 'bg-accent/10',
                  )}
                  type="button"
                  disabled={administration.working}
                  aria-pressed={selected}
                  onClick={() => {
                    setPerson(candidate.principalId);
                    setSubmitted(false);
                  }}
                >
                  <Avatar name={candidate.displayName} size="md" className="rounded-full" />
                  <span className="min-w-0 flex-1 wrap-anywhere">
                    <Text variant="bodySmall" as="span" className="block">
                      {candidate.displayName}
                    </Text>
                    <Text variant="note" as="span" tone="muted" className="block">
                      {candidate.email}
                    </Text>
                  </span>
                  {selected ? <Icon icon={Check} size="sm" className="text-accent-text" /> : null}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {administration.inviteesStatus === 'partial' ? (
        <Text role="alert" tone="muted">
          {administration.inviteesError} Some people may be missing.
        </Text>
      ) : null}
      <Field label="Role" hint={roleHelp[role]}>
        {(control) => (
          <Select
            {...control}
            value={role}
            disabled={administration.working}
            onChange={(event) => {
              setRole(event.target.value as AssignableRole);
              setSubmitted(false);
            }}
          >
            {workspace.kind === 'shared' ? <option value="owner">{roleNames.owner}</option> : null}
            <option value="editor">{roleNames.editor}</option>
            <option value="commenter">{roleNames.commenter}</option>
            <option value="viewer">{roleNames.viewer}</option>
          </Select>
        )}
      </Field>
      <Text variant="note" aria-live="polite" className="wrap-anywhere">
        {picked ? (
          <>
            {picked.displayName} {picked.email ? '(' + picked.email + ') ' : ''}will join{' '}
            <strong>{workspace.name}</strong> as <strong>{roleNames[role]}</strong> after accepting.
          </>
        ) : (
          'Choose someone to invite to ' + workspace.name + '.'
        )}
      </Text>
      {submitted && administration.mutationError ? (
        <Text role="alert">{administration.mutationError}</Text>
      ) : null}
      <Button type="submit" disabled={administration.working || !picked || loading}>
        {administration.working ? 'Inviting…' : 'Send invitation'}
      </Button>
    </form>
  );
}
