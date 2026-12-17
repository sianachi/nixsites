import { describe, expect, it } from 'vitest';

import { beginColumnResize, moveColumnResize } from '../../../sheet/column-resize';

const begin = (): ReturnType<typeof beginColumnResize> =>
  beginColumnResize({ col: 0, pointerId: 1, clientX: 200, width: 128 });

describe('column resize drag arithmetic', () => {
  it('returns the same drag instance when the clamped width is unchanged', () => {
    const drag = moveColumnResize(begin(), -5000);
    expect(moveColumnResize(drag, -6000)).toBe(drag);
  });
});
