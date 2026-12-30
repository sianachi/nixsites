import {
  items,
  isNixApiError,
  readGroupChat,
  type GroupChatDetails,
  type Item,
  type PetProfile,
} from '@nix/api-client';
import { Button, Dialog, Icon, Select, Text, useUndo } from '@nix/ui';
import { useChatActions } from '@nix/web-foundation/layout/chat-actions';
import { notifyItemChildrenChanged } from '@nix/web-foundation/lib/item-children-changed';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { PetAvatar } from '@nix/web-pets/pets/pet-avatar';
import {
  ArrowRightLeft,
  Crown,
  LockKeyhole,
  LogOut,
  MessageCircle,
  PawPrint,
  Users,
} from 'lucide-react';
import { useState, type ReactElement } from 'react';
import { useNavigate } from 'react-router';
import { PersonAvatar } from '../chats/chat-details';
import { useLoad } from '../chats/use-load';
import { GroupChatEditor } from './group-chat-editor';
import { GroupMute } from './group-mute';

type Change = 'transfer' | 'transfer-and-leave' | 'leave' | 'close';
const labels: Record<Change, string> = {
  transfer: 'Transfer ownership',
  'transfer-and-leave': 'Transfer and leave',
  leave: 'Leave group',
  close: 'Close group',
};

type Person = GroupChatDetails['people'][number];

function Handover({
  people,
  value,
  onChange,
  hasPets,
}: {
  readonly people: readonly Person[];
  readonly value: string;
  readonly onChange: (id: string) => void;
  readonly hasPets: boolean;
}): ReactElement {
  return (
    <>
      <label className="flex flex-col gap-2">
        <Text as="span" variant="bodySmall" className="font-semibold">
          New owner
        </Text>
        <Select
          value={value}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        >
          <option value="" disabled>
            Choose a member
          </option>
          {people.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}
            </option>
          ))}
        </Select>
      </label>
      {hasPets ? (
        <Text variant="bodySmall" tone="muted">
          Your companions will leave this group. Your personal skills stay with you.
        </Text>
      ) : null}
    </>
  );
}

function Members({
  details,
  viewerId,
  pets,
  onClose,
}: {
  readonly details: GroupChatDetails;
  readonly viewerId: string | null;
  readonly pets: readonly PetProfile[];
  readonly onClose: () => void;
}): ReactElement {
  const actions = useChatActions();
  const count = details.people.filter((person) => person.active).length;
  const petCount = details.pets.length;
  return (
    <div className="flex flex-col gap-3">
      <section aria-label="People">
        <Text as="h3" variant="bodySmall" tone="muted" className="mb-1 font-semibold">
          People · {count}
        </Text>
        <ul className="divide-y divide-divider">
          {details.people.map((person) => {
            const owner = person.id === details.ownerId;
            const me = viewerId === person.id;
            return (
              <li key={person.id} className="flex min-h-14 items-center gap-3 py-1.5">
                <PersonAvatar id={person.id} name={person.name} />
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <Text as="span" variant="h5" className="wrap-anywhere">
                    {person.name}
                    {me ? <span className="font-normal text-muted"> (you)</span> : null}
                  </Text>
                  {owner ? (
                    <Text
                      as="span"
                      variant="note"
                      tone="accent"
                      className="flex items-center gap-1"
                    >
                      <Icon icon={Crown} size="sm" />
                      Owner
                    </Text>
                  ) : null}
                  {!person.active ? (
                    <Text variant="note" tone="muted">
                      No current access
                    </Text>
                  ) : null}
                </div>
                {actions && viewerId && !me && person.active ? (
                  <Button
                    variant="ghost"
                    aria-label={`Message ${person.name} privately`}
                    title={`Message ${person.name} privately`}
                    className="min-w-(--control-lg) shrink-0 gap-1.5"
                    onClick={() => {
                      onClose();
                      actions.message(person.id);
                    }}
                  >
                    <Icon icon={MessageCircle} size="sm" />
                    Message
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      </section>
      {petCount > 0 ? (
        <section aria-label="Companions">
          <Text as="h3" variant="bodySmall" tone="muted" className="mb-1 font-semibold">
            Companions · {petCount}
          </Text>
          <ul className="divide-y divide-divider">
            {details.pets.map((pet) => {
              const profile =
                details.ownerId === viewerId
                  ? pets.find((candidate) => candidate.id === pet.id)
                  : null;
              return (
                <li key={pet.id} className="flex min-h-14 items-center gap-3 py-1.5">
                  <span
                    className="grid size-11 shrink-0 place-items-center rounded-full bg-series-4/35"
                    aria-hidden
                  >
                    {profile ? (
                      <PetAvatar
                        appearance={profile.appearance}
                        size="header"
                        label=""
                        motion="reduced"
                      />
                    ) : (
                      <Icon icon={PawPrint} />
                    )}
                  </span>
                  <Text variant="h5" className="min-w-0 flex-1 wrap-anywhere">
                    {pet.name}
                  </Text>
                  <Text variant="note" tone="muted" className="shrink-0">
                    AI companion
                  </Text>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

export function GroupDetails({
  chat,
  viewerId,
  pets,
  canUseAi,
  onChanged,
  onRefresh,
  onClose,
  onLeft,
  onBackToChats,
}: {
  readonly chat: Item;
  readonly viewerId: string | null;
  readonly pets: readonly PetProfile[];
  readonly canUseAi: boolean;
  readonly onChanged: (item: Item) => void;
  readonly onRefresh: () => void;
  readonly onClose: () => void;
  readonly onLeft: () => void;
  readonly onBackToChats: (() => void) | undefined;
}): ReactElement {
  const client = useApiClient();
  const undo = useUndo();
  const navigate = useNavigate();
  const [action, setAction] = useState<Change | null>(null);
  const [successor, setSuccessor] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const revision = readGroupChat(chat)?.revision ?? 0;
  const roster = useLoad(`roster:${chat.id}:${String(revision)}`, (api, signal) =>
    api.query(items.groupChatDetails(chat.id), { signal, forceRefresh: true }),
  );
  const details = roster.state.status === 'ready' ? roster.state.data : null;
  const owner = details?.ownerId === viewerId;
  const others = details?.people.filter((person) => person.id !== viewerId && person.active) ?? [];
  const handover = action === 'transfer' || action === 'transfer-and-leave';
  const leave = !owner ? 'leave' : others.length ? 'transfer-and-leave' : 'close';
  function choose(next: Change | null): void {
    setError('');
    setSuccessor(others.length === 1 ? (others[0]?.id ?? '') : '');
    setAction(next);
  }
  async function confirm(): Promise<void> {
    if (!details || !action || busy) return;
    setBusy(true);
    setError('');
    try {
      const change: items.MembershipChange =
        action === 'transfer' || action === 'transfer-and-leave'
          ? { action, successorId: successor }
          : { action };
      await client.execute(
        items.changeGroupMembership(chat.workspaceId, chat.id, details.revision, change),
      );
      onClose();
      if (action === 'transfer') {
        onRefresh();
        undo.notify('Ownership transferred.');
      } else {
        notifyItemChildrenChanged(chat.workspaceId, chat.parentId, { removedItemIds: [chat.id] });
        onLeft();
        if (onBackToChats) onBackToChats();
        else void navigate(`/w/${chat.workspaceId}/chats`, { replace: true });
        undo.notify(action === 'close' ? 'Group closed.' : 'You left the group.');
      }
    } catch (cause) {
      setBusy(false);
      if (
        isNixApiError(cause) &&
        (cause.status === 409 || cause.status === 404 || cause.status === 403)
      ) {
        setAction(null);
        roster.reload();
        onRefresh();
      }
      setError(
        isNixApiError(cause) && cause.detail
          ? cause.detail
          : 'Could not change membership. Try again.',
      );
    }
  }

  return (
    <Dialog
      open
      title={action ? `${labels[action]}?` : 'Group details'}
      {...(action ? {} : { titleIcon: Users })}
      className="sm:max-w-md"
      closeDisabled={busy}
      onClose={onClose}
      titleActions={
        details?.canEdit && !action && viewerId ? (
          <GroupChatEditor
            chat={chat}
            pets={canUseAi ? pets : []}
            details={details}
            viewerId={viewerId}
            onChanged={(updated) => {
              onChanged(updated);
              onClose();
            }}
          />
        ) : null
      }
      actions={
        details && viewerId ? (
          action ? (
            <>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  choose(null);
                }}
              >
                Cancel
              </Button>
              <Button
                variant={action === 'transfer' ? 'primary' : 'danger'}
                disabled={busy || (handover && !others.some((person) => person.id === successor))}
                onClick={() => void confirm()}
              >
                {busy ? 'Saving…' : labels[action]}
              </Button>
            </>
          ) : (
            <div className="flex w-full flex-wrap items-center justify-between gap-2 border-t border-divider pt-3">
              {owner && others.length ? (
                <Button
                  variant="subtle"
                  onClick={() => {
                    choose('transfer');
                  }}
                  aria-label="Transfer ownership"
                  title="Transfer ownership"
                >
                  <Icon icon={ArrowRightLeft} size="sm" />
                  Transfer<span className="hidden sm:inline"> ownership</span>
                </Button>
              ) : null}
              <Button
                variant="danger"
                className="ml-auto"
                onClick={() => {
                  choose(leave);
                }}
              >
                <Icon icon={LogOut} size="sm" />
                Leave group
              </Button>
            </div>
          )
        ) : null
      }
    >
      {error ? (
        <Text role="alert" variant="bodySmall">
          {error}
        </Text>
      ) : null}
      {roster.state.status === 'loading' ? (
        <Text role="status" tone="muted">
          Loading members…
        </Text>
      ) : null}
      {roster.state.status === 'error' ? (
        <div>
          <Text role="alert">
            {roster.state.forbidden
              ? 'This group is no longer available.'
              : 'Could not load group details.'}
          </Text>
          <Button variant="ghost" onClick={roster.reload}>
            Try again
          </Button>
        </div>
      ) : null}
      {details && !action ? (
        <>
          <div className="flex min-w-0 flex-col gap-1 rounded-lg bg-linear-to-br from-series-3/20 via-accent/15 to-series-4/15 p-4">
            <Text variant="h3" as="h3" className="wrap-anywhere">
              {chat.title || 'Group chat'}
            </Text>
            <Text as="span" variant="note" className="flex items-center gap-1.5">
              <Icon icon={LockKeyhole} size="sm" />
              Private · Only members can read this chat
            </Text>
          </div>
          <Members details={details} pets={pets} viewerId={viewerId} onClose={onClose} />
          <GroupMute groupId={chat.id} />
        </>
      ) : details && action ? (
        <>
          <Text className="wrap-anywhere">
            {action === 'close'
              ? `You’re the last person in ${chat.title}. Closing it will make the group and its messages unavailable to everyone. This can’t be undone.`
              : action === 'transfer'
                ? `The new owner will manage who’s in ${chat.title}. You’ll stay in the group as a member.`
                : `You’ll lose access to ${chat.title} and its history. Your messages will stay visible to the remaining members.`}
          </Text>
          {handover ? (
            <Handover
              people={others}
              value={successor}
              onChange={setSuccessor}
              hasPets={details.pets.length > 0}
            />
          ) : null}
        </>
      ) : null}
    </Dialog>
  );
}
