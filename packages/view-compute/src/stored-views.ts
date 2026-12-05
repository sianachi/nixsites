const KINDS = [
  'list',
  'chat',
  'habit_tracker',
  'board',
  'calendar',
  'gallery',
  'timeline',
  'sheet',
  'form',
  'query',
  'interactive_form',
  'drive',
  'checklist',
  'outline',
  'properties',
  'custom',
  'graph',
  'matrix',
  'chart',
];

interface StoredView extends Record<string, unknown> {
  id: string;
  kind: string;
  name: string;
  sortBy: string | null;
  sortDescending: boolean;
}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Read Core's stored entries: ignore unknown kinds, keep the first valid id, and expose its primary sort. */
export function readStoredViews(document: Record<string, unknown> | null): StoredView[] {
  const views: StoredView[] = [];
  const seen = new Set<string>();
  for (const entry of (Array.isArray(document?.views) ? document.views : []) as unknown[]) {
    if (!record(entry)) continue;
    const { id, kind } = entry;
    if (
      typeof id !== 'string' ||
      id === '' ||
      typeof kind !== 'string' ||
      !KINDS.includes(kind) ||
      seen.has(id)
    )
      continue;
    seen.add(id);
    const primary = (Array.isArray(entry.sorts) ? (entry.sorts as unknown[]) : []).find(
      (sort): sort is { property: string; descending?: boolean } =>
        record(sort) && typeof sort.property === 'string' && sort.property !== '',
    );
    views.push({
      ...entry,
      id,
      kind,
      name: typeof entry.name === 'string' ? entry.name : id,
      sortBy: primary?.property ?? (typeof entry.sortBy === 'string' ? entry.sortBy : null),
      sortDescending: primary ? primary.descending === true : entry.sortDescending === true,
    });
  }
  return views;
}
