import { Button, Text } from '@nix/ui';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';

import { getOfflineAssetStatus, subscribeToWorker } from '../pwa/register-service-worker';
import { MAX_OFFLINE_FILE_BYTES } from './mirror-fetch';
import { getNativeMirror } from './native-mirror';
import { setOfflineState, useOfflineState } from './offline-state';

const megabytes = (bytes: number): string =>
  (bytes / (1024 * 1024)).toLocaleString(undefined, { maximumFractionDigits: 1 });

/**
 * How much room the app's offline copy takes, when it was last brought up to date, and a way to
 * do that now. Renders nothing in a browser.
 */
export function OfflineCopyUsage(): ReactNode {
  const mirror = getNativeMirror();
  const [text, setText] = useState<string | null>(null);
  const { lastSyncedAt, lastCompleteSyncAt, bootOffline, onlineOnlyFiles } = useOfflineState();
  const assetStatus = useSyncExternalStore(subscribeToWorker, getOfflineAssetStatus);

  useEffect(() => {
    if (mirror === null) return;
    let live = true;
    void Promise.all([mirror.usage(), mirror.fileIndex()]).then(
      ([used, index]) => {
        if (live)
          setText(
            `Offline copy: ${megabytes(used.databaseBytes + used.fileBytes)} MB (${String(Object.keys(index).length)} files)`,
          );
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
    // Read again after each sync: a pass changes both figures.
  }, [mirror, lastSyncedAt]);

  if (text === null) return null;
  const synced =
    lastCompleteSyncAt === null
      ? bootOffline
        ? 'Offline. A full sync has not finished since the app opened.'
        : 'A full sync has not finished since the app opened.'
      : `Workspace data last synced at ${new Date(lastCompleteSyncAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}.`;
  const assetMessage = {
    preparing: 'Preparing editors and viewers for offline use.',
    waiting: 'Update Nix to finish preparing the offline editors and viewers.',
    unavailable:
      'Offline editors and viewers could not be installed. Reopen Nix while connected to retry.',
    ready: '',
  }[assetStatus];
  return (
    <div className="flex flex-col items-start gap-2">
      <Text variant="note" as="p" tone="muted">
        {text}
        {onlineOnlyFiles > 0
          ? `, ${String(onlineOnlyFiles)} larger than ${String(MAX_OFFLINE_FILE_BYTES / (1024 * 1024))} MB stay online-only`
          : ''}
        . {synced} {assetMessage}
      </Text>
      <Button
        variant="secondary"
        disabled={bootOffline}
        onClick={() => {
          setOfflineState({ resyncRequestedAt: Date.now() });
        }}
      >
        Sync now
      </Button>
    </div>
  );
}
