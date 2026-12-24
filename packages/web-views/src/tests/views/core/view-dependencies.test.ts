import { describe, expect, it } from 'vitest';
import { filterGroup } from '@nix/web-collections/core/container-model';
import { aView, property } from '@nix/web-collections/testing/view-fixture';
import { EMPTY_CHART_OPTIONS } from '../../../chart/chart-options';
import {
  canReplaceViewField,
  invalidViewDependencies,
  remapViewChoices,
  repairViewField,
  viewDependencies,
} from '../../../core/view-dependencies';

const condition = { property: 'status', operator: 'equals', value: 'Planned' };
const unrelated = { ...condition, property: 'priority' };
const board = aView({
  name: 'Work',
  kind: 'board',
  groupBy: 'status',
  groupOrder: ['Planned', 'Active', 'Done'],
  groupLimits: [
    { group: 'Planned', limit: 4 },
    { group: 'Active', limit: 3 },
  ],
  collapsedGroups: ['Active'],
  columns: ['status', 'priority'],
  filters: [filterGroup([condition, unrelated])],
});

describe('field changes in saved views', () => {
  it('swaps choices simultaneously, including group metadata and nested filters', () => {
    const renamed = remapViewChoices(
      board,
      'status',
      new Map([
        ['Planned', 'Active'],
        ['Active', 'Planned'],
      ]),
    );
    expect(renamed).toMatchObject({
      groupOrder: ['Active', 'Planned', 'Done'],
      groupLimits: [
        { group: 'Active', limit: 4 },
        { group: 'Planned', limit: 3 },
      ],
      collapsedGroups: ['Planned'],
      filters: [filterGroup([{ ...condition, value: 'Active' }, unrelated])],
    });
    expect(board.groupOrder).toEqual(['Planned', 'Active', 'Done']);
  });

  it('merges duplicate columns and converts cleared choices to empty-value rules', () => {
    const merged = remapViewChoices(board, 'status', new Map([['Planned', 'Active']]));
    expect(merged.groupOrder).toEqual(['Active', 'Done']);
    expect(merged.groupLimits).toHaveLength(1);
    const cleared = remapViewChoices(board, 'status', new Map([['Planned', null]]));
    expect(cleared.filters).toEqual([
      filterGroup([{ ...condition, operator: 'is-empty', value: '' }, unrelated]),
    ]);
    expect(cleared.groupOrder).toEqual(['Active', 'Done']);
  });

  it('requires a compatible grouping field and resets column metadata on reassignment', () => {
    expect(viewDependencies(board, 'status')).toEqual(['Columns', 'Visible field', 'Filter']);
    expect(repairViewField(board, 'status', null)).toBe(board);
    const incompatible = property('status', 'Status', 'text');
    const replacement = property('priority', 'Priority', 'select');
    expect(invalidViewDependencies([board], [incompatible, replacement])).toEqual([
      'Work needs a compatible field for status.',
    ]);
    const fixed = repairViewField(board, 'status', replacement);
    expect(fixed).toMatchObject({
      groupBy: 'priority',
      columns: ['priority'],
      groupLimits: [],
      groupOrder: [],
      collapsedGroups: [],
    });
    expect(viewDependencies(fixed, 'status')).toEqual([]);
    expect(invalidViewDependencies([fixed], [replacement])).toEqual([]);
  });

  it('preserves remaining sort order and conditions when optional uses are removed', () => {
    const view = aView({
      filters: board.filters,
      sortBy: 'status',
      sorts: [
        { property: 'status', descending: false },
        { property: 'priority', descending: true },
      ],
    });
    expect(repairViewField(view, 'status', null)).toMatchObject({
      filters: [unrelated],
      sortBy: 'priority',
      sortDescending: true,
      sorts: [{ property: 'priority', descending: true }],
    });
  });

  it('respects date, numeric and distinct matrix bindings', () => {
    const chart = aView({
      kind: 'chart',
      groupBy: 'when',
      measure: 'sum',
      measureProperty: 'cost',
      chart: { ...EMPTY_CHART_OPTIONS, splitBy: 'status', stacked: true },
    });
    const status = property('status', 'Status', 'select');
    expect(canReplaceViewField(chart, 'cost', status)).toBe(false);
    expect(repairViewField(chart, 'status', null).chart).toMatchObject({
      splitBy: null,
      stacked: null,
    });
    expect(
      canReplaceViewField(
        aView({ kind: 'matrix', rowBy: 'owner', groupBy: 'status' }),
        'owner',
        status,
      ),
    ).toBe(false);
    expect(
      canReplaceViewField(aView({ kind: 'calendar', dateProperty: 'when' }), 'when', status),
    ).toBe(false);
  });

  it('keeps question IDs stable and follows visibility rules on pages and blocks', () => {
    const rule = { fieldBlockId: 'q1', operator: 'equals', value: 'Planned' };
    const question = {
      id: 'q1',
      kind: 'field',
      propertyKey: 'status',
      text: 'Status',
      help: null,
      required: false,
      identityRole: null,
      visibleWhen: [],
    };
    const view = aView({
      kind: 'interactive_form',
      interactiveForm: {
        titleMode: 'field',
        titleFieldBlockId: 'q1',
        confirmationTitle: 'Thanks',
        confirmationMessage: 'Saved',
        pages: [
          { id: 'p1', title: 'Start', description: null, visibleWhen: [], blocks: [question] },
          {
            id: 'p2',
            title: 'Details',
            description: null,
            visibleWhen: [rule],
            blocks: [{ ...question, id: 'q2', propertyKey: 'name', visibleWhen: [rule] }],
          },
        ],
      },
    });
    expect(viewDependencies(view, 'status')).toEqual(['Form question', 'Form condition']);
    expect(canReplaceViewField(view, 'status', null)).toBe(false);
    const cleared = remapViewChoices(view, 'status', new Map([['Planned', null]]));
    expect(
      invalidViewDependencies(
        [cleared],
        [property('status', 'Status', 'select'), property('name', 'Name', 'text')],
      ),
    ).toEqual(['Choose a new value or remove the empty condition in Everything.']);
    const changed = remapViewChoices(view, 'status', new Map([['Planned', 'Next']]));
    expect(changed.interactiveForm?.pages[1]).toMatchObject({
      visibleWhen: [{ ...rule, value: 'Next' }],
      blocks: [{ visibleWhen: [{ ...rule, value: 'Next' }] }],
    });
    const rebound = repairViewField(changed, 'status', property('stage', 'Stage', 'select'));
    expect(rebound.interactiveForm?.pages[0]?.blocks[0]).toMatchObject({
      id: 'q1',
      propertyKey: 'stage',
    });
  });
});
