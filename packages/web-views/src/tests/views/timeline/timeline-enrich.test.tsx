import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { UndoProvider, StatusLine } from '@nix/ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderAt } from '@nix/web-editor/testing/render-with-router';
import { aView } from '@nix/web-collections/testing/view-fixture';
import { aContainer, views } from '@nix/web-collections/testing/container-fixture';
import type { EffectiveSchema, Item } from '@nix/web-collections/core/container-model';
import { stubViewport } from '@nix/web-foundation/testing/stub-viewport';
import { TimelineView } from '../../../timeline/timeline-view';

process.env.TZ = 'Pacific/Honolulu';

const SCHEMA: EffectiveSchema = {
  properties: [
    { key: 'starts', label: 'Starts', type: 'date', options: [], required: false },
    { key: 'ends', label: 'Ends', type: 'date', options: [], required: false },
    {
      key: 'status',
      label: 'Status',
      type: 'select',
      options: ['To do', 'In progress', 'Done'],
      required: false,
    },
    { key: 'owner', label: 'Owner', type: 'text', options: [], required: false },
    { key: 'estimate', label: 'Estimate', type: 'estimate', options: [], required: false },
  ],
  declared: [],
  inherit: true,
};

const VIEW = aView({
  id: 'delivery',
  name: 'Delivery',
  kind: 'timeline',
  mode: 'month',
  dateProperty: 'starts',
  endDateProperty: 'ends',
});

function itemOf(id: string, title: string, properties: Record<string, unknown>): Item {
  return {
    id,
    workspaceId: 'a1000000-0000-4000-8000-000000000001',
    parentId: 'c1000000-0000-4000-8000-000000000001',
    type: 'note',
    title,
    hasChildren: false,
    seq: 1000,
    lifecycleState: 'active',
    properties,
    createdAt: '2026-03-01T00:00:00.000Z',
    updatedAt: '2026-03-01T00:00:00.000Z',
  };
}

const BEHIND = itemOf('behind', 'Behind', {
  starts: '2026-03-03',
  ends: '2026-03-06',
  status: 'In progress',
  owner: 'Ada Lovelace',
});
const FINISHED = itemOf('finished', 'Finished', {
  starts: '2026-03-01',
  ends: '2026-03-04',
  status: 'Done',
});
const PLANNED = itemOf('planned', 'Planned', {
  starts: '2026-03-20',
  ends: '2026-03-22',
  status: 'To do',
});
const OLD = itemOf('old', 'Old', { starts: '2026-01-05', ends: '2026-01-09', status: 'To do' });
const IDEA = itemOf('idea', 'Idea', { estimate: 3 });

function render(children: readonly Item[]) {
  const setProperties = vi.fn(() => Promise.resolve(null));
  const data = aContainer({
    schema: SCHEMA,
    views: views([VIEW]),
    children,
    setProperties,
  });
  const ui = (
    <UndoProvider>
      <TimelineView container={data} view={VIEW} onOpen={vi.fn()} />
      <StatusLine />
    </UndoProvider>
  );
  const result = renderAt(ui, '/');
  return { setProperties, result, ui };
}

function person() {
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
}

beforeEach(() => {
  stubViewport(true);
  localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date(2026, 2, 17, 12, 0, 0));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('today and late', () => {
  it('draws a line through the rows at today', () => {
    render([BEHIND]);
    expect(document.querySelector('[data-today-line]')).not.toBeNull();
  });

  it('marks an unfinished bar past its end late, in words, and leaves a done one alone', () => {
    render([BEHIND, FINISHED, PLANNED]);

    const bar = screen.getByRole('button', { name: /^Behind, .*11 days late/ });
    expect(within(bar).getByText('11d late')).toBeVisible();
    expect(screen.getByRole('button', { name: /^Finished, .*Done$/ })).toBeVisible();
    expect(screen.getByRole('button', { name: /1 late/ })).toBeVisible();
  });

  it.each([390, 820, 1280])(
    'focuses the earliest unfinished entry from the count at %i pixels',
    async (width) => {
      stubViewport(width);
      const user = person();
      render([FINISHED, BEHIND, OLD]);
      await user.click(screen.getByRole('button', { name: /2 late/ }));
      expect(screen.getByRole('button', { name: /^Old(?:,|$)/ })).toHaveFocus();
    },
  );

  it('opens the target group even when it is outside the starting month', async () => {
    const user = person();
    render([PLANNED, BEHIND, OLD]);
    await user.selectOptions(screen.getByLabelText('Group rows by'), 'status');
    await user.click(screen.getByRole('button', { name: /To do, 1 item/ }));
    await user.click(screen.getByRole('button', { name: /2 late/ }));
    expect(screen.getByRole('button', { name: /To do, 1 item/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByRole('button', { name: /^Old,/ })).toHaveFocus();
  });

  it('mounts an offscreen virtual row before focusing its open button', async () => {
    const user = person();
    const others = Array.from({ length: 140 }, (_, i) =>
      itemOf(String(i), `Ready ${String(i)}`, PLANNED.properties),
    );
    render([...others, BEHIND]);
    expect(document.querySelector('[data-timeline-item="behind"]')).toBeNull();
    await user.click(screen.getByRole('button', { name: /1 late/ }));
    expect(screen.getByRole('button', { name: /^Behind,/ })).toHaveFocus();
    expect(document.querySelectorAll('[data-virtual-index]').length).toBeLessThan(100);
  });

  it('jumps to the earliest late item even when it is off the window', async () => {
    const user = person();
    render([BEHIND, OLD]);

    expect(document.querySelector('[data-timeline-item="old"]')).toBeNull();
    await user.click(screen.getByRole('button', { name: /2 late/ }));

    expect(document.querySelector('[data-timeline-item="old"]')).not.toBeNull();
  });
});

describe('status on the bar', () => {
  it('names the status and owner on the bar and strikes a done bar through', () => {
    render([BEHIND, FINISHED]);

    expect(screen.getByRole('button', { name: /^Behind, .*owner Ada Lovelace/ })).toBeVisible();
    expect(within(screen.getByRole('button', { name: /^Behind,/ })).getByText('AL')).toBeVisible();
    expect(
      within(screen.getByRole('button', { name: /^Finished,/ })).getByText('Finished'),
    ).toHaveClass('line-through');
  });

  it('explains the colours in a legend with words', () => {
    render([PLANNED]);
    const legend = screen.getByRole('list', { name: 'Bar colours' });
    expect(within(legend).getByText('In progress')).toBeVisible();
    expect(within(legend).getByText('Late')).toBeVisible();
  });
});

describe('grouping rows', () => {
  it('groups by status with counts and done totals, and keeps a folded group folded', async () => {
    const user = person();
    const { result, ui } = render([BEHIND, FINISHED, PLANNED]);

    await user.selectOptions(screen.getByLabelText('Group rows by'), 'status');
    expect(screen.getByRole('button', { name: /Done, 1 item, 1 done/ })).toBeVisible();

    await user.click(screen.getByRole('button', { name: /Done, 1 item/ }));
    expect(screen.queryByRole('button', { name: /^Finished,/ })).toBeNull();

    result.unmount();
    renderAt(ui, '/');
    expect(screen.getByRole('button', { name: /Done, 1 item/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });
});

describe('scheduling from the unscheduled list', () => {
  it('places an item on a picked day with a length from its estimate, and can undo it', async () => {
    const user = person();
    const { setProperties } = render([IDEA]);

    await user.click(screen.getByRole('button', { name: 'Schedule Idea' }));
    const pick = screen.getAllByRole('button', { name: /^Schedule on / }).at(16);
    if (pick === undefined) throw new Error('no day to pick');
    await user.click(pick);

    expect(setProperties).toHaveBeenCalledWith('idea', {
      starts: '2026-03-17',
      ends: '2026-03-19',
    });

    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(setProperties).toHaveBeenLastCalledWith('idea', { starts: null, ends: null });
  });
});

describe('typed date edits', () => {
  it('can be undone, as nudges and drags can', async () => {
    const user = person();
    const { setProperties } = render([BEHIND]);

    await user.click(screen.getByRole('button', { name: 'Reschedule Behind' }));
    await user.clear(screen.getByLabelText('Ends'));
    await user.type(screen.getByLabelText('Ends'), '2026-03-09');
    await user.click(await screen.findByRole('button', { name: 'Undo' }));

    expect(setProperties).toHaveBeenLastCalledWith('behind', { ends: '2026-03-06' });
  });
});
