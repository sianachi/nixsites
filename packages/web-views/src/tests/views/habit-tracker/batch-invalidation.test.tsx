import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { createNixClient, type HabitTracker } from '@nix/api-client';
import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HabitInsights } from '../../../habit-tracker/habit-insights';
import { useHabits } from '../../../habit-tracker/use-habits';

vi.mock('@nix/web-workspaces/workspaces/workspace-context', () => ({
  useWorkspace: () => ({ workspaceId: '04000000-0000-4000-8000-000000000000' }),
}));

function pendingResponse(): { promise: Promise<Response>; resolve: (response: Response) => void } {
  let finish: (response: Response) => void = () => undefined;
  const promise = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  return {
    promise,
    resolve: (response) => {
      finish(response);
    },
  };
}

const ids = [
  '04000000-0000-4000-8000-000000000001',
  '04000000-0000-4000-8000-000000000002',
] as const;
const day = '2024-02-29';
function tracker(habitId: string, target: number, date = day): HabitTracker {
  return {
    habitId,
    frequency: 'daily',
    weekdays: [],
    timezone: 'UTC',
    startDate: '2024-01-01',
    target,
    unit: 'times',
    reminderTime: null,
    status: 'active',
    checkIns: [],
    weeks: [],
    progress: null,
    months: null,
    occurrences: [
      {
        date,
        scheduled: true,
        state: 'pending',
        target,
        unit: 'times',
        quantity: null,
        completed: false,
      },
    ],
  };
}
const batch = (n: number, date = day) =>
  Response.json({
    entries: ids.map((habitId) => ({ habitId, tracker: tracker(habitId, n, date), error: null })),
  });

function mount() {
  const client = createNixClient({
    baseUrl: 'https://nix.test',
    tokens: {
      getAccessToken: () => Promise.resolve('test'),
      refreshAccessToken: () => Promise.resolve('test'),
    },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ApiClientOverrideProvider client={client}>{children}</ApiClientOverrideProvider>
  );
  return {
    client,
    ...renderHook((date: string) => useHabits(ids, date, date), { wrapper, initialProps: day }),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('uses one year of occurrences for rolling comparisons and reads an earlier period only when needed', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2024-12-31T12:00:00Z'));
  const ranges: string[][] = [];
  const client = createNixClient({
    baseUrl: 'https://nix.test',
    tokens: {
      getAccessToken: () => Promise.resolve('test'),
      refreshAccessToken: () => Promise.resolve('test'),
    },
    fetch: (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const from = url.searchParams.get('from') ?? '';
      const to = url.searchParams.get('to') ?? '';
      ranges.push([from, to]);
      const days = 1 + (Date.parse(to) - Date.parse(from)) / 86_400_000;
      const value = tracker(ids[0], 1, from);
      value.occurrences = Array.from({ length: days }, (_, i) => ({
        date: new Date(Date.parse(from) + i * 86_400_000).toISOString().slice(0, 10),
        scheduled: true,
        completed: true,
        state: 'complete',
        target: 1,
        unit: 'times',
        quantity: null,
      }));
      return Promise.resolve(
        Response.json({ entries: [{ habitId: ids[0], tracker: value, error: null }] }),
      );
    },
  });
  render(
    <ApiClientOverrideProvider client={client}>
      <HabitInsights
        habits={[{ id: ids[0], title: 'Read', tracker: tracker(ids[0], 1) }]}
        renderDay={() => null}
      />
    </ApiClientOverrideProvider>,
  );
  expect(await screen.findByText('30 of 30 elapsed days')).toBeVisible();
  expect(screen.getByText('Unchanged')).toBeVisible();
  const select = screen.getByRole('combobox', { name: 'Progress range' });
  fireEvent.change(select, { target: { value: '90' } });
  expect(await screen.findByText('90 of 90 elapsed days')).toBeVisible();
  expect(ranges).toEqual([['2024-01-01', '2024-12-31']]);
  fireEvent.change(select, { target: { value: 'year' } });
  expect(await screen.findByText('366 of 366 elapsed days')).toBeVisible();
  expect(await screen.findByText('Compared with 2022-12-31 to 2023-12-31')).toBeVisible();
  expect(ranges).toEqual([
    ['2024-01-01', '2024-12-31'],
    ['2022-12-31', '2023-12-31'],
  ]);
});

describe('a tracker update during a batch read', () => {
  it('keeps the newer check-in refresh while accepting its untouched neighbor from a slow range', async () => {
    const pending = pendingResponse();
    const fetch = vi
      .fn<() => Promise<Response>>()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(Response.json(tracker(ids[0], 2)));
    vi.stubGlobal('fetch', fetch);
    const { client, result } = mount();
    await waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(1);
    });
    act(() => {
      client.invalidate(['items', ids[0]]);
    });
    await waitFor(() => {
      expect(result.current.trackers.get(ids[0])?.target).toBe(2);
    });
    await act(async () => {
      pending.resolve(batch(1));
      await pending.promise;
    });
    await waitFor(() => {
      expect(result.current.status).toBe('ready');
    });
    expect(result.current.trackers.get(ids[0])?.target).toBe(2);
    expect(result.current.trackers.get(ids[1])?.target).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result.current.version).toBe(0);
  });

  it('discards a late single tracker after the user changes range', async () => {
    const next = '2024-03-01';
    const pending = pendingResponse();
    const fetch = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(batch(1))
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(batch(3, next));
    vi.stubGlobal('fetch', fetch);
    const { result, rerender, client } = mount();
    await waitFor(() => {
      expect(result.current.status).toBe('ready');
    });
    act(() => {
      client.invalidate(['items', ids[0]]);
    });
    await waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(2);
    });
    rerender(next);
    await waitFor(() => {
      expect(result.current.trackers.get(ids[0])?.target).toBe(3);
    });
    await act(async () => {
      pending.resolve(Response.json(tracker(ids[0], 2)));
      await pending.promise;
    });
    expect(result.current.trackers.get(ids[0])?.target).toBe(3);
    expect(result.current.refreshingIds.size).toBe(0);
    expect(result.current.error).toBeNull();
  });

  it('clears the protected tracker on access loss while keeping a readable neighbor', async () => {
    const fetch = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(batch(1))
      .mockResolvedValueOnce(Response.json({ status: 423, title: 'Locked' }, { status: 423 }));
    vi.stubGlobal('fetch', fetch);
    const { client, result } = mount();
    await waitFor(() => {
      expect(result.current.status).toBe('ready');
    });
    act(() => {
      client.invalidate(['items', ids[0]]);
    });
    await waitFor(() => {
      expect(result.current.status).toBe('partial');
    });
    expect(result.current.trackers.has(ids[0])).toBe(false);
    expect(result.current.trackers.has(ids[1])).toBe(true);
  });
});
