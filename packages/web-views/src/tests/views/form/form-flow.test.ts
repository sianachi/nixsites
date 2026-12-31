import { describe, expect, it } from 'vitest';
import { resolveFlow } from '../../../form/form-flow';

describe('form visibility', () => {
  const rules = [
    ['only', 'equals'],
    ['different', 'not_equals'],
    ['member', 'contains'],
  ] as const;
  const pages = [
    { visibleWhen: [], blocks: [{ id: 'choice', kind: 'field', visibleWhen: [] }] },
    ...rules.map(([id, operator]) => ({
      visibleWhen: [{ fieldBlockId: 'choice', operator, value: 'Lab' }],
      blocks: [{ id, kind: 'field', visibleWhen: [] }],
    })),
  ];
  it.each([
    { choice: ['Lab'], shown: ['only', 'member'] },
    { choice: ['Lab', 'Other'], shown: ['different', 'member'] },
    { choice: ['Other'], shown: ['different'] },
    { choice: ['Lab equipment'], shown: ['different'] },
    { choice: [], shown: ['different'] },
  ])('matches server branches for $choice and drops hidden answers', ({ choice, shown }) => {
    const flow = resolveFlow(pages, { choice, only: '1', different: '2', member: '3' });
    expect(flow.pages.flatMap((page) => page.blocks.map((block) => block.id))).toEqual([
      'choice',
      ...shown,
    ]);
    expect(Object.keys(flow.answers)).toEqual(['choice', ...shown]);
  });
});
