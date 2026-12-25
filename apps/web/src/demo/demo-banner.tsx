import { Button, Dialog, Text, cn, focusRing, inkWashStates } from '@nix/ui';
import { useState, type ReactNode } from 'react';

export function DemoBanner(): ReactNode {
  const [resetting, setResetting] = useState(false);
  return (
    <aside
      aria-label="Demo"
      className="flex shrink-0 flex-wrap items-center gap-x-2 border-b border-divider bg-surface px-3 py-1 sm:px-4"
    >
      <Text variant="bodySmall" as="p" tone="muted">
        <strong>Demo</strong> · Edits stay in this tab until reload. AI replies are scripted.
      </Text>
      <div className="ml-auto flex items-center gap-1">
        <Button
          variant="subtle"
          onClick={() => {
            setResetting(true);
          }}
        >
          Reset demo
        </Button>
        <a
          className={cn(
            'inline-flex min-h-(--control-md) items-center rounded-md px-2 text-sm font-semibold text-accent-text any-pointer-coarse:min-h-(--control-lg)',
            focusRing,
            inkWashStates,
          )}
          href="https://github.com/sianachi/nixsites#install"
          target="_blank"
          rel="noopener noreferrer"
        >
          Self-host Nixsites
        </a>
      </div>
      {resetting ? (
        <Dialog
          open
          title="Reset the demo?"
          onClose={() => {
            setResetting(false);
          }}
          actions={
            <>
              <Button
                variant="secondary"
                onClick={() => {
                  setResetting(false);
                }}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  window.location.reload();
                }}
              >
                Discard edits
              </Button>
            </>
          }
        >
          <Text variant="body">
            This will discard all your demo edits and restart the walkthrough with the original
            picnic note.
          </Text>
        </Dialog>
      ) : null}
    </aside>
  );
}
