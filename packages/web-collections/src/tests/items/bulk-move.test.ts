import { describe, expect, it, vi } from 'vitest';

import {
  describeBulkMove,
  dropRefusal,
  executeBulkMove,
  isInsideSelection,
  planBulkMove,
} from '../../items/bulk-move';
import type { TreeItem } from '../../items/use-workspace-tree';

function node(id: string, parentId: string | null): TreeItem {
  return {
    id,
    title: id,
    type: 'note',
    parentId,
    hasChildren: false,
    seq: 0,
    lifecycleState: 'active',
  };
}

// root -> a -> b -> c, and a sibling d at the root.
const items = new Map<string, TreeItem>([
  ['a', node('a', null)],
  ['b', node('b', 'a')],
  ['c', node('c', 'b')],
  ['d', node('d', null)],
]);
const find = (id: string): TreeItem | null => items.get(id) ?? null;

describe('planBulkMove', () => {
  it('drops a selected descendant of a selected ancestor, so nothing moves twice', () => {
    const plan = planBulkMove(['c', 'a', 'd'], find);
    expect(plan.ids).toEqual(['a', 'd']);
    expect(plan.carried).toEqual(['c']);
  });

  it('keeps an id the tree has not loaded, leaving the server to judge it', () => {
    expect(planBulkMove(['zz'], find).ids).toEqual(['zz']);
  });
});

describe('isInsideSelection', () => {
  it('refuses the selection itself and anything under it, and allows the root', () => {
    const selected = new Set(['b']);
    expect(isInsideSelection('b', selected, find)).toBe(true);
    expect(isInsideSelection('c', selected, find)).toBe(true);
    expect(isInsideSelection('a', selected, find)).toBe(false);
    expect(isInsideSelection(null, selected, find)).toBe(false);
  });
});

describe('executeBulkMove', () => {
  type Move = (
    id: string,
    parentId: string | null,
    afterId: string | null,
  ) => Promise<{ refusal: string | null }>;

  it('reports every refusal by name and reason rather than a blanket success', async () => {
    const move = vi
      .fn<Move>()
      .mockImplementation((id) =>
        Promise.resolve({ refusal: id === 'd' ? 'That would make a cycle.' : null }),
      );
    const outcome = await executeBulkMove({ move }, ['a', 'd'], 'x');
    expect(move).toHaveBeenCalledTimes(2);
    expect(move).toHaveBeenNthCalledWith(1, 'a', 'x', null);
    expect(outcome.moved).toEqual(['a']);
    expect(outcome.refused).toEqual([{ id: 'd', reason: 'That would make a cycle.' }]);
    expect(describeBulkMove(outcome, 1, find)).toBe(
      '1 of 2 items moved. Not moved: "d": That would make a cycle. 1 selected item moved with their parent.',
    );
    expect(describeBulkMove({ moved: ['a'], refused: [] }, 0, find)).toBe('1 item moved.');
  });

  it('moves one at a time, in selection order, so the items land in that order', async () => {
    let active = 0;
    let peak = 0;
    const started: string[] = [];
    const move = vi.fn<Move>(async (id) => {
      started.push(id);
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, id === 'i0' ? 10 : 1));
      active--;
      return { refusal: id === 'i1' ? `No ${id}.` : null };
    });
    const ids = ['i0', 'i1', 'i2', 'i3'];
    const outcome = await executeBulkMove({ move }, ids, null);
    expect(peak).toBe(1);
    expect(started).toEqual(ids);
    expect(outcome.moved).toEqual(['i0', 'i2', 'i3']);
    expect(outcome.refused.map((entry) => entry.id)).toEqual(['i1']);
  });

  it('names the first three failures and counts the rest', () => {
    const refused = ['a', 'b', 'c', 'd', 'zz'].map((id) => ({ id, reason: 'Locked.' }));
    expect(describeBulkMove({ moved: [], refused }, 0, find)).toBe(
      '0 of 5 items moved. Not moved: "a": Locked; "b": Locked; "c": Locked; and 2 more.',
    );
  });
});

describe('dropRefusal', () => {
  it('refuses a drop onto the dragged item or anything beneath it', () => {
    expect(dropRefusal(['a'], 'a', find)).toBe('An item cannot be moved inside itself.');
    expect(dropRefusal(['a'], 'c', find)).toBe('An item cannot be moved inside itself.');
  });

  it('allows a sibling and refuses a target that takes no children', () => {
    expect(dropRefusal(['a'], 'd', find)).toBeNull();
    items.set('d', { ...node('d', null), noChildren: true });
    expect(dropRefusal(['a'], 'd', find)).toBe('d does not accept new children.');
    items.set('d', node('d', null));
  });
});
