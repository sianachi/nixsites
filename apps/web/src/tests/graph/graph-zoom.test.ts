import { describe, expect, it } from 'vitest';

import { stepIn, stepOut } from '../../graph/graph-zoom';

/** The zoom ladder, tested as arithmetic: a step that runs off either end is the defect to rule out. */
describe('stepping the zoom', () => {
  it('saturates at the ceiling and the floor', () => {
    expect(stepIn(3)).toBe(3);
    expect(stepOut(0.25)).toBe(0.25);
  });
});
