import { dailyNoteIds, dayNumber } from '@nix/view-compute';
import type { MirrorItem } from '@nix/sync-core/mirror';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const datedRoute = new RegExp(
  `^/api/v1/workspaces/(${UUID})/daily-notes/(\\d{4}-\\d{2}-\\d{2})$`,
  'i',
);

export function datedNoteRoute(path: string): { workspace: string; day: string } | null {
  const match = datedRoute.exec(path);
  return match?.[1] && match[2] && dayNumber(match[2]) !== null
    ? { workspace: match[1].toLowerCase(), day: match[2] }
    : null;
}

export type DailyNoteLookup = { itemId: string } | 'locked' | 'trash' | 'unavailable';

/** Only opens notes already present. Core decides which generation and folder a new day can use. */
export async function findDailyNote(
  readItems: (ids: string[]) => Promise<MirrorItem[]>,
  workspace: string,
  day: string,
): Promise<DailyNoteLookup> {
  const ids = await dailyNoteIds(workspace, day);
  const local = new Map(
    (await readItems(ids))
      .filter((item) => item.workspaceId === workspace && item.lifecycleState !== 'purged')
      .map((item) => [item.id, item]),
  );
  const id = ids.findLast((candidate) => local.has(candidate));
  if (id === undefined) return 'unavailable';
  let item = local.get(id);
  const seen = new Set<string>();
  while (item && item.workspaceId === workspace && !seen.has(item.id)) {
    if (item.lifecycleState !== 'active') return 'trash';
    if (item.locked) return 'locked';
    if (item.parentId === null) return { itemId: id };
    seen.add(item.id);
    [item] = await readItems([item.parentId]);
  }
  return 'unavailable';
}
