import { expect, it } from 'vitest';
import { aView, property } from '@nix/web-collections/testing/view-fixture';
import { describePlan, type DraftData } from '../../../core/structure-plan';
const status = { ...property('status', 'Status', 'select'), options: ['Ready', 'Done'] };
const ref = { ...property('ref', 'Reference', 'text'), unique: true };
const board = aView({ kind: 'board', groupBy: 'status', groupOrder: ['Ready', 'Done'] });
const base: DraftData = {
  fields: [status, ref],
  views: [board],
  defaultView: board.id,
  hideDocument: false,
  inherit: true,
  migrations: [],
  fills: {},
};
it('remaps the view and preserves inheritance, uniqueness and the base version', () => {
  const draft = {
    ...base,
    fields: [{ ...status, options: ['Active', 'Done'] }, ref],
    migrations: [{ key: 'status', from: 'Ready', to: 'Active' }],
  };
  const inherited = property('owner', 'Owner', 'text');
  const result = describePlan(base, draft, [inherited], 'current');
  expect(result.refusal).toBeNull();
  expect(result.request.views).toMatchObject({
    expectedVersion: 'current',
    views: [{ groupOrder: ['Active', 'Done'] }],
  });
  expect(result.effectiveFields).toContain(inherited);
  expect(result.request.schema.properties).toHaveLength(2);
  expect(result.request.schema.properties[1]?.unique).toBe(true);
  expect(result.request.baseSchema.properties[0]?.options).toEqual(['Ready', 'Done']);
});
it('blocks a lost board column and a fill that is no longer an option', () => {
  expect(describePlan(base, { ...base, fields: [ref] }, [], null).refusal).toContain('status');
  expect(
    describePlan(
      base,
      { ...base, fields: [{ ...status, required: true }, ref], fills: { status: 'Missing' } },
      [],
      null,
    ).refusal,
  ).toContain('Status');
});
it('distinguishes a reorder from an untouched draft', () => {
  expect(describePlan(base, base, [], null).changes).toEqual([]);
  expect(describePlan(base, { ...base, fields: [ref, status] }, [], null).changes).toEqual([
    'Reorder fields',
  ]);
});
