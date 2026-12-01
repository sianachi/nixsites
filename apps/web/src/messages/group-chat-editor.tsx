import { isNixApiError, items, readGroupChat, type Item, type PetProfile } from '@nix/api-client';
import { Button, Checkbox, Dialog, Field, Input, Text } from '@nix/ui';
import { PetAvatar } from '@nix/web-pets/pets/pet-avatar';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useState, type ReactNode } from 'react';

const MAX_PETS = 5;

/** The group chat's name and pets, changed from its header: a button that opens one small dialog. */
export function GroupChatEditor({
  chat,
  pets,
  onChanged,
}: {
  readonly chat: Item;
  readonly pets: readonly PetProfile[];
  readonly onChanged: (chat: Item) => void;
}): ReactNode {
  const client = useApiClient();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [petIds, setPetIds] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = chat.title;
  const [initialIds, setInitialIds] = useState<readonly string[]>([]);
  const petsChanged =
    petIds.length !== initialIds.length || petIds.some((id) => !initialIds.includes(id));
  const ready =
    title.trim() !== '' && (!petsChanged || (petIds.length >= 1 && petIds.length <= MAX_PETS));

  function show(): void {
    const own = new Set(pets.map((pet) => pet.id));
    const ids = (readGroupChat(chat)?.pets ?? []).map((pet) => pet.id).filter((id) => own.has(id));
    setTitle(current);
    setPetIds(ids);
    setInitialIds(ids);
    setError('');
    setOpen(true);
  }

  async function save(): Promise<void> {
    setBusy(true);
    setError('');
    try {
      const updated = await client.execute(
        items.updateGroupChat(
          chat.workspaceId,
          chat.id,
          petsChanged ? { title: title.trim(), petIds } : { title: title.trim() },
        ),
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
      <Button variant="ghost" onClick={show}>
        Edit group chat
      </Button>
      <Dialog
        open={open}
        title="Edit group chat"
        onClose={() => {
          setOpen(false);
        }}
        actions={
          <>
            <Button
              variant="ghost"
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
          <Field label="Name">
            {(control) => (
              <Input
                {...control}
                value={title}
                maxLength={240}
                onChange={(event) => {
                  setTitle(event.currentTarget.value);
                }}
              />
            )}
          </Field>
          <fieldset className="flex flex-col gap-2">
            <legend>
              <Text as="span" variant="kicker">
                Companions
              </Text>
            </legend>
            <Text variant="caption">
              Only the person who made this chat can change its companions.
            </Text>
            <ul className="m-0 grid list-none gap-1 p-0">
              {pets.map((pet) => (
                <li key={pet.id}>
                  <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border border-border px-2 py-1 has-[:checked]:border-foreground has-[:focus-visible]:ring-2">
                    <Checkbox
                      aria-label={pet.name}
                      checked={petIds.includes(pet.id)}
                      onChange={(event) => {
                        const on = event.currentTarget.checked;
                        setPetIds((ids) =>
                          on ? [...ids, pet.id] : ids.filter((id) => id !== pet.id),
                        );
                      }}
                    />
                    <PetAvatar
                      appearance={pet.appearance}
                      motion="reduced"
                      size="header"
                      label=""
                    />
                    <Text as="span">{pet.name}</Text>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
          {error ? <Text role="alert">{error}</Text> : null}
        </div>
      </Dialog>
    </>
  );
}
