import { Icon, Text, cn, focusRing } from '@nix/ui';
import { ArrowUpRight } from 'lucide-react';
import { useId, type ReactNode } from 'react';

import type { WorkspaceTree } from '@nix/web-collections/items/use-workspace-tree';
import type { RecentItem } from '@nix/web-foundation/lib/recent-items';
import { itemPresentation } from '../items/item-presentation';
import { useBoardPreview, type BoardPreview } from './homebase-board';

export function HomebaseContinuation({
  recent,
  tree,
  hidden,
  onOpen,
}: {
  readonly recent: RecentItem;
  readonly tree: Pick<WorkspaceTree, 'find' | 'isLocked'>;
  readonly hidden: ReadonlySet<string>;
  readonly onOpen: () => void;
}): ReactNode {
  const pattern = useId();
  const item = tree.find(recent.itemId);
  const parent =
    item?.parentId == null || hidden.has(item.parentId) ? null : tree.find(item.parentId);
  const kind = recent.viewKind ?? recent.viewId ?? item?.defaultViewKind;
  const { label, icon } = itemPresentation(item, kind ?? undefined);
  const isBoard = kind === 'board';
  const board = useBoardPreview(
    recent.workspaceId,
    item?.hasChildren && !tree.isLocked(item.id) && isBoard ? item.id : null,
    recent.viewId,
    hidden,
  );
  const context = board?.progress ?? parent?.title;

  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        'group relative flex min-h-40 w-full min-w-0 items-center overflow-hidden rounded-card border border-accent/20 bg-linear-to-r from-accent/5 to-accent/15 p-4 text-left @xl:min-h-44 @xl:p-7',
        'hover:border-accent/50 active:bg-accent/10 motion-safe:transition-colors',
        focusRing,
      )}
    >
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 right-0 h-full w-1/2 text-accent/25"
      >
        <defs>
          <pattern id={pattern} width="15" height="15" patternUnits="userSpaceOnUse">
            <circle cx="3" cy="3" r="1" fill="currentColor" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill={`url(#${pattern})`} />
      </svg>
      <span className="relative flex min-w-0 w-3/5 flex-col gap-1.5 @max-xs:w-7/10 @xl:w-1/2 @xl:gap-2">
        <Text as="span" variant="kicker" tone="accent" className="font-semibold">
          Continue
        </Text>
        <span className="flex min-w-0 items-center gap-1.5">
          <Text
            as="span"
            variant="h2"
            className="line-clamp-2 min-w-0 wrap-anywhere text-xl @xl:text-2xl"
          >
            {(item?.title ?? recent.title) || 'Untitled'}
          </Text>
          <Icon
            icon={ArrowUpRight}
            size="md"
            className="shrink-0 text-accent-text @max-xs:hidden"
          />
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-accent-text">
          <Icon icon={icon} size="sm" className="shrink-0" />
          <Text as="span" variant="bodySmall" tone="accent" className="line-clamp-2 font-medium">
            {label}
            {context ? ` · ${context}` : ''}
          </Text>
        </span>
      </span>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-1/5 left-3/5 w-72 -rotate-6 @max-xs:left-7/10 rounded-card border border-accent/20 bg-background p-2 shadow-lg motion-safe:transition-transform motion-safe:group-hover:-translate-y-1 @xl:left-auto @xl:right-6 @xl:w-2/5 @xl:-rotate-3"
      >
        {isBoard ? (
          <BoardMiniature preview={board} />
        ) : (
          <span className="flex min-h-36 flex-col gap-3 p-2">
            <Icon icon={icon} size="lg" className="text-accent-text" />
            <span className="h-2 w-2/5 rounded-sm bg-accent/35" />
            <span className="h-1.5 w-5/6 rounded-sm bg-divider" />
            <span className="h-1.5 w-3/4 rounded-sm bg-divider" />
            <span className="h-1.5 w-1/2 rounded-sm bg-divider" />
          </span>
        )}
      </span>
    </button>
  );
}

/** Real labels and titles when the whole board is available. Otherwise just its silhouette. */
function BoardMiniature({ preview }: { readonly preview: BoardPreview | null }): ReactNode {
  const columns = preview?.columns.length ? preview.columns : null;
  return (
    <span className="flex min-h-32 gap-1.5">
      {(columns ?? [null, null, null]).map((column, index) => (
        <span
          key={column?.name ?? index}
          className="flex min-w-0 flex-1 flex-col gap-1.5 rounded-md bg-accent/10 p-1.5"
        >
          <span className="flex min-h-4 items-center gap-1">
            <span className="size-1.5 shrink-0 rounded-full bg-accent-fill" />
            {column ? (
              <Text as="span" variant="caption" truncate className="font-medium">
                {column.name}
              </Text>
            ) : (
              <span className="h-1 w-1/2 rounded-sm bg-accent/30" />
            )}
          </span>
          {(column?.titles ?? [null, null]).map((title, position) => (
            <span
              key={position}
              className="flex min-h-10 flex-col justify-center gap-1.5 rounded-md bg-background px-1.5 py-1"
            >
              {title ? (
                <Text as="span" variant="caption" truncate>
                  {title}
                </Text>
              ) : (
                <span className="h-1 w-4/5 rounded-sm bg-accent/25" />
              )}
              <span className="flex gap-1">
                <span className="h-1 w-1/3 rounded-sm bg-accent/25" />
                <span className="h-1 w-1/4 rounded-sm bg-divider" />
              </span>
            </span>
          ))}
        </span>
      ))}
    </span>
  );
}
