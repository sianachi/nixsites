import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CalendarView } from '../../../calendar/calendar-view';
import { aContainer, views } from '@nix/web-collections/testing/container-fixture';
import type { EffectiveSchema, View } from '@nix/web-collections/core/container-model';
import { renderAt } from '@nix/web-editor/testing/render-with-router';
import { aView, datedItem } from '@nix/web-collections/testing/view-fixture';
import type { ContainerData } from '@nix/web-collections/core/use-container';
import { activateVoiceControl } from '@nix/web-foundation/lib/voice-control';

/**
 * The calendar at a day and a week, and the reason those modes needed a timestamp type.
 *
 * **The suite runs in `Pacific/Honolulu`, ten hours west of UTC, deliberately** - the same reason
 * the month suite does. A grid that placed a moment without converting it would put an item in the
 * slot that looks right from wherever it was written and the wrong one everywhere else, and it
 * would look correct on the machine of whoever built it.
 */

process.env.TZ = 'Pacific/Honolulu';

const SCHEMA: EffectiveSchema = {
  properties: [
    { key: 'starts', label: 'Starts', type: 'timestamp', options: [], required: false },
    { key: 'due', label: 'Due', type: 'date', options: [], required: false },
  ],
  declared: [],
  inherit: true,
};

function viewOf(overrides: Partial<View> = {}): View {
  return aView({
    id: 'schedule',
    name: 'Schedule',
    kind: 'calendar',
    dateProperty: 'starts',
    ...overrides,
  });
}

/** 09:00 in London on Tuesday the 17th. For a reader in Honolulu that is 23:00 on Monday the 16th. */
const LONDON_STANDUP = datedItem('item-standup', 'Standup', {
  starts: '2026-03-17T09:00:00+00:00[Europe/London]',
});

function render(container: Partial<ContainerData> = {}, view: View = viewOf(), url = '/'): void {
  renderAt(
    <CalendarView
      // Always at least one item: an empty calendar draws a panel rather than a grid, which is
      // right, and would make every assertion below one about the empty state instead.
      container={aContainer({
        schema: SCHEMA,
        views: views([view]),
        children: [LONDON_STANDUP],
        ...container,
      })}
      view={view}
      onOpen={vi.fn()}
    />,
    url,
  );
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  // A Tuesday in the middle of March 2026, from local parts - a parsed string would be a different
  // day here than on a machine in UTC.
  vi.setSystemTime(new Date(2026, 2, 17, 12, 0, 0));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('choosing a grain', () => {
  it('takes the grain the view was configured with', () => {
    render({}, viewOf({ mode: 'week' }));

    expect(screen.getByRole('button', { name: 'Week' })).toHaveAttribute('aria-current', 'true');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('lets the address override the view, the way it overrides which view opens', () => {
    render({}, viewOf({ mode: 'month' }), '/?mode=day');

    expect(screen.getByRole('button', { name: 'Day' })).toHaveAttribute('aria-current', 'true');
  });

  it('uses the visible calendar controls by voice without changing the saved week view', () => {
    const view = viewOf({ mode: 'week' });
    render({}, view);
    function press(name: string, group?: string) {
      const button = screen.getByRole('button', { name });
      vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(2, 2, 80, 32));
      Object.defineProperty(document, 'elementFromPoint', {
        configurable: true,
        value: () => button,
      });
      act(() => {
        expect(activateVoiceControl(group ?? name, group ? name : '')).toBe(true);
      });
    }
    try {
      press('Month', 'Calendar period');
      expect(screen.getByRole('button', { name: 'Month' })).toHaveAttribute('aria-current', 'true');
      expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('March 2026');
      press('Next month');
      expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('April 2026');
      press('Today');
      press('Day');
      expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Tuesday 17 March 2026');
      expect(activateVoiceControl('Calendar period', 'Year')).toBe(false);
      expect(activateVoiceControl('Calendar period', 'Add to today')).toBe(false);
      expect(view.mode).toBe('week');
    } finally {
      Reflect.deleteProperty(document, 'elementFromPoint');
    }
  });
});

describe('a week', () => {
  it('says which week it is showing, naming both months when it straddles them', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render({}, viewOf({ mode: 'week' }));

    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('16 to 22 March 2026');

    // Two weeks on is 30 March to 5 April.
    await user.click(screen.getByRole('button', { name: 'Next week' }));
    await user.click(screen.getByRole('button', { name: 'Next week' }));

    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('30 March to 5 April 2026');
  });
});

describe('a day', () => {
  it('shows one column, named', () => {
    render({}, viewOf({ mode: 'day' }));

    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Tuesday 17 March 2026');
  });

  it('steps by a day rather than a month', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render({}, viewOf({ mode: 'day' }));

    await user.click(screen.getByRole('button', { name: 'Next day' }));

    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Wednesday 18 March 2026');
  });
});

describe('the free slot offered when rescheduling on the hour grid', () => {
  it('is not offered when the container is truncated, since a slot may only look free', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render({ children: [LONDON_STANDUP], truncated: true }, viewOf({ mode: 'week' }));

    await user.click(screen.getByRole('button', { name: 'Reschedule Standup' }));

    expect(screen.getByRole('dialog', { name: 'Reschedule Standup' })).toBeInTheDocument();
    expect(screen.queryByText(/Next free slot here/)).not.toBeInTheDocument();
  });
});
