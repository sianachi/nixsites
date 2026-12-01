import { describe, expect, it } from 'vitest';

import { draftFor, newItemViews } from '../../../wizard/creation-studio-model';
import { findStructuredRecipe } from '../../../wizard/structured-recipes';

const draftOf = (id: 'board' | 'properties') => {
  const recipe = findStructuredRecipe(id);
  if (recipe === null) throw new Error(`no ${id} recipe`);
  return draftFor(recipe);
};

describe('newItemViews', () => {
  it('adds a Properties view after the designed one, which stays first', () => {
    const views = newItemViews(draftOf('board'));
    expect(views.map((view) => view.kind)).toEqual(['board', 'properties']);
  });

  it('does not repeat it when the item is already a Properties view', () => {
    expect(newItemViews(draftOf('properties')).map((view) => view.kind)).toEqual(['properties']);
  });
});
