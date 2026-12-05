import type { TreeItem, WorkspaceTree } from './use-workspace-tree';

/**
 * Moving several items at once (requirement 7), as data first.
 *
 * The server refuses a move into an item's own subtree, so the plan drops a selected descendant of
 * a selected ancestor: moving the ancestor carries it along, and moving it a second time would
 * either race the first move or be refused. The moves then run one at a time through the tree's
 * own `move`, which is the only write path that keeps the tree and closure in step; there is no
 * batch endpoint, and pretending the sequence is atomic would be a lie the report below exists to
 * avoid.
 *
 * shortcut: sequential moves, because each lands at the end of the target and concurrent ones would
 * scramble the selection order; run them through an ordered batch route once one exists.
 */

export interface BulkMovePlan {
  /** The ids that will be moved, in the order given, descendants of other selected ids dropped. */
  readonly ids: readonly string[];
  /** Selected ids skipped because a selected ancestor carries them. */
  readonly carried: readonly string[];
}

function ancestorsOf(item: TreeItem, find: (id: string) => TreeItem | null): string[] {
  const chain: string[] = [];
  const seen = new Set<string>();
  let parentId = item.parentId;
  while (parentId !== null && !seen.has(parentId)) {
    seen.add(parentId);
    chain.push(parentId);
    parentId = find(parentId)?.parentId ?? null;
  }
  return chain;
}

export function planBulkMove(
  selectedIds: readonly string[],
  find: (id: string) => TreeItem | null,
): BulkMovePlan {
  const selected = new Set(selectedIds);
  const ids: string[] = [];
  const carried: string[] = [];
  for (const id of selectedIds) {
    const item = find(id);
    if (item !== null && ancestorsOf(item, find).some((ancestor) => selected.has(ancestor))) {
      carried.push(id);
    } else {
      ids.push(id);
    }
  }
  return { ids, carried };
}

/** Whether `targetId` is one of `ids` or sits under one of them: a destination the server refuses. */
export function isInsideSelection(
  targetId: string | null,
  ids: ReadonlySet<string>,
  find: (id: string) => TreeItem | null,
): boolean {
  if (targetId === null) return false;
  if (ids.has(targetId)) return true;
  const target = find(targetId);
  return target !== null && ancestorsOf(target, find).some((ancestor) => ids.has(ancestor));
}

/** Why a drop of `ids` onto `targetId` is refused before anything is written, or null. */
export function dropRefusal(
  ids: readonly string[],
  targetId: string,
  find: (id: string) => TreeItem | null,
): string | null {
  if (isInsideSelection(targetId, new Set(ids), find)) {
    return 'An item cannot be moved inside itself.';
  }
  const target = find(targetId);
  return target?.noChildren === true
    ? `${target.title || 'Untitled'} does not accept new children.`
    : null;
}

export interface BulkMoveOutcome {
  readonly moved: readonly string[];
  readonly refused: readonly { readonly id: string; readonly reason: string }[];
}

/** Small enough that a batch stays a trickle against Core's per-minute write limit. */
const WRITE_CONCURRENCY = 4;

/** Runs `run` over `items`, a few at a time; results keep the order of `items`. */
export async function mapBounded<T, R>(
  items: readonly T[],
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await run(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(WRITE_CONCURRENCY, items.length) }, worker));
  return results;
}

/** Names the first three failures with their reasons and counts the rest. */
export function describeFailures(
  failed: readonly { readonly title: string; readonly reason: string }[],
): string {
  const named = failed
    .slice(0, 3)
    .map((entry) => `"${entry.title || 'Untitled'}": ${entry.reason.replace(/\.$/, '')}`);
  const rest = failed.length - named.length;
  return `${[...named, ...(rest > 0 ? [`and ${String(rest)} more`] : [])].join('; ')}.`;
}

/** Moves each id to the end of `targetParentId`, in order, taking every refusal seriously. */
export async function executeBulkMove(
  tree: Pick<WorkspaceTree, 'move'>,
  ids: readonly string[],
  targetParentId: string | null,
): Promise<BulkMoveOutcome> {
  const moved: string[] = [];
  const refused: { id: string; reason: string }[] = [];
  for (const id of ids) {
    const outcome = await tree.move(id, targetParentId, null);
    if (outcome.refusal === null) moved.push(id);
    else refused.push({ id, reason: outcome.refusal });
  }
  return { moved, refused };
}

/** The sentence a bulk move ends with, naming what did not move and why. */
export function describeBulkMove(
  outcome: BulkMoveOutcome,
  carried: number,
  find: (id: string) => TreeItem | null,
): string {
  const total = outcome.moved.length + outcome.refused.length;
  const noun = (count: number): string => (count === 1 ? 'item' : 'items');
  const carriedNote =
    carried === 0 ? '' : ` ${String(carried)} selected ${noun(carried)} moved with their parent.`;
  if (outcome.refused.length === 0) {
    return `${String(total)} ${noun(total)} moved.${carriedNote}`;
  }
  const failures = describeFailures(
    outcome.refused.map(({ id, reason }) => ({ title: find(id)?.title ?? '', reason })),
  );
  return `${String(outcome.moved.length)} of ${String(total)} ${noun(total)} moved. Not moved: ${failures}${carriedNote}`;
}
