import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { UndoProvider } from '@nix/ui';
import { useState, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';

import type { PropertyDefinition } from '@nix/web-collections/core/container-model';
import {
  draftFor,
  draftToAdd,
  validateDraft,
  type StudioDraft,
} from '../../../wizard/creation-studio-model';
import { BasicsStep } from '../../../wizard/creation-studio-steps';
import { findStructuredRecipe, type StructuredRecipeId } from '../../../wizard/structured-recipes';

const status = {
  key: 'status',
  label: 'Status',
  type: 'select',
  options: ['Planned', 'Done'],
  required: false,
};
const priority = { ...status, key: 'priority', label: 'Priority', options: ['Low', 'High'] };
const hours = { key: 'hours', label: 'Hours', type: 'number', options: [], required: false };
const start = { ...hours, key: 'start', label: 'Start', type: 'date' };

function setup(id: StructuredRecipeId, fields?: readonly PropertyDefinition[]) {
  const found = findStructuredRecipe(id);
  if (!found) throw new Error('Missing recipe');
  const recipe = found;
  let latest = fields ? draftToAdd(recipe, fields, []) : draftFor(recipe);
  function Example(): ReactNode {
    const [draft, setDraft] = useState(latest);
    const update = (next: StudioDraft) => {
      latest = next;
      setDraft(next);
    };
    return (
      <UndoProvider>
        <BasicsStep
          recipe={recipe}
          draft={draft}
          existingProperties={fields ?? []}
          showFields={false}
          intent={fields ? 'add' : 'create'}
          onChange={update}
        />
      </UndoProvider>
    );
  }
  render(<Example />);
  return { user: userEvent.setup(), draft: () => latest };
}

describe('the initial setup adapts to the selected view', () => {
  it('edits new column names in place and saves matching choices', async () => {
    const { user, draft } = setup('board');
    const names = screen.getByRole('textbox', { name: 'Column names' });
    await user.clear(names);
    await user.type(names, 'Open{Enter}In review{Enter}Closed');
    expect(draft().view.groupOrder).toEqual(['Open', 'In review', 'Closed']);
    expect(draft().properties[0]?.options).toEqual(draft().view.groupOrder);
    await user.click(screen.getByRole('button', { name: 'Add Due date field' }));
    expect(draft().view.columns).toContain('due_date');
    expect(screen.getByRole('checkbox', { name: 'Due date' })).toBeChecked();
  });
  it('uses a selected existing field without copying it, and makes extra fields explicit', async () => {
    const fields = [status, priority, hours];
    const { user, draft } = setup('board', fields);
    const groupBy = screen.getByRole('combobox', { name: 'What sets the columns?' });
    await user.selectOptions(groupBy, 'priority');
    expect(draft().view.groupBy).toBe('priority');
    expect(draft().view.groupOrder).toEqual([]);
    expect(draft().properties).toHaveLength(0);
    await user.click(screen.getByRole('checkbox', { name: 'Hours' }));
    expect(draft().view.columns).toContain('hours');
    await user.selectOptions(groupBy, screen.getByRole('option', { name: /Create a field/ }));
    expect(draft().properties).toHaveLength(1);
    expect(draft().properties[0]?.key).toBe(draft().view.groupBy);
    const input = screen.getByRole('textbox', { name: /New field/ });
    await user.clear(input);
    await user.type(input, 'Status');
    expect(draft().view.groupBy).not.toBe('status');
    expect(validateDraft(draft(), fields)).toBeNull();
    await user.selectOptions(groupBy, 'status');
    expect(screen.getByText(/still be created/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Remove Status' }));
    expect(draft().properties).toHaveLength(0);
    expect(draft().view.groupBy).toBe('status');
  });
  it('swaps the two matrix axes without requiring a third field', async () => {
    const { user, draft } = setup('matrix', [status, priority]);
    const { groupBy, rowBy } = draft().view;
    await user.selectOptions(screen.getByRole('combobox', { name: 'Rows' }), groupBy ?? '');
    expect(draft().view).toMatchObject({ groupBy: rowBy, rowBy: groupBy, groupOrder: [] });
    expect(draft().properties).toHaveLength(0);
  });
  it('switches calendar layouts and chooses an end date without duplicating the start', async () => {
    const { user, draft } = setup('calendar', [start]);
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Initial calendar view' }),
      'day',
    );
    const end = screen.getByRole('combobox', { name: 'End' });
    await user.selectOptions(end, '$new');
    expect(draft().view).toMatchObject({
      dateProperty: 'start',
      mode: 'day',
      endDateProperty: 'end',
    });
    expect(draft().properties.map((field) => field.key)).toEqual(['end']);
  });
  it('selects the measure and field in one action and enables time axis options only for dates', async () => {
    const { user, draft } = setup('chart', [hours, status, start]);
    const measure = screen.getByRole('combobox', { name: 'Measure' });
    await user.selectOptions(measure, 'hours');
    expect(draft().view).toMatchObject({ measure: 'sum', measureProperty: 'hours' });
    await user.selectOptions(measure, '');
    expect(draft().view).toMatchObject({ measure: 'count', measureProperty: null });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Group by' }), 'start');
    expect(draft().view.chart?.period).toBe('month');
  });
  it('binds question copy, response placement, and publication to the form draft', async () => {
    const { user, draft } = setup('interactive-form');
    const input = screen.getByRole('textbox', { name: 'First question' });
    await user.clear(input);
    await user.type(input, 'Feedback?');
    await user.click(screen.getByRole('checkbox', { name: 'Require an answer' }));
    await user.click(screen.getByRole('button', { name: 'Side by side' }));
    expect(draft().view.interactiveForm?.pages[0]?.blocks[0]).toMatchObject({
      text: 'Feedback?',
      required: true,
      propertyKey: 'response',
    });
    expect(draft()).toMatchObject({ publish: false, companionPlacement: 'beside' });
  });
  it('allows an existing date to drive a companion even with no new fields', async () => {
    const { user, draft } = setup('interactive-form', [
      start,
      { ...hours, key: 'response', type: 'text', label: 'Response' },
    ]);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Companion' }), 'calendar');
    expect(draft().companionKind).toBe('calendar');
    expect(draft().properties).toHaveLength(0);
  });
});
