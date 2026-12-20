import { Button, Input, Text } from '@nix/ui';
import { useRef, useState, type ReactNode } from 'react';

/** A name field with an Every day / Weekdays toggle; Enter adds the habit and keeps focus here. */
export function HabitQuickAdd({
  onAdd,
}: {
  readonly onAdd: (title: string, weekdaysOnly: boolean) => Promise<string | null>;
}): ReactNode {
  const [title, setTitle] = useState('');
  const [weekdaysOnly, setWeekdaysOnly] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  return (
    <form
      aria-label="Quick add a habit"
      className="flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const name = title.trim();
        if (name === '') {
          setError('Give the habit a name first.');
          return;
        }
        if (busy.current) return;
        busy.current = true;
        void onAdd(name, weekdaysOnly).then((refusal) => {
          busy.current = false;
          setError(refusal);
          if (refusal === null) setTitle('');
        });
      }}
    >
      <Input
        aria-label="New habit name"
        className="min-w-48 flex-1"
        placeholder="Add a habit, for example Stretch"
        value={title}
        onChange={(event) => {
          setTitle(event.target.value);
          setError(null);
        }}
      />
      <div role="group" aria-label="Schedule" className="flex gap-1">
        <Button
          type="button"
          variant={weekdaysOnly ? 'ghost' : 'secondary'}
          aria-pressed={!weekdaysOnly}
          onClick={() => {
            setWeekdaysOnly(false);
          }}
        >
          Every day
        </Button>
        <Button
          type="button"
          variant={weekdaysOnly ? 'secondary' : 'ghost'}
          aria-pressed={weekdaysOnly}
          onClick={() => {
            setWeekdaysOnly(true);
          }}
        >
          Weekdays
        </Button>
      </div>
      <Button type="submit">Add</Button>
      {error === null ? null : (
        <Text variant="note" role="alert">
          {error}
        </Text>
      )}
    </form>
  );
}
