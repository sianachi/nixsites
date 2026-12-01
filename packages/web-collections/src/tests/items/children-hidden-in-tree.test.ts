import { describe, expect, it } from 'vitest';

import { childrenHiddenInTree, type TreeItem } from '../../items/use-workspace-tree';

const NOTE: TreeItem = {
  id: 'a',
  title: 'A',
  type: 'note',
  parentId: null,
  hasChildren: true,
  seq: 1,
  lifecycleState: 'active',
};

describe('childrenHiddenInTree', () => {
  it.each([
    ['a note', {}, false],
    ['a board', { defaultViewKind: 'board' }, false],
    ['a table', { defaultViewKind: 'table' }, false],
    ['a chat', { defaultViewKind: 'chat' }, true],
    ['a calendar', { defaultViewKind: 'calendar' }, true],
    ['a message thread', { type: 'message' }, true],
    ['a group chat', { type: 'chat' }, true],
  ])('defaults for %s', (_kind, change, hidden) => {
    expect(childrenHiddenInTree({ ...NOTE, ...change })).toBe(hidden);
  });

  it('lets the stored choice win either way', () => {
    expect(childrenHiddenInTree({ ...NOTE, hideChildren: true })).toBe(true);
    expect(childrenHiddenInTree({ ...NOTE, defaultViewKind: 'chat', hideChildren: false })).toBe(
      false,
    );
  });
});
