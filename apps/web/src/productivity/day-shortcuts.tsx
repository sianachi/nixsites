import { Button, Text, focusRing } from '@nix/ui';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useBookmarksStore } from '@nix/web-collections/items/use-bookmarks';
import { useHiddenItems } from '@nix/web-collections/items/use-hidden-items';
import { recentItems } from '@nix/web-foundation/lib/recent-items';
import {
  ErrorPanel,
  LoadingPanel,
  PartialNotice,
} from '@nix/web-foundation/components/states/status-panels';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { useOpenItem } from '../tabs/use-open-item';

function ItemLinks({
  items,
  empty,
}: {
  readonly items: readonly { readonly id: string; readonly title: string }[];
  readonly empty: string;
}): ReactNode {
  const { openPreview } = useOpenItem();
  return items.length === 0 ? (
    <Text variant="body" tone="muted">
      {empty}
    </Text>
  ) : (
    <ul className="divide-y divide-divider">
      {items.slice(0, 6).map((item) => (
        <li key={item.id} className="min-w-0 py-1">
          <Button
            variant="ghost"
            className="max-w-full justify-start whitespace-normal text-left"
            onClick={() => {
              openPreview(item.id);
            }}
          >
            {item.title || 'Untitled'}
          </Button>
        </li>
      ))}
    </ul>
  );
}

export function DayBookmarks(): ReactNode {
  const { workspaceId } = useWorkspace();
  const { hiddenSet } = useHiddenItems();
  const state = useBookmarksStore();
  if (state.status === 'loading') return <LoadingPanel label="bookmarks" />;
  if (state.status === 'error')
    return (
      <ErrorPanel
        title="Bookmarks could not be loaded"
        detail={state.error ?? 'Try again.'}
        action={
          <Button
            onClick={() => {
              void state.reload(true);
            }}
          >
            Retry
          </Button>
        }
      />
    );
  const items = state.items
    .filter((item) => item.workspaceId === workspaceId && !hiddenSet.has(item.itemId))
    .map((item) => ({ id: item.itemId, title: item.title ?? '' }));
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <ItemLinks items={items} empty="No bookmarks in this workspace yet." />
      {state.hidden > 0 ? (
        <PartialNotice pending="Some of your bookmarks are unavailable." />
      ) : null}
      <Link
        className={`inline-flex min-h-(--control-lg) items-center text-accent-text underline ${focusRing}`}
        to={`/w/${workspaceId}/bookmarks`}
      >
        Open Bookmarks
      </Link>
    </div>
  );
}

export function DayRecent(): ReactNode {
  const { workspaceId } = useWorkspace();
  const { hiddenSet } = useHiddenItems();
  const items = recentItems(workspaceId)
    .filter((item) => !hiddenSet.has(item.itemId))
    .map((item) => ({ id: item.itemId, title: item.title }));
  return <ItemLinks items={items} empty="Items you open in this workspace will appear here." />;
}
