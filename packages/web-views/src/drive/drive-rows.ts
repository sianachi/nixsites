import type { MenuEntry } from '@nix/ui';
import type { DragEvent } from 'react';

import { formatBytes, formatWhen } from '@nix/web-collections/items/file-facts';
import type { Item } from '@nix/web-collections/core/container-model';
import { kindOf } from './drive-sort';
import type { DriveFileInfo } from './use-drive-file-info';

/** Kind, size and date as one line: the detail one tap away, not on every row. */
export function rowDetail(item: Item, info: DriveFileInfo | undefined): string {
  const kind = kindOf(item, info);
  const size =
    item.type === 'file' && info?.status === 'ready'
      ? ` · ${formatBytes(info.record.current.byteLength)}`
      : '';
  return `${kind}${size} · ${formatWhen(item.updatedAt)}`;
}

/** What a row says about itself under its name: kind, size, a folder's item count, and when. */
export function rowFacts(item: Item, info: DriveFileInfo | undefined, childCount: number): string {
  const size =
    item.type === 'file' && info?.status === 'ready'
      ? formatBytes(info.record.current.byteLength)
      : null;
  const count =
    childCount > 0 ? `${String(childCount)} ${childCount === 1 ? 'item' : 'items'}` : null;
  return [kindOf(item, info), size, count, formatWhen(item.updatedAt)]
    .filter((part) => part !== null)
    .join(' · ');
}

/** A file whose picture is a real thumbnail (an image), rather than a type icon. */
export function isImageRow(item: Item, info: DriveFileInfo | undefined): boolean {
  return (
    item.type === 'file' &&
    !item.hasChildren &&
    info?.status === 'ready' &&
    info.record.current.mediaType.startsWith('image/')
  );
}

export interface RowsProps {
  readonly rows: readonly Item[];
  /** Loaded item counts by folder id; a folder not loaded yet is absent. */
  readonly childCounts: ReadonlyMap<string, number>;
  /** Opens the quick look on a file; absent where there is nothing to preview. */
  readonly onPreview: (itemId: string) => void;
  readonly fileInfo: ReadonlyMap<string, DriveFileInfo>;
  readonly dropTargetRow: string | null;
  readonly onOpen: (itemId: string) => void;
  readonly rowContextMenu: (item: Item) => MenuEntry[];
  readonly onDragStart: (item: Item, event: DragEvent<HTMLElement>) => void;
  readonly onDragOver: (item: Item, event: DragEvent<HTMLElement>) => void;
  readonly onDragEnd: () => void;
  readonly onDrop: (item: Item, event: DragEvent<HTMLElement>) => void;
}
