import { Button, Dialog, Field, Input } from '@nix/ui';
import { useRef, useState, type ReactNode } from 'react';

export interface RenameItemDialogProps {
  readonly title: string;
  readonly onClose: () => void;
  /** Saves the title; answers with a refusal to show, or null when stored. */
  readonly onRename: (title: string) => Promise<string | null>;
}

/** A title edit for a view that has no inline title control of its own. */
export function RenameItemDialog({ title, onClose, onRename }: RenameItemDialogProps): ReactNode {
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trimmed = draft.trim();

  function save(): void {
    if (trimmed.length === 0 || trimmed === title || saving) return;
    setSaving(true);
    setError(null);
    void onRename(trimmed)
      .then((refusal) => {
        if (refusal === null) onClose();
        else {
          setError(refusal);
          input.current?.focus();
        }
      })
      .finally(() => {
        setSaving(false);
      });
  }

  return (
    <Dialog
      open
      title="Rename"
      initialFocus={input}
      closeDisabled={saving}
      onClose={() => {
        if (!saving) onClose();
      }}
      actions={
        <>
          <Button variant="ghost" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={saving || trimmed.length === 0 || trimmed === title} onClick={save}>
            {saving ? 'Saving…' : 'Rename'}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <Field label="Title" error={error}>
          {(control) => (
            <Input
              {...control}
              ref={input}
              readOnly={saving}
              value={draft}
              maxLength={500}
              onChange={(event) => {
                setDraft(event.currentTarget.value);
                setError(null);
              }}
            />
          )}
        </Field>
      </form>
    </Dialog>
  );
}
