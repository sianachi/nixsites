import { Button, Dialog, Text } from '@nix/ui';
import { useState, type ReactElement } from 'react';

export function PetDiagnostics({
  surface,
  itemId,
  petId,
  requestId,
  traceId,
  code,
}: {
  readonly surface: 'group chat' | 'chat note' | 'companion';
  readonly itemId?: string | undefined;
  readonly petId?: string | undefined;
  readonly requestId?: string | undefined;
  readonly traceId?: string | undefined;
  readonly code?: string | undefined;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const report = JSON.stringify({ surface, itemId, petId, requestId, traceId, code }, null, 2);
  function close() {
    setOpen(false);
    setMessage('');
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(report);
      setMessage('Diagnostics copied.');
    } catch {
      setMessage('Clipboard unavailable. You can select and copy the report.');
    }
  }
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        onClick={() => {
          setOpen(true);
        }}
      >
        Review diagnostics
      </Button>
      {open ? (
        <Dialog
          open
          title="Share companion diagnostics"
          onClose={close}
          actions={
            <>
              <Button type="button" variant="secondary" onClick={close}>
                Cancel
              </Button>
              <Button type="button" onClick={() => void copy()}>
                Copy diagnostics
              </Button>
            </>
          }
        >
          <Text>
            Review the failure codes and identifiers below. Copy the report if you want to share it.
          </Text>
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all">{report}</pre>
          {message ? (
            <Text role="status" variant="note">
              {message}
            </Text>
          ) : null}
        </Dialog>
      ) : null}
    </>
  );
}
