import { OPERATIONS, petCapability } from '@nix/api-client';
import { describe, expect, it } from 'vitest';
import { canUseAction } from './action.js';

describe('canUseAction', () => {
  it('refuses every operation the capability file marks human', () => {
    const human = OPERATIONS.filter(({ id }) => petCapability(id)?.mode === 'human');
    expect(human.length).toBeGreaterThan(0);
    for (const operation of human) expect(canUseAction(operation), operation.id).toBe(false);
  });
});
