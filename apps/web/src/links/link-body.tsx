import { items, type LinkResolution } from '@nix/api-client';
import { Skeleton, Text } from '@nix/ui';
import { Link2 } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';

import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { selectedItemSearch } from '@nix/web-platform/routing/selected-item';

/**
 * What opening a link item shows. Core decides per viewer: a target this viewer can read is opened
 * at once (replacing the link in history, so Back skips it); anything else is "Unavailable", with
 * nothing about the target, and works again by itself if the target comes back.
 */
export function LinkBody({ itemId }: { readonly itemId: string }): ReactNode {
  const client = useApiClient();
  const navigate = useNavigate();
  // Kept with the item it answers, so another item reads as loading without resetting in the effect.
  const [resolved, setResolved] = useState<{
    itemId: string;
    link: LinkResolution | 'failed';
  } | null>(null);
  const link = resolved?.itemId === itemId ? resolved.link : null;
  useEffect(() => {
    const controller = new AbortController();
    client
      .query(items.linkOf(itemId), { signal: controller.signal, forceRefresh: true })
      .then((answer) => {
        if (controller.signal.aborted) return;
        if (answer.state === 'available' && answer.target !== null) {
          void navigate(
            {
              pathname: `/w/${answer.target.workspaceId}`,
              search: selectedItemSearch(answer.target.itemId),
            },
            { replace: true },
          );
        } else {
          setResolved({ itemId, link: answer });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setResolved({ itemId, link: 'failed' });
      });
    return () => {
      controller.abort();
    };
  }, [client, itemId, navigate]);

  if (link === null) {
    return (
      <div className="flex flex-1 p-4">
        <span role="status" className="sr-only">
          Opening the link…
        </span>
        <Skeleton shape="block" />
      </div>
    );
  }
  return (
    <div
      role="status"
      className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center"
    >
      <Link2 aria-hidden="true" className="size-6 text-muted" />
      <Text variant="body">
        {link === 'failed' ? 'The link could not be opened.' : 'Unavailable'}
      </Text>
      {link === 'failed' ? null : (
        <Text variant="note" tone="muted">
          {link.title} points at something that is missing, in the trash, locked, or not shared with
          you. It works again if that comes back.
        </Text>
      )}
    </div>
  );
}
