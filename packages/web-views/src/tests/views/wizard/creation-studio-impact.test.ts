import { expect, it } from 'vitest';

import { studioImpact } from '../../../wizard/creation-studio-impact';
import { draftFor, draftToAdd, FALLBACK_RECIPE } from '../../../wizard/creation-studio-model';
import { STRUCTURED_RECIPES } from '../../../wizard/structured-recipes';

it.each(STRUCTURED_RECIPES)(
  'describes a new $id without promising to create sample data',
  (recipe) => {
    const impact = studioImpact(draftFor(recipe), 'create', []);
    if (recipe.id === 'properties') expect(impact).not.toContain('Includes a Properties view');
    else expect(impact).toContain('Includes a Properties view');
    expect(impact).not.toMatch(/undefined|null|Example 1/);
  },
);

it('distinguishes a reused grouping field from a new field', () => {
  const existing = [
    { key: 'stage', label: 'Stage', type: 'select', required: false, options: ['Open', 'Done'] },
  ];
  const draft = draftToAdd(FALLBACK_RECIPE, existing, []);
  expect(studioImpact(draft, 'add', existing)).toBe('Groups cards by Stage. No new fields.');
  expect(studioImpact(draftFor(FALLBACK_RECIPE), 'create', [])).toContain(
    'Adds Status as a new field.',
  );
});

it('includes companion position and public sharing even while editing', () => {
  const draft = draftFor(FALLBACK_RECIPE);
  const impact = studioImpact(
    {
      ...draft,
      view: { ...draft.view, kind: 'interactive_form' },
      publish: true,
      companionKind: 'list',
      companionPlacement: 'beside',
    },
    'edit',
    [],
  );
  expect(impact).toContain('Publishes a public response link.');
  expect(impact).toContain('Shows List beside the main view.');
});
