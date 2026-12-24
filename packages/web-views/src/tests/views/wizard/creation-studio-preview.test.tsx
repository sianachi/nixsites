import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { draftFor, FALLBACK_RECIPE } from '../../../wizard/creation-studio-model';
import { StudioPreview } from '../../../wizard/creation-studio-preview';
import { exampleItems, previewChart } from '../../../wizard/studio-preview-data';
import { findStructuredRecipe, STRUCTURED_RECIPES } from '../../../wizard/structured-recipes';

function draftOf(kind: string) {
  const recipe = findStructuredRecipe(kind);
  if (!recipe) throw new Error(kind);
  return draftFor(recipe);
}

describe('view setup preview', () => {
  it.each(STRUCTURED_RECIPES)('shows a compact $id preview', (recipe) => {
    render(<StudioPreview draft={draftFor(recipe)} compact />);
    expect(screen.getByRole('heading', { name: recipe.defaultTitle })).toBeVisible();
  });

  it('distinguishes example content from the starting layout', async () => {
    const user = userEvent.setup();
    render(<StudioPreview draft={draftFor(FALLBACK_RECIPE)} />);
    expect(screen.getByText('Example items won’t be created.')).toBeVisible();
    expect(screen.getByText('Draft launch email')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Empty' }));
    expect(screen.queryByText('Draft launch email')).toBeNull();
    expect(screen.getByText('To do (0)')).toBeVisible();
    expect(screen.getByText('No items yet.')).toBeVisible();
  });

  it('reflects unset values and does not manufacture items when adding to an empty collection', () => {
    const draft = draftOf('board');
    const { rerender } = render(<StudioPreview draft={draft} previewItems={[]} />);
    expect(screen.getByText('0 existing items')).toBeVisible();
    expect(screen.queryByRole('group', { name: 'Preview data' })).toBeNull();
    const rows = exampleItems(draft.view, draft.properties).map((item) => ({
      ...item,
      properties: {},
    }));
    rerender(<StudioPreview draft={draft} previewItems={rows} previewTruncated />);
    expect(screen.getByText('Unset (6)')).toBeVisible();
    expect(screen.getByText(/Partial preview/)).toBeVisible();
  });

  it('filters, sorts and shows companion placement using the same children', () => {
    const draft = draftOf('sheet');
    const rows = exampleItems(draft.view, draft.properties);
    const view = {
      ...draft.view,
      filters: [{ property: 'status', operator: 'equals', value: 'Open' }],
      sortBy: 'owner',
      sortDescending: true,
    };
    render(
      <StudioPreview
        draft={{ ...draft, view, companionKind: 'list', companionPlacement: 'beside' }}
        previewItems={rows}
      />,
    );
    const table = within(screen.getByRole('table'));
    expect(screen.getByText('3 of 6 match')).toBeVisible();
    expect(table.getAllByRole('row')[1]).toHaveTextContent('Publish guide');
    expect(table.queryByText('Check mobile layout')).toBeNull();
    expect(screen.getByText(/Beside on wider screens/)).toBeVisible();
    expect(screen.getByText('Check mobile layout')).toBeVisible();
  });

  it('never mutates the saved values when trying a checklist', async () => {
    const draft = draftOf('checklist');
    const rows = exampleItems(draft.view, draft.properties);
    const before = JSON.stringify(rows);
    const user = userEvent.setup();
    render(<StudioPreview draft={draft} previewItems={rows} />);
    const first = screen.getByRole('checkbox', { name: /Draft launch email/ });
    expect(first).toBeChecked();
    await user.click(first);
    expect(first).not.toBeChecked();
    expect(JSON.stringify(rows)).toBe(before);
  });

  it('recomputes chart totals from the selected field', () => {
    const draft = draftOf('chart');
    const items = exampleItems(draft.view, draft.properties).map((row, i) => ({
      ...row,
      properties: { ...row.properties, cost: i + 1 },
    }));
    const chart = previewChart(
      { ...draft.view, measure: 'sum', measureProperty: 'cost' },
      draft.properties,
      items,
    );
    expect(chart.buckets.reduce((sum, bucket) => sum + (bucket.total ?? 0), 0)).toBe(21);
    expect(chart.from).toBeNull();
  });

  it('keeps empty periods on a date axis and counts unplaced items separately', () => {
    const draft = draftOf('chart');
    const items = exampleItems(draft.view, draft.properties)
      .slice(0, 3)
      .map((row, i) => ({
        ...row,
        properties: { date: ['2025-01-01', '2025-01-03', null][i] },
      }));
    const view = {
      ...draft.view,
      groupBy: 'date',
      chart: {
        kind: 'line',
        period: 'day',
        splitBy: null,
        lastPeriods: null,
        from: null,
        to: null,
        cumulative: false,
        rollingAverage: false,
        stacked: false,
      },
    };
    const chart = previewChart(view, draft.properties, items);
    expect(chart.buckets.map((b) => b.children)).toEqual([1, 0, 1]);
    expect(chart.unplaced).toBe(1);
  });
});
