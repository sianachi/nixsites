import { navigation, type NixClient, type ItemPath } from '@nix/api-client';
import { itemSubtreeIds } from '@nix/web-foundation/lib/item-children-changed';
import type { TreeItem } from './use-workspace-tree';

function convert(row: ItemPath['path'][number]): TreeItem {
  return { ...row, defaultViewKind: row.defaultViewKind ?? null, seq: Number(row.seq) };
}

interface RevealedPath {
  readonly rows: ReadonlyMap<string, TreeItem>;
  readonly parents: ReadonlySet<string>;
}

/** A partial sibling page must never replace a whole folder. Stage the pages until complete. */
export async function loadItemPath(
  client: NixClient,
  workspaceId: string,
  itemId: string,
  signal: AbortSignal,
): Promise<RevealedPath> {
  const rows = new Map<string, TreeItem>();
  const cursors = new Set<string>();
  let path: readonly TreeItem[] | undefined;
  let cursor: string | undefined;
  do {
    const page = await client.query(navigation.itemPath(workspaceId, itemId, cursor), {
      signal,
      forceRefresh: true,
    });
    signal.throwIfAborted();
    if (!path) path = page.path.map(convert);
    else if (
      path.length !== page.path.length ||
      path.some((row, i) => row.id !== page.path[i]?.id || row.parentId !== page.path[i].parentId)
    )
      throw new Error('The item moved during reveal.');
    for (const row of page.siblings) {
      if (rows.has(row.id)) throw new Error('A sibling moved during reveal.');
      rows.set(row.id, convert(row));
    }
    cursor = page.nextCursor ?? undefined;
    if (cursor) {
      if (cursors.has(cursor)) throw new Error('Repeated path cursor.');
      cursors.add(cursor);
    }
  } while (cursor);
  const parents = new Set<string>();
  for (const row of path) {
    if (!row.parentId) {
      rows.set(row.id, row);
      continue;
    }
    parents.add(row.parentId);
    if (rows.get(row.id)?.parentId !== row.parentId) throw new Error('The path is incomplete.');
  }
  return { rows, parents };
}

/** Preserve other expanded branches and remove stale copies left behind by a move. */
export function replacePath(
  current: readonly TreeItem[],
  { rows, parents }: RevealedPath,
): readonly TreeItem[] {
  const missing = current.filter(
    (item) => item.parentId && parents.has(item.parentId) && !rows.has(item.id),
  );
  const kept = current.filter((item) => !rows.has(item.id));
  const removed = itemSubtreeIds(
    kept,
    missing.map((item) => item.id),
  );
  return [...kept.filter((item) => !removed.has(item.id)), ...rows.values()];
}
