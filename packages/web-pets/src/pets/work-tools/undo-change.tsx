import { Button, Text } from '@nix/ui';
import { useState, type ReactElement } from 'react';

/** The Undo beside one finished change, named after what it reverses. */
export function UndoChange({
  what,
  doneLabel,
  failure,
  undo,
}: {
  readonly what: string;
  readonly doneLabel: string;
  /** Said when `undo` rejects: where to put it right instead. */
  readonly failure: string;
  readonly undo: () => Promise<void>;
}): ReactElement {
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle');
  return (
    <>
      <Button
        variant="ghost"
        className="-my-1 shrink-0"
        disabled={state === 'busy' || state === 'done'}
        aria-label={state === 'done' ? undefined : `Undo: ${what}`}
        onClick={() => {
          setState('busy');
          undo().then(
            () => {
              setState('done');
            },
            () => {
              setState('failed');
            },
          );
        }}
      >
        {state === 'done' ? doneLabel : 'Undo'}
      </Button>
      {state === 'failed' ? (
        <Text role="alert" variant="note" className="basis-full">
          {failure}
        </Text>
      ) : null}
    </>
  );
}
