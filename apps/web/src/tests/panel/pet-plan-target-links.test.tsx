import type { PetPlanPreparedStep } from '@nix/api-client';
import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { PetPlanTargetLinks } from '../../panel/pet-plan-preview';

const workspaceId = '11111111-1111-4111-8111-111111111111';
const stepId = '22222222-2222-4222-8222-222222222222';
const itemId = '33333333-3333-4333-8333-333333333333';
const parentId = '44444444-4444-4444-8444-444444444444';
function step(capability: string, args: PetPlanPreparedStep['arguments']): PetPlanPreparedStep {
  return {
    id: stepId,
    capability,
    arguments: args,
    executor: 'server',
    status: 'pending',
    fields: [],
    effect: { description: 'Review the prepared operation', parameters: {} },
  };
}

it('distinguishes the target item from its destination', () => {
  render(
    <PetPlanTargetLinks
      workspaceId={workspaceId}
      step={step('workspace.move_item', { itemId, parentId })}
    />,
  );
  expect(screen.getByRole('link', { name: 'Inspect target item' })).toHaveAttribute(
    'href',
    `/w/${workspaceId}?item=${itemId}`,
  );
  expect(screen.getByRole('link', { name: 'Inspect destination' })).toHaveAttribute(
    'href',
    `/w/${workspaceId}?item=${parentId}`,
  );
});
