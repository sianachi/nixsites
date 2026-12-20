import { Input, Text } from '@nix/ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { MIN_SPAN_HEIGHT_PX, minutesToPx } from './geometry';
import { clockAt } from './placement';
import { durationLabel } from '../span-gesture';
import type { Draft } from './use-drag-create';

/** The block drawn by a drag across empty time: its times while drawing, a title field after. */
export function DraftBlock(props: {
  readonly draft: Draft;
  readonly refusal: string | null;
  readonly onSubmit: (title: string) => Promise<void>;
  readonly onCancel: () => void;
}): ReactNode {
  const { draft, refusal, onSubmit, onCancel } = props;
  const [title, setTitle] = useState('');
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (draft.drawn) field.current?.focus();
  }, [draft.drawn]);

  const length = draft.end - draft.start;
  // Where the block sits and how long it runs are read off the drag, not picked from a scale.
  const blockStyle = {
    top: `${String(minutesToPx(draft.start))}px`,
    minHeight: `${String(Math.max(minutesToPx(length), MIN_SPAN_HEIGHT_PX))}px`,
  };

  return (
    <form
      data-draft-block=""
      onSubmit={(event) => {
        event.preventDefault();
        void onSubmit(title);
      }}
      className="absolute inset-x-0.5 z-10 flex flex-col gap-1 rounded-sm border-2 border-dashed border-accent bg-accent/25 px-1.5 py-0.5"
      style={blockStyle}
    >
      <Text variant="caption" as="span" className="font-medium">
        {`${clockAt(draft.start)} - ${clockAt(draft.end)} · ${durationLabel(length)}`}
      </Text>

      {draft.drawn ? (
        <>
          <Input
            ref={field}
            aria-label={`Title for the new item at ${clockAt(draft.start)}`}
            placeholder="Name it"
            value={title}
            onChange={(event) => {
              setTitle(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                onCancel();
              }
            }}
            onBlur={() => {
              // Nothing typed and focus gone means it was left behind; typed text stays.
              if (title.trim().length === 0 && refusal === null) onCancel();
            }}
            className="text-sm"
          />
          {refusal === null ? null : (
            <Text variant="caption" as="p" role="alert">
              {refusal}
            </Text>
          )}
        </>
      ) : null}
    </form>
  );
}
