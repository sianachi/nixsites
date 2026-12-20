import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNixClient, navigation } from '@nix/api-client';
import {
  notifyItemChildrenChanged,
  onItemChildrenChanged,
} from '@nix/web-foundation/lib/item-children-changed';
import { createDayReads } from '../../productivity/day-reads';

const workspaceId = '11111111-1111-4111-8111-111111111111';
const date = '2026-03-08';
const timeZone = 'America/New_York';
const empty = {
  workspaceId,
  today: date,
  limit: 500,
  truncated: false,
  groupBy: null,
  results: [],
  groups: [],
};
const schedule = {
  workspaceId,
  from: date,
  to: date,
  entries: [],
  unplaceable: [],
  entryLimit: 2000,
  entriesTruncated: false,
  seriesTruncated: false,
};
const response = {
  workspaceId,
  date,
  timeZone,
  tasks: null,
  habits: null,
  upcoming: null,
  schedule: null,
  unavailable: [],
};

function setup() {
  const send = vi.fn<typeof fetch>();
  const client = createNixClient({
    baseUrl: 'https://nix.test',
    tokens: {
      getAccessToken: () => Promise.resolve('synthetic'),
      refreshAccessToken: () => Promise.resolve(null),
    },
    fetch: send,
  });
  const reads = createDayReads(client, workspaceId, date, timeZone);
  return { send, reads };
}

afterEach(() => vi.restoreAllMocks());

describe('My Day section ownership', () => {
  it('skips a delayed task echo only when every edit in the batch has already been handled', async () => {
    const { reads } = setup();
    const second = setup().reads;
    vi.useFakeTimers();
    const called = vi.fn();
    const refresh = vi.fn();
    const otherPane = vi.fn();
    const stop = onItemChildrenChanged(({ refreshId }) => {
      if (!reads.hasHandled(refreshId)) refresh();
      if (!second.hasHandled(refreshId)) otherPane();
    });
    const leave = reads.followTasks(called);
    const change = () => {
      notifyItemChildrenChanged(workspaceId, null, { invalidatedItemId: 'task' });
    };
    try {
      change();
      await reads.tasksChanged('task', 'tasks');
      change();
      await reads.tasksChanged('task', 'tasks');
      await vi.advanceTimersByTimeAsync(200);
      expect(called).toHaveBeenCalledTimes(2);
      expect(refresh).not.toHaveBeenCalled();
      expect(otherPane).toHaveBeenCalledOnce();
      // An unrelated invalidation on either side of the write must still reach the dashboard.
      change();
      await reads.tasksChanged('task', 'tasks');
      notifyItemChildrenChanged(workspaceId, 'parent');
      await vi.advanceTimersByTimeAsync(200);
      notifyItemChildrenChanged(workspaceId, 'parent');
      change();
      await reads.tasksChanged('task', 'tasks');
      await vi.advanceTimersByTimeAsync(200);
      expect(refresh).toHaveBeenCalledTimes(2);
      change();
      await vi.advanceTimersByTimeAsync(200);
      expect(refresh).toHaveBeenCalledTimes(3);
    } finally {
      leave();
      stop();
      vi.useRealTimers();
    }
  });

  it('combines only mounted widgets, shares one calendar and retries just one section', async () => {
    const { send, reads } = setup();
    send.mockResolvedValueOnce(Response.json({ ...response, tasks: empty, schedule }));
    const signal = new AbortController().signal;
    const [tasks, a, b] = await Promise.all([
      reads.list('tasks', signal),
      reads.calendar(signal),
      reads.calendar(signal),
    ]);
    expect(tasks).toEqual(empty);
    expect(a).toBe(b);
    expect(send).toHaveBeenCalledOnce();
    send.mockResolvedValueOnce(Response.json({ ...response, tasks: empty }));
    expect(await reads.list('tasks', signal)).toEqual(empty);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('cancels an obsolete widget without cancelling other subscribers', async () => {
    const { send, reads } = setup();
    const obsolete = new AbortController();
    const current = new AbortController();
    send.mockResolvedValueOnce(Response.json({ ...response, schedule }));
    const rows = reads.list('habits', obsolete.signal);
    const day = reads.calendar(current.signal);
    obsolete.abort();
    await expect(rows).rejects.toMatchObject({ name: 'AbortError' });
    await expect(day).resolves.toEqual(schedule);
    expect(send).toHaveBeenCalledOnce();
  });

  it('preserves available sections when another section fails and rejects mismatched dates, zones or workspaces', async () => {
    const { send, reads } = setup();
    send.mockResolvedValueOnce(
      Response.json({
        ...response,
        tasks: empty,
        unavailable: [{ widget: 'schedule', code: 'query.could_not_run' }],
      }),
    );
    const signal = new AbortController().signal;
    const result = await Promise.allSettled([reads.list('tasks', signal), reads.calendar(signal)]);
    expect(result[0]).toEqual({ status: 'fulfilled', value: empty });
    expect(result[1].status).toBe('rejected');
    const projection = navigation.myDay(workspaceId, date, timeZone, ['tasks']);
    expect(projection.retain).toBe(false);
    for (const changed of [
      { timeZone: 'UTC' },
      { date: '2026-03-09' },
      { habits: empty },
      { tasks: null },
      { workspaceId: '22222222-2222-4222-8222-222222222222' },
    ]) {
      expect(projection.schema.safeParse({ ...response, tasks: empty, ...changed }).success).toBe(
        false,
      );
    }
  });

  it('sends no dashboard request after all readers have left', async () => {
    const { send, reads } = setup();
    const obsolete = new AbortController();
    const pending = reads.calendar(obsolete.signal);
    obsolete.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(send).not.toHaveBeenCalled();
  });
});
