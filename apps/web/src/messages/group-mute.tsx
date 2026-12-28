import { notifications, type NixClient } from '@nix/api-client';
import { Button, Icon, Text, useUndo } from '@nix/ui';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useCacheInvalidation } from '@nix/web-platform/api/use-cache-invalidation';
import { Bell, BellOff } from 'lucide-react';
import { useState, type ReactElement } from 'react';
import { useLoad } from '../chats/use-load';

async function setMute(client: NixClient, groupId: string, mute: boolean): Promise<boolean> {
  const { revision, ...current } = await client.query(notifications.preferences(), {
    forceRefresh: true,
  });
  if (current.mutedContainerIds.includes(groupId) === mute) return false;
  await client.execute(
    notifications.savePreferences(revision, {
      ...current,
      mutedContainerIds: mute
        ? [...current.mutedContainerIds, groupId]
        : current.mutedContainerIds.filter((id) => id !== groupId),
    }),
  );
  return true;
}

export function GroupMute({ groupId }: { readonly groupId: string }): ReactElement {
  const api = useApiClient();
  const undo = useUndo();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const pref = useLoad(`mute:${groupId}`, async (client, signal) => {
    const value = await client.query(notifications.preferences(), { forceRefresh: true, signal });
    return value.mutedContainerIds.includes(groupId);
  });
  useCacheInvalidation((key) => key[0] === 'me' && key[1] === 'preferences', pref.reload);
  const muted = pref.state.status === 'ready' && pref.state.data;
  async function toggle(): Promise<void> {
    setError(false);
    setBusy(true);
    try {
      if (await setMute(api, groupId, !muted)) {
        undo.push(muted ? 'Group notifications on' : 'Group muted', async () => {
          await setMute(api, groupId, muted);
        });
      }
      pref.set(!muted);
    } catch {
      setError(true);
      pref.reload();
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <div className="flex items-center gap-3 rounded-lg bg-view-row px-3 py-2">
        <Icon icon={muted ? BellOff : Bell} size="sm" className="shrink-0 text-muted" />
        <div className="min-w-0 flex-1">
          <Text variant="bodySmall" className="font-semibold">
            Notifications
          </Text>
          <Text variant="note" tone="muted" role="status">
            {pref.state.status === 'loading'
              ? 'Checking…'
              : pref.state.status === 'error'
                ? 'Unavailable'
                : muted
                  ? 'Muted for you'
                  : 'All messages'}
          </Text>
        </div>
        {pref.state.status === 'error' ? (
          <Button variant="ghost" onClick={pref.reload}>
            Retry
          </Button>
        ) : (
          <Button
            variant="ghost"
            disabled={busy || pref.state.status === 'loading'}
            aria-label={muted ? 'Unmute group' : 'Mute group'}
            onClick={() => void toggle()}
          >
            {muted ? 'Unmute' : 'Mute'}
          </Button>
        )}
      </div>
      {error ? (
        <Text variant="note" role="alert">
          Could not update notifications. Try again.
        </Text>
      ) : null}
    </div>
  );
}
