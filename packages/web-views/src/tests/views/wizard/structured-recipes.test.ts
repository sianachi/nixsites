import { describe, expect, it } from 'vitest';

import {
  STRUCTURED_RECIPES,
  findStructuredRecipe,
  viewForRecipe,
} from '../../../wizard/structured-recipes';

describe('the structured-view recipe registry', () => {
  it('defines every guided action in one registry', () => {
    expect(STRUCTURED_RECIPES.filter((recipe) => recipe.menu === 'structured')).toHaveLength(9);
    expect(STRUCTURED_RECIPES.filter((recipe) => recipe.menu === 'view')).toHaveLength(7);
    expect(STRUCTURED_RECIPES.map((recipe) => recipe.id)).toEqual([
      'board',
      'timeline',
      'gallery',
      'sheet',
      'form',
      'interactive-form',
      'chart',
      'calendar',
      'list',
      'checklist',
      'matrix',
      'outline',
      'properties',
      'graph',
      'drive',
      'habit-tracker',
    ]);
  });

  it.each(STRUCTURED_RECIPES)('builds a complete $id starting view', (recipe) => {
    const view = viewForRecipe(recipe, recipe.properties);

    expect(view.kind).toBe(recipe.viewKind);
    expect(view.name).toBe(recipe.defaultViewName);
    // A checklist shows one chosen property beside each line, so it starts with none rather than
    // every property the recipe declares.
    expect(view.columns).toEqual(
      recipe.viewKind === 'checklist'
        ? []
        : ['title', ...recipe.properties.map((property) => property.key)],
    );
    expect(view.companionViewId).toBeNull();
    expect(view.companionPlacement).toBeNull();
  });

  it('prefills the complete first page for an interactive form', () => {
    const recipe = findStructuredRecipe('interactive-form');
    expect(recipe).not.toBeNull();
    if (recipe === null) return;

    const form = viewForRecipe(recipe, recipe.properties).interactiveForm;
    expect(form?.pages).toHaveLength(1);
    expect(form?.pages[0]?.blocks[0]).toMatchObject({
      kind: 'field',
      propertyKey: 'response',
    });
    expect(form?.confirmationTitle).toBe('Response received');
  });

  it('offers no creation route for a retired layout', () => {
    expect(findStructuredRecipe('query')).toBeFalsy();
  });
});
