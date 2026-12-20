import type { Item } from '@nix/web-collections/core/container-model';
import { fileKindLabel } from '@nix/web-collections/items/file-facts';
import { driveBodyKindLabel } from '@nix/web-collections/core/view-axis';
import type { View } from '@nix/web-collections/core/container-model';
import type { DriveFileInfo } from './use-drive-file-info';

export type SortKey = 'name' | 'kind' | 'size' | 'modified';
type SortDirection = 'ascending' | 'descending';

export interface SortState {
  readonly key: SortKey;
  readonly direction: SortDirection;
}

/** The size in bytes this row would sort by, or -1 for anything that is not a file yet. */
function sizeOf(info: DriveFileInfo | undefined): number {
  return info?.status === 'ready' ? info.record.current.byteLength : -1;
}

/** The word this row would sort and print under "Kind". */
export function kindOf(item: Item, info: DriveFileInfo | undefined): string {
  if (item.type !== 'file') return driveBodyKindLabel(item.type);
  if (info?.status === 'ready')
    return fileKindLabel(info.record.current.fileName, info.record.current.mediaType);
  return 'File';
}

const SORT_KEYS: readonly SortKey[] = ['name', 'kind', 'size', 'modified'];

/** The sort stored on the view record; the editor's "title" is the drive's name column. */
export function savedSort(view: Pick<View, 'sortBy' | 'sortDescending'>): SortState {
  const key = view.sortBy === 'title' ? 'name' : SORT_KEYS.find((k) => k === view.sortBy);
  return { key: key ?? 'name', direction: view.sortDescending ? 'descending' : 'ascending' };
}

export function compareRows(
  a: Item,
  b: Item,
  sort: SortState,
  fileInfo: ReadonlyMap<string, DriveFileInfo>,
): number {
  const direction = sort.direction === 'ascending' ? 1 : -1;
  switch (sort.key) {
    case 'name':
      return direction * a.title.localeCompare(b.title);
    case 'kind':
      return direction * kindOf(a, fileInfo.get(a.id)).localeCompare(kindOf(b, fileInfo.get(b.id)));
    case 'size':
      return direction * (sizeOf(fileInfo.get(a.id)) - sizeOf(fileInfo.get(b.id)));
    case 'modified':
      return direction * (Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
  }
}

export const SORT_LABELS: Record<SortKey, string> = {
  name: 'Name',
  kind: 'Kind',
  size: 'Size',
  modified: 'Modified',
};

/** The fields the view editor writes for this sort, so a saved choice reads the same either way. */
export function sortFields(sort: SortState): Pick<View, 'sortBy' | 'sortDescending' | 'sorts'> {
  const descending = sort.direction === 'descending';
  const property = sort.key === 'name' ? 'title' : sort.key;
  return { sortBy: property, sortDescending: descending, sorts: [{ property, descending }] };
}
