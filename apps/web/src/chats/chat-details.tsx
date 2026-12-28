import { Avatar, Button, Icon, Text, focusRing } from '@nix/ui';
import type { GroupChat, PetProfile } from '@nix/api-client';
import { PetAvatar } from '@nix/web-pets/pets/pet-avatar';
import { ArrowDown, ArrowLeft, Users } from 'lucide-react';
import type { ReactElement } from 'react';
import type { ChatMember } from './use-chat-members';

const colours = [
  'bg-series-3/30',
  'bg-series-2/50',
  'bg-series-4/60',
  'bg-series-1/35',
  'bg-series-5/25',
] as const;

function personColour(id: string): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) % 997;
  return colours[hash % colours.length] ?? colours[0];
}

/** A participant keeps the same colour in the picker, list, thread and groups. */
export function PersonAvatar({
  id,
  name,
  small = false,
}: {
  readonly id: string;
  readonly name: string;
  readonly small?: boolean;
}): ReactElement {
  return (
    <Avatar
      name={name}
      size="md"
      className={`${small ? 'size-9' : 'size-11'} rounded-full border-0 font-bold text-foreground ${personColour(id)}`}
    />
  );
}

export type GroupFace = ChatMember | Pick<PetProfile, 'id' | 'name' | 'appearance'>;

/** Show one invited person and a pet for mixed groups. The creator comes first in the roster. */
export function groupFaces(
  group: GroupChat | null | undefined,
  profiles: readonly PetProfile[],
): readonly GroupFace[] {
  const people = group?.people ?? [];
  const pets = (group?.pets ?? [])
    .map((member) => profiles.find((profile) => profile.id === member.id))
    .filter((profile) => profile !== undefined);
  const guest = people[1] ?? people[0];
  if (guest && pets[0]) return [guest, pets[0]];
  return (people.length ? people : pets).slice(0, 2);
}

export function GroupAvatar({ faces }: { readonly faces: readonly GroupFace[] }): ReactElement {
  if (faces.length < 2) {
    return (
      <span
        aria-hidden
        className="grid size-11 shrink-0 place-items-center rounded-full bg-series-3/40"
      >
        <Icon icon={Users} />
      </span>
    );
  }
  return (
    <span className="relative size-11 shrink-0" aria-hidden>
      {faces.map((face, index) => (
        <span
          key={face.id}
          className={`absolute flex rounded-full bg-background ring-2 ring-background ${index === 0 ? 'top-0 left-0' : 'bottom-0 right-0'}`}
        >
          {'appearance' in face ? (
            <span className="grid size-7 place-items-center overflow-hidden rounded-full bg-series-4/35">
              <PetAvatar appearance={face.appearance} size="badge" motion="reduced" label="" />
            </span>
          ) : (
            <Avatar
              name={face.name}
              size="sm"
              className={`size-7 rounded-full border-0 font-bold text-foreground ${personColour(face.id)}`}
            />
          )}
        </span>
      ))}
    </span>
  );
}

export function ChatBack({ onBack }: { readonly onBack: () => void }): ReactElement {
  return (
    <button
      type="button"
      aria-label="Back to chats"
      title="Back to chats"
      onClick={onBack}
      className={`flex size-(--control-lg) shrink-0 items-center justify-center rounded-full text-accent-text transition-colors hover:bg-accent/10 active:bg-accent/20 sm:@2xl/chats:hidden ${focusRing}`}
    >
      <Icon icon={ArrowLeft} />
    </button>
  );
}

const shortDay = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
export function chatDay(date: Date, today = new Date()): string {
  if (today.toDateString() === date.toDateString()) return 'Today';
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (yesterday.toDateString() === date.toDateString()) return 'Yesterday';
  return date.getFullYear() === today.getFullYear()
    ? shortDay.format(date)
    : date.toLocaleDateString();
}

export function DayDivider({
  label,
  unread = false,
}: {
  readonly label: string;
  readonly unread?: boolean;
}): ReactElement {
  const rule = unread ? 'bg-accent/50' : 'bg-divider';
  return (
    <div className="flex w-full items-center gap-3 py-2">
      <span className={`h-px flex-1 ${rule}`} />
      <Text variant="note" as="span" tone={unread ? 'accent' : 'muted'} className="font-semibold">
        {label}
      </Text>
      <span className={`h-px flex-1 ${rule}`} />
    </div>
  );
}

export function JumpToLatest({
  onJump,
  unread,
}: {
  readonly onJump: () => void;
  readonly unread?: number;
}): ReactElement {
  return (
    <Button
      variant="secondary"
      className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full bg-surface-raised shadow-sm"
      aria-label="Jump to latest message"
      onClick={onJump}
    >
      <Icon icon={ArrowDown} size="sm" />
      {unread ? `${String(unread)} unread` : 'Latest'}
    </Button>
  );
}
