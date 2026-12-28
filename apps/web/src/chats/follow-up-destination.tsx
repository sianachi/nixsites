import { Button, Text } from '@nix/ui';
import { useEffect, useEffectEvent, type ReactElement } from 'react';
import { useChatSaves } from './chat-productivity';
import { messageParams } from './message-target';

/** Resolve the opaque reminder in this account. No transcript ever travels with a notification. */
export function FollowUpDestination({
  id,
  workspaceId,
  replace,
}: {
  readonly id: string;
  readonly workspaceId: string;
  readonly replace: (params: URLSearchParams) => void;
}): ReactElement {
  const { rows, status, reload } = useChatSaves();
  const row = rows.find((item) => item.id === id && item.workspaceId === workspaceId);
  const open = useEffectEvent(replace);
  useEffect(() => {
    if (row) open(messageParams(row, row.position));
  }, [row]);
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center">
      <Text role="status">
        {row || status === 'loading'
          ? 'Opening message…'
          : status === 'error'
            ? 'Could not load the reminder.'
            : 'This reminder or its message is no longer available.'}
      </Text>
      {!row && status !== 'loading' ? (
        <>
          {status === 'error' ? (
            <Button variant="secondary" onClick={reload}>
              Try again
            </Button>
          ) : null}
          <Button
            onClick={() => {
              replace(new URLSearchParams());
            }}
          >
            Back to chats
          </Button>
        </>
      ) : null}
    </div>
  );
}
