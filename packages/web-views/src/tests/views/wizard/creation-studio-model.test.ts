import { describe, expect, it } from 'vitest';

import {
  compiledViews,
  draftFor,
  draftToAdd,
  refreshViewProperties,
  validateDraft,
} from '../../../wizard/creation-studio-model';
import { findStructuredRecipe, STRUCTURED_RECIPES } from '../../../wizard/structured-recipes';

function recipe(id: string) {
  const result = findStructuredRecipe(id);
  if (!result) throw new Error(`Missing ${id} recipe`);
  return result;
}

const stage = {
  key: 'stage',
  label: 'Stage',
  type: 'select',
  options: ['Open', 'Closed'],
  required: false,
};
const due = { ...stage, key: 'due', label: 'Due', type: 'date', options: [] };
const owner = { ...due, key: 'owner', label: 'Owner', type: 'text' };

describe('the setup that will actually be saved', () => {
  it.each(STRUCTURED_RECIPES)('starts $id with valid bindings on both paths', (entry) => {
    expect(validateDraft(draftFor(entry))).toBeNull();
    expect(validateDraft(draftToAdd(entry, [], []))).toBeNull();
  });

  it('reuses an existing select and date without redeclaring either or replacing a view', () => {
    const fields = [stage, due];
    const board = recipe('board');
    const draft = draftToAdd(board, fields, [draftFor(board).view]);
    expect(draft.properties).toEqual([]);
    expect(draft.view).toMatchObject({
      id: 'board-2',
      groupBy: 'stage',
      groupOrder: stage.options,
    });
    const views = compiledViews({ ...draft, companionKind: 'calendar' }, fields);
    expect(views[1]).toMatchObject({ dateProperty: 'due', id: views[0]?.companionViewId });
  });

  it('creates a distinct field only when a compatible one is unavailable', () => {
    const fields = [{ ...owner, key: 'status', label: 'Status' }];
    const draft = draftToAdd(recipe('board'), fields, []);
    expect(draft.properties).toMatchObject([{ key: 'status-2', type: 'select' }]);
    expect(draft.view.groupBy).toBe('status-2');
    expect(validateDraft(draft, fields)).toBeNull();
    expect(validateDraft(draftFor(recipe('board')), fields)).toContain('distinct name');
  });

  it('reserves a matching second matrix axis and rejects using it for both axes', () => {
    const fields = [{ ...stage, key: 'importance', label: 'Importance' }];
    const draft = draftToAdd(recipe('matrix'), fields, []);
    expect(draft.properties).toMatchObject([{ key: 'urgency' }]);
    expect(draft.view).toMatchObject({ groupBy: 'urgency', rowBy: 'importance' });
    const invalid = { ...draft, view: { ...draft.view, groupBy: 'importance' } };
    expect(validateDraft(invalid, fields)).toContain('different');
  });

  it('leaves the end optional, reuses task completion and normalizes a date grouping', () => {
    const complete = { ...due, key: 'finished', label: 'Finished', type: 'completion' };
    const timeline = draftToAdd(recipe('timeline'), [due], []);
    expect(timeline.properties).toEqual([]);
    expect(timeline.view).toMatchObject({ dateProperty: 'due', endDateProperty: null });
    expect(draftToAdd(recipe('checklist'), [complete], []).view.doneProperty).toBe('finished');
    const chart = draftToAdd(recipe('chart'), [due], []);
    expect(chart.view).toMatchObject({ groupBy: 'due', chart: { period: 'month' } });
    const invalid = { ...chart, view: { ...chart.view, measure: 'sum', measureProperty: 'due' } };
    expect(validateDraft(invalid, [due])).toContain('numeric');
  });

  it('never uses unrelated text for a response and follows a renamed answer field', () => {
    const draft = draftToAdd(recipe('interactive-form'), [owner], []);
    expect(draft.properties).toMatchObject([{ key: 'response' }]);
    const answer = { ...owner, key: 'answer', label: 'Answer' };
    const next = refreshViewProperties(draft.view, [answer], [owner], draft.properties);
    expect(next.interactiveForm?.pages[0]?.blocks[0]).toMatchObject({
      propertyKey: 'answer',
      text: 'Answer',
    });
  });

  it('drops optional arrangements tied to a removed draft field only', () => {
    const view = {
      ...draftFor(recipe('sheet')).view,
      columns: ['title', 'stage', 'owner'],
      sortBy: 'owner',
      filters: [
        { property: 'stage', operator: 'equals', value: 'Open' },
        { property: 'owner', operator: 'equals', value: 'Alex' },
      ],
    };
    expect(refreshViewProperties(view, [], [stage], [owner])).toMatchObject({
      columns: ['title', 'stage'],
      sortBy: null,
      filters: [{ property: 'stage', operator: 'equals', value: 'Open' }],
    });
  });

  it('renames a visible field in place without undoing grouping, order, filters or hidden columns', () => {
    const view = {
      ...draftFor(recipe('board')).view,
      columns: ['owner', 'title'],
      groupBy: 'stage',
      groupOrder: ['Closed', 'Open'],
      sortBy: 'owner',
      filters: [{ property: 'owner', operator: 'equals', value: 'Alex' }],
    };
    const lead = { ...owner, key: 'lead', label: 'Lead' };
    expect(refreshViewProperties(view, [lead], [stage, due], [owner])).toMatchObject({
      columns: ['lead', 'title'],
      groupBy: 'stage',
      groupOrder: ['Closed', 'Open'],
      sortBy: 'lead',
      filters: [{ property: 'lead', operator: 'equals', value: 'Alex' }],
    });
  });
});
