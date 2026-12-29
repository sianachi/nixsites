import { Button, Field, Text, Textarea } from '@nix/ui';
import { usePetDraft } from '@nix/web-foundation/lib/pet-drafts';
import { useState, type ReactElement } from 'react';

import { petProviderLabels } from '../catalog';
import { useOpenChat } from '../use-open-chat';
import type { CallLaunch } from './media-host';

/** A draft is deliberately separate from a call's uncommitted history. Only the caller's
 * own visible transcript may prefill it. A model cannot supply content, choose a different
 * conversation or submit a turn to another provider. */
export function ChatReview({
  workspaceId,
  launch,
  spoken,
  onContinue,
  onDismiss,
}: {
  readonly workspaceId: string;
  readonly launch: CallLaunch;
  readonly spoken: string;
  readonly onContinue: (open: () => void) => void;
  readonly onDismiss: () => void;
}): ReactElement {
  const [initial] = useState(() => spoken.trim());
  const [edited, setEdited] = useState<string | null>(null);
  // Finish a partial caption until the caller edits it. Never overwrite an edit with later speech.
  const latest = spoken.trim();
  const text = edited ?? (latest.startsWith(initial) ? latest : initial);
  const root = launch.scope?.rootItemId;
  const [draft, setDraft] = usePetDraft(workspaceId, launch.pet.id, root);
  const openChat = useOpenChat();
  const [busy, setBusy] = useState(false);
  const append = Boolean(draft.trim()) && Boolean(text.trim());
  return (
    <div className="flex min-w-0 flex-col gap-2 text-left text-foreground">
      <Text as="h3" variant="h5">
        Continue in chat
      </Text>
      <Text variant="bodySmall" tone="muted">
        Review plans, skills, canvas edits and apps with {launch.pet.name} while you talk. You
        choose when to send to {petProviderLabels[launch.pet.provider]}.
      </Text>
      <Field
        label="Request"
        hint="Anything you copy to chat stays there even if you discard the call."
      >
        {(control) => (
          <Textarea
            {...control}
            rows={2}
            value={text}
            disabled={busy}
            placeholder="Type a request or open the conversation"
            onChange={(event) => {
              setEdited(event.currentTarget.value);
            }}
          />
        )}
      </Field>
      {edited === null && latest && latest !== text ? (
        <Button
          type="button"
          variant="secondary"
          disabled={busy}
          onClick={() => {
            setEdited(latest);
          }}
        >
          Use latest request
        </Button>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          disabled={busy}
          onClick={() => {
            const request = text.trim();
            setBusy(true);
            onContinue(() => {
              if (request)
                setDraft((current) => (current.trim() ? current + '\n\n' + request : request));
              openChat(root ?? null);
            });
          }}
        >
          {!text.trim() ? 'Open chat' : append ? 'Append to draft' : 'Copy to chat draft'}
        </Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={onDismiss}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
