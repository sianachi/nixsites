import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import type { HabitTracker } from '@nix/api-client';
import { StatusLine, UndoProvider } from '@nix/ui';
import { aContainer } from '@nix/web-collections/testing/container-fixture';
import { stubViewport } from '@nix/web-foundation/testing/stub-viewport';
import { HabitTrackerView } from '../../../habit-tracker/habit-tracker-view';
import { spokenDayName } from '../../../habit-tracker/habit-days';

const saveHabit = vi.fn<(id: string, settings: unknown) => Promise<string | null>>();
const saveCheckIn = vi.fn<() => Promise<string | null>>();
const undoCheckIn = vi.fn<() => Promise<string | null>>();
const execute = vi.fn<(request: unknown) => Promise<{ id: string }>>();
const reload = vi.fn(() => Promise.resolve());
let tracker: HabitTracker;

vi.mock('../../../habit-tracker/use-habits', () => ({
  useHabits: () => ({
    status: 'ready',
    trackers: new Map([['habit-1', tracker]]),
    error: null,
    version: 0,
    refreshingIds: new Set(),
    reload,
    refetchHabit: () => Promise.resolve(null),
    saveHabit,
    saveCheckIn,
    undoCheckIn,
    setStatus: () => Promise.resolve(null),
  }),
}));
vi.mock('@nix/web-platform/api/api-client-provider', () => ({
  useApiClient: () => ({ execute }),
  useOptionalApiClient: () => null,
}));
vi.mock('@nix/web-workspaces/workspaces/workspace-context', () => ({
  useWorkspace: () => ({ workspaceId: 'workspace-1' }),
  useOptionalWorkspace: () => null,
}));

const habit = {
  id: 'habit-1',
  workspaceId: 'workspace-1',
  parentId: 'container-1',
  type: 'note',
  title: 'Read',
  hasChildren: false,
  seq: 1,
  lifecycleState: 'active' as const,
  properties: {},
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};
const mount = () =>
  render(
    <MemoryRouter>
      <UndoProvider>
        <HabitTrackerView container={aContainer({ children: [habit] })} onOpen={vi.fn()} />
        <StatusLine />
      </UndoProvider>
    </MemoryRouter>,
  );
const click = async (name: string | RegExp): Promise<void> => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
    await Promise.resolve();
  });
};

describe('habit tracker enrichments', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stubViewport(1200);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-18T12:00:00Z'));
    tracker = {
      habitId: 'habit-1',
      frequency: 'daily',
      weekdays: [],
      timezone: 'UTC',
      startDate: '2026-03-01',
      target: 1,
      unit: 'times',
      checkIns: [{ id: 'c1', occurredOn: '2026-03-16', completed: true, quantity: null }],
      weeks: [],
      status: 'active',
      occurrences: null,
      progress: {
        currentStreak: 3,
        bestStreak: 9,
        planned: 10,
        completed: 7,
        completionRate: 0.7,
        quantity: 0,
      },
      months: null,
      reminderTime: null,
    };
    saveHabit.mockResolvedValue(null);
    saveCheckIn.mockResolvedValue(null);
    undoCheckIn.mockResolvedValue(null);
    execute.mockResolvedValue({ id: 'created-habit' });
  });
  afterEach(() => vi.useRealTimers());

  it('shows the streak, this week and a cue when today is still open', () => {
    mount();
    expect(screen.getByText('3-day streak')).toHaveAttribute('title', 'Best streak: 9 days');
    expect(screen.getByText('1 of 7 this week')).toBeVisible();
    expect(screen.getByText('Streak at risk')).toBeVisible();
  });

  it('opens a day of the Month calendar on Day', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Month' }));
    expect(screen.getByRole('heading', { name: 'March 2026' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: new RegExp(spokenDayName('2026-03-10')) }));
    expect(screen.getByRole('button', { name: 'Check in Read, 2026-03-10' })).toBeVisible();
  });

  it('quick-adds a weekday habit and undoes it', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Weekdays' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'New habit name' }), {
      target: { value: 'Stretch' },
    });
    await act(async () => {
      fireEvent.submit(screen.getByRole('form', { name: 'Quick add a habit' }));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(saveHabit).toHaveBeenCalledWith(
        'created-habit',
        expect.objectContaining({ frequency: 'weekly', weekdays: [1, 2, 3, 4, 5] }),
      );
    });
    expect(await screen.findByText('Added Stretch (weekdays)')).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'New habit name' })).toHaveValue('');
    execute.mockClear();
    await click(/Undo/);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("marks yesterday's miss done in one tap and undoes it", async () => {
    mount();
    await click('Mark Read done for yesterday');
    expect(saveCheckIn).toHaveBeenCalledWith('habit-1', '2026-03-17', true, null);
    undoCheckIn.mockResolvedValueOnce('Check-in refused');
    await click(/Undo/);
    expect(screen.getByRole('status')).toHaveTextContent('Check-in refused');
    await click('Retry Undo');
    expect(undoCheckIn).toHaveBeenCalledTimes(2);
    expect(undoCheckIn).toHaveBeenCalledWith('habit-1', '2026-03-17');
  });

  it('names an earlier day in the Day header instead of "Today"', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Previous day' }));
    expect(
      screen.getByRole('columnheader', { name: new RegExp(spokenDayName('2026-03-17')) }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /^Today/ })).toBeNull();
  });

  it('saves nothing when the rename is refused, and says so when only the schedule fails', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Read' }));
    execute.mockRejectedValueOnce(new Error('Name refused.'));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Name refused.')).toBeVisible();
    expect(saveHabit).not.toHaveBeenCalled();
    saveHabit.mockResolvedValueOnce('Schedule refused.');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(
      await screen.findByText('The name was saved but the schedule was not: Schedule refused.'),
    ).toBeVisible();
  });
});
