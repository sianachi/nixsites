import { calendarSync, isCanceledError, type CalendarFeed } from '@nix/api-client';
import { Button, Text } from '@nix/ui';
import { useCallback, useState, type ReactElement } from 'react';

import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useLoadOnMount } from '@nix/web-foundation/lib/use-load-on-mount';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { CopyBox } from '../shared/copy-box';

/**
 * The person's read-only calendar feed address for the current workspace, to paste into a calendar
 * app. Core keeps only a hash of the secret, so the address is shown once, when it is made.
 */
export function CalendarFeedPanel(): ReactElement {
  const client = useApiClient();
  const { workspaceId } = useWorkspace();
  const [feed, setFeed] = useState<CalendarFeed | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    async (signal?: AbortSignal): Promise<void> => {
      try {
        setFeed(
          await client.query(calendarSync.getFeed(workspaceId), { signal, forceRefresh: true }),
        );
      } catch (cause) {
        if (!(signal?.aborted === true || isCanceledError(cause))) {
          setNotice('Your calendar feed could not be loaded.');
        }
      }
    },
    [client, workspaceId],
  );
  useLoadOnMount(load);

  async function run(action: () => Promise<void>, failure: string): Promise<void> {
    setBusy(true);
    setNotice(null);
    try {
      await action();
    } catch {
      setNotice(failure);
    } finally {
      setBusy(false);
    }
  }

  const make = (): Promise<void> =>
    run(async () => {
      const made = await client.execute(calendarSync.createFeed(workspaceId));
      setFresh(made.url);
      setFeed({ ...made, url: null });
    }, 'The feed link could not be made.');

  const revoke = (): Promise<void> =>
    run(async () => {
      await client.execute(calendarSync.revokeFeed(workspaceId));
      setFresh(null);
      setFeed({ active: false, createdAt: null, url: null });
    }, 'The feed link could not be revoked.');

  return (
    <>
      <Text variant="h5" as="h3" className="mt-3">
        Calendar feed
      </Text>
      <Text variant="note" tone="muted">
        A private link for Apple Calendar, Google Calendar or Outlook to subscribe to this
        workspace. It shows titles and times only, for the past 30 and next 90 days, and stops
        working if you leave the workspace. Anyone who has the link can see those titles and times,
        so keep it to yourself.
      </Text>
      {fresh === null ? null : <CopyBox text={fresh} label="the feed link" />}
      {fresh === null ? null : (
        <Text variant="caption" tone="muted">
          This is the only time the link is shown. Making a new one ends this one.
        </Text>
      )}
      {notice === null ? null : (
        <Text role="alert" variant="bodySmall">
          {notice}
        </Text>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={busy || feed === null} onClick={() => void make()}>
          {feed?.active === true ? 'Make a new link' : 'Make a feed link'}
        </Button>
        {feed?.active === true ? (
          <Button variant="subtle" disabled={busy} onClick={() => void revoke()}>
            Revoke link
          </Button>
        ) : null}
      </div>
    </>
  );
}
