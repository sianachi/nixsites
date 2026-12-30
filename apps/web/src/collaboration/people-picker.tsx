import type { ReactNode } from 'react';
import { Plus, X } from 'lucide-react';
import { PersonAvatar } from '../chats/chat-details';
import { Button, Icon, Input, Text } from '@nix/ui';
import { useWorkspaceAssignablePrincipals } from '@nix/web-workspaces/workspaces/use-workspace-assignable-principals';

export interface Person {
  id: string;
  name: string;
}
export function PeoplePicker({
  people,
  onChange,
  exclude,
  single = false,
}: {
  people: Person[];
  onChange: (people: Person[]) => void;
  exclude?: string | undefined;
  single?: boolean;
}): ReactNode {
  const { principals, status, error, query, setQuery, loadMore, hasMore, loadingMore, reload } =
    useWorkspaceAssignablePrincipals();
  const available = principals.filter(
    (person) => person.principalId !== exclude && !people.some((p) => p.id === person.principalId),
  );
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {people.length > 0 ? (
        <div className="flex min-w-0 flex-wrap gap-2">
          {people.map((person) => (
            <Button
              key={person.id}
              type="button"
              variant="subtle"
              className="max-w-full gap-2"
              aria-label={`Remove ${person.name}`}
              onClick={() => {
                onChange(people.filter((p) => p.id !== person.id));
              }}
            >
              <PersonAvatar id={person.id} name={person.name} small />
              <Text
                as="span"
                truncate
                variant="bodySmall"
                title={person.name}
                className="min-w-0 font-semibold"
              >
                {person.name}
              </Text>
              <Icon icon={X} size="sm" className="shrink-0" />
            </Button>
          ))}
        </div>
      ) : null}
      {(!single || people.length === 0) && people.length < 20 ? (
        <>
          <Input
            aria-label="Find a workspace member"
            placeholder="Find a workspace member"
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
            }}
          />
          {status === 'loading' ? (
            <Text variant="note" role="status">
              Finding people…
            </Text>
          ) : null}
          {error ? (
            <>
              <Text variant="note" role="alert">
                {error}
              </Text>
              <Button type="button" variant="ghost" onClick={() => void reload()}>
                Try again
              </Button>
            </>
          ) : null}
          <div
            className="flex max-h-40 min-w-0 flex-col gap-1 overflow-y-auto overscroll-contain p-1"
            role="group"
            aria-label="Workspace members"
          >
            {available.map((person) => (
              <Button
                key={person.principalId}
                variant="subtle"
                type="button"
                className="min-w-0 shrink-0 justify-start gap-2"
                title={person.displayName}
                onClick={() => {
                  onChange([...people, { id: person.principalId, name: person.displayName }]);
                  setQuery('');
                }}
              >
                <PersonAvatar id={person.principalId} name={person.displayName} small />
                <Text
                  as="span"
                  variant="bodySmall"
                  truncate
                  className="min-w-0 flex-1 text-left font-medium"
                >
                  {person.displayName}
                </Text>
                <Icon icon={Plus} size="sm" className="shrink-0" />
              </Button>
            ))}
            {hasMore ? (
              <Button
                type="button"
                variant="ghost"
                disabled={loadingMore}
                onClick={() => void loadMore()}
              >
                More people
              </Button>
            ) : status === 'ready' && !available.length ? (
              <Text variant="note" tone="muted">
                No other members found.
              </Text>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
