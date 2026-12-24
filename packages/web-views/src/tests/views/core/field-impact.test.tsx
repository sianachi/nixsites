import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import type { PropertyDefinition, View } from '@nix/web-collections/core/container-model';
import {
  recordStoryView,
  storyContainer,
  storyItem,
} from '@nix/web-collections/core/story-container';
import { FieldImpact } from '../../../core/field-impact';
import {
  compareFields,
  fieldReferences,
  type FieldImpactProps,
} from '../../../core/field-impact-model';
import type { StructureImpact } from '../../../core/structure-draft';

const status: PropertyDefinition = {
  key: 'status',
  label: 'Status',
  type: 'select',
  required: false,
  options: ['Doing', 'Done'],
};
const priority: PropertyDefinition = {
  ...status,
  key: 'priority',
  label: 'Priority',
  options: ['Low', 'High'],
};
const board = recordStoryView('board', { name: 'Launch', groupBy: 'status' });
const container = storyContainer(
  [
    storyItem('a', 'Publish guide', 1, { status: 'Doing' }),
    storyItem('b', 'Check edits', 2, { status: 'Done' }),
  ],
  [status, priority],
);

function props(impact: StructureImpact | null = null): FieldImpactProps {
  return {
    container,
    field: { ...status, options: ['In progress', 'Done'] },
    original: status,
    properties: [status, priority],
    inherit: true,
    structure: {
      impact,
      views: [board],
      setViews: vi.fn(),
      checking: false,
      saving: false,
      migrations: [{ key: 'status', from: 'Doing', to: 'In progress' }],
    },
  };
}
function serverSample(): StructureImpact {
  return {
    version: 'preview',
    truncated: false,
    issues: [],
    undoToken: null,
    items: [
      {
        id: 'p',
        title: 'Demo',
        parentId: 'root',
        depth: 1,
        before: { status: 'Doing', hours: 4 },
        after: { status: 'In progress', hours: 4 },
        issues: [],
      },
      {
        id: 'c',
        title: 'Edit captions',
        parentId: 'p',
        depth: 2,
        before: { status: 'Doing', hours: 5 },
        after: { status: 'In progress', hours: 5 },
        issues: [],
      },
    ],
  };
}
describe('field impact', () => {
  it('distinguishes affected items from all loaded items, including a comparison of board columns', async () => {
    const user = userEvent.setup();
    render(<FieldImpact {...props()} />);
    expect(screen.getByRole('heading', { name: 'Launch · column preview' })).toBeVisible();
    expect(screen.getByText(/loaded direct items only/)).toBeVisible();
    expect(screen.queryByText('Check edits')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'All 2' }));
    expect(screen.getByText('Check edits')).toBeVisible();
  });
  it('uses Core scope instead of adding its own items, and keeps nested items off the parent board', () => {
    const userScope = serverSample();
    render(<FieldImpact {...props({ ...userScope, truncated: true })} />);
    expect(screen.queryByText('Publish guide')).toBeNull();
    expect(screen.getByText(/Partial preview/)).toBeVisible();
    expect(screen.getByText('Inside Demo')).toBeVisible();
    expect(screen.getAllByText('Edit captions')).toHaveLength(1);
  });
  it('previews hidden stored values and lets the user repair a required board field', async () => {
    const user = userEvent.setup();
    function Removal() {
      const [views, setViews] = useState<readonly View[]>([board]);
      const original = props();
      if (!original.structure) return null;
      return (
        <>
          <FieldImpact
            {...original}
            field={null}
            properties={[priority]}
            structure={{ ...original.structure, views, setViews, migrations: [] }}
          />
          <output>{views[0]?.groupBy}</output>
        </>
      );
    }
    render(<Removal />);
    expect(screen.getByText(/keeps stored values/)).toBeVisible();
    const select = screen.getByRole('combobox', { name: 'Replace field in Launch' });
    expect(within(select).queryByRole('option', { name: /remove references/i })).toBeNull();
    await user.selectOptions(select, 'priority');
    expect(screen.getByText('priority')).toBeVisible();
    expect(screen.queryByRole('combobox')).toBeNull();
  });
  it('supports half height and expanded previews, Escape and focus restoration', async () => {
    const user = userEvent.setup();
    render(<FieldImpact {...props()} />);
    const peek = screen.getByRole('button', { name: '1 value will change' });
    await user.click(peek);
    expect(peek).toHaveAttribute('aria-expanded', 'true');
    await user.click(screen.getByRole('button', { name: 'Expand impact preview' }));
    expect(screen.getByRole('button', { name: 'Shrink impact preview' })).toBeVisible();
    await user.keyboard('{Escape}');
    expect(peek).toHaveAttribute('aria-expanded', 'false');
    expect(peek).toHaveFocus();
  });
  it('evaluates formulas and estimates rollups using the returned hierarchy', () => {
    const hours = { ...status, key: 'hours', type: 'number', label: 'Hours', options: [] };
    const total = {
      ...hours,
      key: 'total',
      label: 'Total',
      type: 'rollup',
      aggregate: 'sum',
      source: 'hours',
    };
    const formula = {
      ...hours,
      key: 'cost',
      label: 'Cost',
      type: 'formula',
      expression: '[hours] * 2',
    };
    const fields = [hours, total, formula];
    const sample = { ...props(serverSample()), container: storyContainer([], fields) };
    expect(fieldReferences(fields, 'hours')).toEqual(['Total rollup', 'Cost formula']);
    const changed = { ...formula, expression: '[hours] * 3' };
    expect(
      compareFields({
        ...sample,
        original: formula,
        field: changed,
        properties: [hours, total, changed],
      })[0],
    ).toMatchObject({ before: '8', after: '12', changed: true });
    expect(
      compareFields({ ...sample, original: null, field: total, properties: fields })[0],
    ).toMatchObject({ after: '5', changed: true });
    const loaded = storyContainer([storyItem('a', 'Project', 1, { total: 24 })], fields);
    const local = {
      ...props(),
      container: loaded,
      original: total,
      field: total,
      properties: fields,
    };
    expect(compareFields(local)[0]).toMatchObject({ before: '24', after: '24', changed: false });
    expect(compareFields({ ...local, field: { ...total, aggregate: 'max' } })).toEqual([]);
  });
  it('previews a required fill only for absent values', () => {
    const input = props();
    if (!input.structure) throw new Error('A draft is required.');
    const field = { ...status, type: 'checkbox', key: 'ready', label: 'Ready', required: true };
    const loaded = storyContainer(
      [storyItem('a', 'Already set', 1, { ready: false }), storyItem('b', 'Blank', 2, {})],
      [field],
    );
    const rows = compareFields({
      ...input,
      container: loaded,
      field,
      original: field,
      properties: [field],
      structure: { ...input.structure, fills: { ready: true } },
    });
    expect(rows[0]).toMatchObject({ before: 'No', after: 'No', changed: false });
    expect(rows[1]).toMatchObject({ before: 'Empty', after: 'Yes', changed: true });
  });
  it('shows no values while locked', () => {
    const input = props(serverSample());
    render(<FieldImpact {...input} container={{ ...container, locked: true }} />);
    expect(screen.queryByText('Edit captions')).toBeNull();
    expect(screen.queryByText('Publish guide')).toBeNull();
  });
});
