import { directMessages } from '@nix/api-client';
import { Button, Dialog, Input, Text } from '@nix/ui';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useRef, useState, type ReactElement } from 'react';
import { PersonAvatar } from './chat-details';
import { useChatMembers } from './use-chat-members';

export function NewDirectMessage({
  workspace,
  initialName = '',
  onClose,
  onOpen,
}: {
  readonly workspace: string;
  readonly initialName?: string;
  readonly onClose: () => void;
  readonly onOpen: (id: string) => void;
}): ReactElement {
  const client = useApiClient();
  const field = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(initialName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const matches = useChatMembers(workspace, query);

  async function open(person: string): Promise<void> {
    setBusy(true);
    setError(false);
    try {
      const { id } = await client.execute(directMessages.open(workspace, person));
      onOpen(id);
    } catch {
      setError(true);
      setBusy(false);
    }
  }

  return (
    <Dialog open title="New message" initialFocus={field} onClose={onClose}>
      <Input
        ref={field}
        type="search"
        aria-label="Find a workspace member"
        placeholder="Find a workspace member"
        value={query}
        onChange={(event) => {
          setError(false);
          setQuery(event.currentTarget.value);
        }}
      />
      {matches.state.status === 'loading' ? <Text role="status">Finding people…</Text> : null}
      {matches.state.status === 'error' || error ? (
        <Text role="alert">
          Could not {error ? 'open the conversation' : 'load workspace members'}.
        </Text>
      ) : null}
      {matches.state.status === 'error' ? (
        <Button variant="secondary" onClick={matches.reload}>
          Try again
        </Button>
      ) : null}
      {matches.state.status === 'ready' && matches.state.data.length === 0 ? (
        <Text tone="muted">No matching workspace members.</Text>
      ) : null}
      {matches.state.status === 'ready' ? (
        <ul className="flex flex-col gap-1">
          {matches.state.data.map((person) => (
            <li key={person.id}>
              <Button
                variant="ghost"
                disabled={busy}
                className="h-auto min-h-(--control-lg) w-full justify-start gap-3 px-2 py-2"
                onClick={() => void open(person.id)}
              >
                <PersonAvatar name={person.name} id={person.id} />
                <Text as="span" variant="h5" className="min-w-0" truncate>
                  {person.name}
                </Text>
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </Dialog>
  );
}
