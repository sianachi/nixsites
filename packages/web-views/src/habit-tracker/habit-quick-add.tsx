import { Button, Input, Text } from '@nix/ui';
import { useState, type ReactNode } from 'react';

/** A name field with an Every day / Weekdays toggle; Enter adds the habit and keeps focus here. */
export function HabitQuickAdd({
  onAdd,
}: {
  readonly onAdd: (title: string, weekdaysOnly: boolean) => Promise<string | null>;
}): ReactNode {
  const [title, setTitle] = useState('');
  const [weekdaysOnly, setWeekdaysOnly] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  return (
    <form
      aria-label="Quick add a habit"
      className="flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (saving) return;
        const name = title.trim();
        if (name === '') {
          setError('Give the habit a name first.');
          return;
        }
        setSaving(true);
        setTitle('');
        setError(null);
        const failed = (reason: string): void => {
          setTitle((current) => current || title);
          setError(`“${name}” could not be added. ${reason}`);
        };
        void onAdd(name, weekdaysOnly)
          .then(
            (refusal) => {
              if (refusal !== null) failed(refusal);
            },
            () => {
              failed('Check the connection and try again.');
            },
          )
          .finally(() => {
            setSaving(false);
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
      <Button type="submit" disabled={saving}>
        {saving ? 'Adding…' : 'Add'}
      </Button>
      {error === null ? null : (
        <Text variant="note" role="alert">
          {error}
        </Text>
      )}
    </form>
  );
}
