import { collaboration, type ItemOpen } from '@nix/api-client';
import { History, X } from 'lucide-react';
import { Button, Icon, Text } from '@nix/ui';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useItemOpening } from '@nix/web-platform/api/item-opening';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { changes } from './use-collaboration';

const empty = () => null;
const noop = () => () => undefined;

export function useVisit(itemId: string | null): ItemOpen['activity'] {
  const opening = useItemOpening(itemId);
  return useSyncExternalStore(opening?.subscribe ?? noop, opening?.visit ?? empty);
}

/** Keep the arrival boundary stable during a visit. A concurrent edit in a
 * background tab can never be acknowledged by closing this editor. */
export function VisitBanner({ itemId, onOpen }: { itemId: string; onOpen: () => void }): ReactNode {
  const client = useApiClient();
  const visit = useVisit(itemId);
  const [dismissed, setDismissed] = useState(false);
  const through = visit?.through;
  useEffect(() => {
    if (!through) return;
    // Save while the page is alive. Browsers can cancel a request sent during pagehide.
    // The review panel still reads from the previous visit supplied at arrival.
    let saved = false;
    let timer: number | undefined;
    const record = () => {
      if (document.hidden || saved) return;
      saved = true;
      void client
        .execute(collaboration.change(itemId, { action: 'visit', through }))
        .then(() => changes.dispatchEvent(new Event('visits')))
        .catch(() => {
          saved = false;
        });
    };
    const start = () => {
      window.clearTimeout(timer);
      if (!document.hidden && !saved) timer = window.setTimeout(record, 1500);
    };
    start();
    document.addEventListener('visibilitychange', start);
    window.addEventListener('online', start);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', start);
      window.removeEventListener('online', start);
    };
  }, [client, itemId, through]);
  if (!visit || dismissed) return null;
  const updates = `${String(visit.count)}${visit.more ? '+' : ''} ${visit.count === 1 && !visit.more ? 'update' : 'updates'}`;
  const people = visit.contributors.join(', ');
  return (
    <section
      aria-label="Since your last visit"
      className="flex min-w-0 shrink-0 items-center gap-2 border-b border-divider bg-accent/5 px-3 py-1"
    >
      <Icon icon={History} size="sm" className="shrink-0 text-accent-text" />
      <div className="min-w-0 flex-1">
        <Text variant="bodySmall" truncate title={people}>
          <span className="font-semibold">{updates}</span> since your last visit
          {people ? <span className="text-muted"> · {people}</span> : null}
        </Text>
      </div>
      <Button variant="ghost" onClick={onOpen}>
        Catch up
      </Button>
      <Button
        variant="subtle"
        className="w-(--control-md) shrink-0"
        aria-label="Dismiss"
        title="Dismiss"
        onClick={() => {
          setDismissed(true);
        }}
      >
        <Icon icon={X} size="sm" />
      </Button>
    </section>
  );
}
