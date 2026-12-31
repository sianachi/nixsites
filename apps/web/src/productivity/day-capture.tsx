import { Button, Field, Input, Text, UndoRefusal, useUndo } from '@nix/ui';
import { useRef, useState, type ReactNode } from 'react';
import { useOutletContext } from 'react-router';
import type { ShellContext } from '../shell/shell-context';
import { useOpenItem } from '../tabs/use-open-item';

export function DayCapture(): ReactNode {
  const shell = useOutletContext<ShellContext | undefined>();
  const { openPreview } = useOpenItem();
  const undo = useUndo();
  const input = useRef<HTMLInputElement>(null);
  const pending = useRef(false);
  const [title, setTitle] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [captured, setCaptured] = useState<{ id: string; title: string } | null>(null);

  async function capture(): Promise<void> {
    const name = title.trim();
    if (shell === undefined || name.length === 0 || pending.current) return;
    pending.current = true;
    setSaving(true);
    setError(null);
    try {
      const outcome = await shell.tree.create(null, name);
      if (outcome.id === null) {
        setError(outcome.refusal ?? 'Your note could not be saved.');
        return;
      }
      const id = outcome.id;
      setCaptured({ id, title: name });
      setTitle('');
      undo.push(`Captured ${name}`, async () => {
        const removed = await shell.tree.remove(id);
        if (removed.refusal !== null) {
          setError(removed.refusal);
          throw new UndoRefusal(removed.refusal);
        }
        setCaptured((current) => (current?.id === id ? null : current));
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Your note could not be saved.');
    } finally {
      pending.current = false;
      setSaving(false);
      requestAnimationFrame(() => {
        input.current?.focus();
      });
    }
  }

  return (
    <form
      className="flex min-w-0 flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void capture();
      }}
    >
      <Field label="Quick note">
        {(control) => (
          <Input
            {...control}
            ref={input}
            value={title}
            maxLength={240}
            placeholder="Capture a thought"
            disabled={saving}
            onChange={(event) => {
              setTitle(event.target.value);
            }}
          />
        )}
      </Field>
      <Button
        type="submit"
        variant="secondary"
        disabled={saving || title.trim().length === 0 || shell === undefined}
      >
        {saving ? 'Saving…' : 'Save note'}
      </Button>
      {captured === null ? (
        <Text variant="note" tone="muted">
          Save a note here without leaving your day.
        </Text>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Text role="status" variant="note">
            Saved {captured.title}
          </Text>
          <Button
            variant="ghost"
            onClick={() => {
              openPreview(captured.id);
            }}
          >
            Open saved note
          </Button>
        </div>
      )}
      {error === null ? null : (
        <Text role="alert" variant="note">
          {error}
        </Text>
      )}
    </form>
  );
}
