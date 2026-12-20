import { Button, Icon, Input, Text } from '@nix/ui';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';

/** The find box: filters the tree as you type, and says how many lines matched. */
export function OutlineFind(props: {
  readonly query: string;
  readonly matchCount: number;
  readonly onChange: (query: string) => void;
}): ReactNode {
  const { query, matchCount, onChange } = props;
  const active = query.trim().length > 0;
  return (
    <div role="search" className="flex min-w-0 items-center gap-1">
      <Input
        type="search"
        aria-label="Find in outline"
        placeholder="Find in outline"
        value={query}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && query.length > 0) {
            event.preventDefault();
            event.stopPropagation();
            onChange('');
          }
        }}
      />
      <Text as="span" variant="caption" tone="muted" role="status" className="whitespace-nowrap">
        {active ? `${String(matchCount)} ${matchCount === 1 ? 'match' : 'matches'}` : ''}
      </Text>
      {active ? (
        <Button
          variant="icon"
          aria-label="Clear find"
          onClick={() => {
            onChange('');
          }}
        >
          <Icon icon={X} size="sm" />
        </Button>
      ) : null}
    </div>
  );
}

/** A title with the found text marked; the whole title when nothing is being found. */
export function Highlighted({
  text,
  query,
}: {
  readonly text: string;
  readonly query: string;
}): ReactNode {
  const needle = query.trim().toLowerCase();
  const at = needle.length === 0 ? -1 : text.toLowerCase().indexOf(needle);
  if (at === -1) return text;
  const end = at + needle.length;
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-sm bg-accent/25 text-inherit">{text.slice(at, end)}</mark>
      {text.slice(end)}
    </>
  );
}
