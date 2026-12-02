import type { MirrorItem } from '@nix/sync-core/mirror';
import { describe, expect, it } from 'vitest';

import type { MirrorReader } from '../../offline/mirror-fetch';
import { planViewWrite } from '../../offline/view-writes';

const ITEM = '0194f0aa-0000-7000-8000-000000000001';
const path = `/api/v1/items/${ITEM}/recurrence/completions`;
const task = (over: Partial<MirrorItem> = {}) =>
  ({
    id: ITEM,
    revision: '3',
    properties: { due_date: '2026-03-01' },
    lifecycleState: 'active',
    locked: false,
    canWrite: true,
    recurrence: {
      freq: 'daily',
      interval: 1,
      completedThrough: '2026-03-01',
      completed: ['2026-03-04'],
    },
    ...over,
  }) as MirrorItem;
const store = (item: MirrorItem | undefined, previousDay?: string) =>
  ({
    readItems: () => Promise.resolve(item === undefined ? [] : [item]),
    listOutbox: () =>
      Promise.resolve(
        previousDay === undefined
          ? []
          : [
              {
                kind: 'request',
                itemId: ITEM,
                payload: { method: 'POST', path, body: { occurredOn: previousDay } },
              },
            ],
      ),
  }) as unknown as MirrorReader;

describe('offline recurrence writes', () => {
  it('queues a completion as the request and answers with the rule it leaves', async () => {
    const planned = await planViewWrite(store(task()), 'POST', path, { occurredOn: '2026-03-02' });
    expect(planned).toMatchObject({
      kind: 'request',
      itemId: ITEM,
      method: 'POST',
      path,
      body: { occurredOn: '2026-03-02' },
      answer: {
        status: 200,
        body: {
          occurredOn: '2026-03-02',
          rule: {
            freq: 'daily',
            completedThrough: '2026-03-01',
            completed: ['2026-03-02', '2026-03-04'],
          },
        },
      },
    });
  });

  it.each([
    ['an item with no rule', task({ recurrence: null })],
    ['an item waiting to be created', task({ revision: '0' })],
    ['a locked item', task({ locked: true })],
    ['a missing item', undefined],
  ])('does not queue for %s', async (_name, item) => {
    expect(await planViewWrite(store(item), 'POST', path, { occurredOn: '2026-03-02' })).toBeNull();
  });

  it('leaves a malformed day and setting a rule to a connection', async () => {
    expect(await planViewWrite(store(task()), 'POST', path, { occurredOn: 'soon' })).toBeNull();
    expect(
      await planViewWrite(store(task()), 'POST', path, { occurredOn: '2026-02-30' }),
    ).toBeNull();
    expect(
      await planViewWrite(store(task()), 'PUT', `/api/v1/items/${ITEM}/recurrence`, {
        freq: 'daily',
        interval: 1,
      }),
    ).toBeNull();
  });

  it('includes previously queued days when answering a second offline completion', async () => {
    const planned = await planViewWrite(store(task(), '2026-03-03'), 'POST', path, {
      occurredOn: '2026-03-02',
    });
    expect(planned).toMatchObject({
      answer: { body: { rule: { completed: ['2026-03-02', '2026-03-03', '2026-03-04'] } } },
    });
  });

  it('refuses unscheduled days and items without an anchor before queuing a completion', async () => {
    const everyOtherDay = task({ recurrence: { freq: 'daily', interval: 2 } });
    for (const item of [everyOtherDay, task({ properties: {} })])
      expect(
        await planViewWrite(store(item), 'POST', path, { occurredOn: '2026-03-02' }),
      ).toBeNull();
  });

  it('compacts a contiguous run of 64 completions as Core does', async () => {
    const day = (i: number) => new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10);
    const recurring = task({
      properties: { due_date: day(0) },
      recurrence: {
        freq: 'daily',
        interval: 1,
        completed: Array.from({ length: 63 }, (_, i) => day(i)),
      },
    });
    expect(
      await planViewWrite(store(recurring), 'POST', path, { occurredOn: day(63) }),
    ).toMatchObject({ answer: { body: { rule: { completedThrough: day(63), completed: [] } } } });
  });
});
