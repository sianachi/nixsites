import {
  isNixApiError,
  items,
  type GroupChatDetails,
  type Item,
  type PetProfile,
} from '@nix/api-client';
import { LockKeyhole, Pencil, Users } from 'lucide-react';
import { Button, Dialog, Icon, Input, Text } from '@nix/ui';
import { PetAvatar } from '@nix/web-pets/pets/pet-avatar';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useId, useState, type ReactElement, type ReactNode } from 'react';

import { useChatFormGuard } from '../chats/use-workspace-chat';
import type { ChatMember } from '../chats/use-chat-members';
import { GroupChatPeople, MAX_GUESTS, ParticipantChoice } from './group-chat-people';

const MAX_PETS = 5;

export function GroupChatName({
  value,
  disabled,
  onChange,
}: {
  readonly value: string;
  readonly disabled: boolean;
  readonly onChange: (name: string) => void;
}): ReactElement {
  const nameId = useId();
  return (
    <label htmlFor={nameId} className="flex min-w-0 flex-col gap-1.5">
      <Text as="span" variant="bodySmall" className="font-semibold">
        Chat name
      </Text>
      <Input
        id={nameId}
        className="border-divider bg-background"
        value={value}
        maxLength={240}
        disabled={disabled}
        onFocus={(event) => {
          if (value === 'Group chat') event.currentTarget.select();
        }}
        onChange={(event) => {
          onChange(event.currentTarget.value);
        }}
      />
    </label>
  );
}

/** The same selection and limit apply when a group is created or edited. */
export function GroupChatPets({
  pets,
  selected,
  peopleCount,
  onChange,
  disabled,
}: {
  readonly pets: readonly PetProfile[];
  readonly selected: readonly string[];
  readonly peopleCount: number;
  readonly onChange: (ids: readonly string[]) => void;
  readonly disabled: boolean;
}): ReactElement {
  const limit = selected.length >= MAX_PETS || selected.length + peopleCount >= MAX_GUESTS;
  return (
    <fieldset className="@container/pets min-w-0" disabled={disabled}>
      <legend className="mb-2 w-full">
        <span className="flex items-center justify-between gap-2">
          <Text as="span" variant="bodySmall" className="font-semibold">
            Companions
          </Text>
          <Text as="span" variant="note" tone="muted" role="status">
            {limit
              ? selected.length === MAX_PETS
                ? '5 selected, limit reached'
                : 'Group limit reached'
              : selected.length > 0
                ? `${String(selected.length)} selected`
                : pets.length > MAX_PETS
                  ? 'Choose up to 5'
                  : 'Optional'}
          </Text>
        </span>
      </legend>
      <ul className="grid min-w-0 gap-1.5 @xs/pets:grid-cols-2">
        {pets.map((pet) => {
          const checked = selected.includes(pet.id);
          const blocked = !checked && limit;
          return (
            <ParticipantChoice
              key={pet.id}
              name={pet.name}
              checked={checked}
              disabled={disabled || blocked}
              onChange={(on) => {
                onChange(on ? [...selected, pet.id] : selected.filter((id) => id !== pet.id));
              }}
            >
              <span
                aria-hidden
                className="grid size-11 shrink-0 place-items-center rounded-full bg-series-4/35"
              >
                <PetAvatar appearance={pet.appearance} motion="reduced" size="header" label="" />
              </span>
            </ParticipantChoice>
          );
        })}
      </ul>
    </fieldset>
  );
}

/** Editors can rename the group. Core checks its owner on every participant change. */
export function GroupChatEditor({
  chat,
  pets,
  details,
  viewerId,
  onChanged,
}: {
  readonly chat: Item;
  readonly details: GroupChatDetails;
  readonly viewerId: string | null;
  readonly pets: readonly PetProfile[];
  readonly onChanged: (chat: Item) => void;
}): ReactNode {
  const client = useApiClient();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [petIds, setPetIds] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const ownerId = details.ownerId;
  const [revision, setRevision] = useState(details.revision);
  const canManage = viewerId !== null && viewerId === ownerId;
  const [people, setPeople] = useState<readonly ChatMember[]>([]);
  const [initialPeople, setInitialPeople] = useState<readonly ChatMember[]>([]);
  const current = chat.title;
  const [initialIds, setInitialIds] = useState<readonly string[]>([]);
  const petsChanged =
    petIds.length !== initialIds.length || petIds.some((id) => !initialIds.includes(id));
  const peopleChanged =
    people.length !== initialPeople.length ||
    people.some((person) => !initialPeople.some((entry) => entry.id === person.id));
  useChatFormGuard(busy || title !== current || petsChanged || peopleChanged, open);
  const petCount = petsChanged ? petIds.length : details.pets.length;
  const count = people.length + petCount;
  const ready =
    title.trim() !== '' &&
    (!(petsChanged || peopleChanged) || (count <= MAX_GUESTS && petCount <= MAX_PETS));

  function show(): void {
    const own = new Set(pets.map((pet) => pet.id));
    const ids = details.pets.map((pet) => pet.id).filter((id) => own.has(id));
    const otherPeople = details.people.filter(
      (person) => person.id !== ownerId && person.id !== viewerId,
    );
    setPeople(otherPeople);
    setInitialPeople(otherPeople);
    setTitle(current);
    setRevision(details.revision);
    setPetIds(ids);
    setInitialIds(ids);
    setError('');
    setOpen(true);
  }

  async function save(): Promise<void> {
    if (!ready || busy) return;
    setBusy(true);
    setError('');
    try {
      const updated = await client.execute(
        items.updateGroupChat(chat.workspaceId, chat.id, {
          title: title.trim(),
          expectedRevision: revision,
          ...(canManage && petsChanged ? { petIds } : {}),
          ...(canManage && peopleChanged ? { personIds: people.map((person) => person.id) } : {}),
        }),
      );
      onChanged(updated);
      setOpen(false);
    } catch (cause) {
      setError(
        isNixApiError(cause) && cause.detail !== undefined
          ? cause.detail
          : 'The chat could not be changed. Try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button
        variant="subtle"
        aria-label="Edit group chat"
        title="Edit group chat"
        className="shrink-0 gap-1.5"
        onClick={show}
      >
        <Icon icon={Pencil} size="sm" />
        Edit
      </Button>
      <Dialog
        open={open}
        title="Edit group chat"
        titleIcon={Users}
        className="sm:max-w-lg"
        closeDisabled={busy}
        onClose={() => {
          setOpen(false);
        }}
        actions={
          <>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setOpen(false);
              }}
            >
              Cancel
            </Button>
            <Button disabled={busy || !ready} onClick={() => void save()}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
          </>
        }
      >
        <div className="flex min-w-0 flex-col gap-4">
          <GroupChatName value={title} onChange={setTitle} disabled={busy} />
          {canManage ? (
            <>
              {open ? (
                <GroupChatPeople
                  workspace={chat.workspaceId}
                  selected={people}
                  onChange={setPeople}
                  petCount={petCount}
                  disabled={busy}
                />
              ) : null}
              {pets.length > 0 ? (
                <GroupChatPets
                  pets={pets}
                  selected={petIds}
                  peopleCount={people.length}
                  onChange={setPetIds}
                  disabled={busy}
                />
              ) : null}
              <Text as="p" variant="note" tone="muted" className="flex items-start gap-2">
                <Icon icon={LockKeyhole} size="sm" className="mt-0.5 shrink-0" />
                {people.length === 0 && initialPeople.length > 0
                  ? 'Only you will have access to this chat and its history.'
                  : 'New members can read earlier messages. Removing someone ends their access to this chat.'}
              </Text>
            </>
          ) : (
            <>
              <Text variant="bodySmall" className="break-words">
                {[...details.people, ...details.pets].map((person) => person.name).join(', ')}
              </Text>
              <Text variant="note" tone="muted">
                Only the group owner can change its participants.
              </Text>
            </>
          )}
          {error ? <Text role="alert">{error}</Text> : null}
        </div>
      </Dialog>
    </>
  );
}
