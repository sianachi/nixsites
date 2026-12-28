import { Button, Checkbox, Icon, Input, Text } from '@nix/ui';
import { Search } from 'lucide-react';
import { useState, type ReactElement, type ReactNode } from 'react';
import { PersonAvatar } from '../chats/chat-details';
import { useChatMembers, type ChatMember } from '../chats/use-chat-members';

/** Leave one place for the creator within Core's 20-recipient bound. */
export const MAX_GUESTS = 19;

export function ParticipantChoice({
  name,
  checked,
  disabled,
  onChange,
  children,
}: {
  readonly name: string;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <li className="min-w-0">
      <label
        className={`flex min-h-(--control-lg) min-w-0 items-center gap-2 rounded-lg py-2 pl-2.5 pr-1.5 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-accent ${checked ? 'bg-view-selected hover:bg-view-selected/85' : 'bg-view-row hover:bg-foreground/7'} ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer active:bg-accent/20'}`}
      >
        {children}
        <Text as="span" variant="h5" className="min-w-0 flex-1" title={name} truncate>
          {name}
        </Text>
        <Checkbox
          aria-label={name}
          checked={checked}
          disabled={disabled}
          onChange={(event) => {
            onChange(event.currentTarget.checked);
          }}
        />
      </label>
    </li>
  );
}

export function GroupChatPeople({
  workspace,
  selected,
  onChange,
  petCount,
  disabled,
}: {
  readonly workspace: string;
  readonly selected: readonly ChatMember[];
  readonly onChange: (people: readonly ChatMember[]) => void;
  readonly petCount: number;
  readonly disabled: boolean;
}): ReactElement {
  const [query, setQuery] = useState('');
  const { state, reload } = useChatMembers(workspace, query);
  const matches = state.status === 'ready' ? state.data : [];
  const full = selected.length + petCount >= MAX_GUESTS;
  // Keep a choice removable when a search or a directory refresh no longer returns it.
  const visible = [
    ...selected.filter((person) => !matches.some((row) => row.id === person.id)),
    ...matches,
  ];
  return (
    <fieldset className="@container/people min-w-0" disabled={disabled}>
      <legend className="mb-2 w-full">
        <span className="flex items-center justify-between gap-2">
          <Text as="span" variant="bodySmall" className="font-semibold">
            People
          </Text>
          <Text as="span" variant="note" tone="muted" role="status">
            {full
              ? 'Group limit reached'
              : selected.length > 0
                ? `${String(selected.length)} selected`
                : 'You’re included'}
          </Text>
        </span>
      </legend>
      <div className="relative mb-2 flex items-center">
        <span className="pointer-events-none absolute left-3 text-muted">
          <Icon icon={Search} size="sm" />
        </span>
        <Input
          type="search"
          aria-label="Find a workspace member"
          placeholder="Find a workspace member"
          className="border-divider bg-background pl-10"
          value={query}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
          }}
        />
      </div>
      {visible.length > 0 ? (
        <ul className="grid max-h-44 min-w-0 gap-1.5 overflow-y-auto overscroll-contain @xs/people:grid-cols-2 [&>li:only-child]:col-span-full">
          {visible.map((person) => {
            const checked = selected.some((row) => row.id === person.id);
            return (
              <ParticipantChoice
                key={person.id}
                name={person.name}
                checked={checked}
                disabled={disabled || (!checked && full)}
                onChange={(on) => {
                  onChange(
                    on ? [...selected, person] : selected.filter((row) => row.id !== person.id),
                  );
                }}
              >
                <PersonAvatar id={person.id} name={person.name} />
              </ParticipantChoice>
            );
          })}
        </ul>
      ) : null}
      {state.status === 'loading' ? (
        <Text role="status" variant="note" tone="muted">
          Finding people…
        </Text>
      ) : null}
      {state.status === 'ready' && matches.length === 0 ? (
        <Text variant="note" tone="muted" role="status">
          {query.trim() ? 'No matching workspace members.' : 'No other people in this workspace.'}
        </Text>
      ) : null}
      {state.status === 'error' ? (
        <div className="flex items-center justify-between gap-2">
          <Text variant="note" role="status">
            Could not load workspace members.
          </Text>
          <Button type="button" variant="ghost" onClick={reload}>
            Retry
          </Button>
        </div>
      ) : null}
    </fieldset>
  );
}
