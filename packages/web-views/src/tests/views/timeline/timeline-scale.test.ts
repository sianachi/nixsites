import { describe, expect, it } from 'vitest';

import type { Item } from '@nix/web-collections/core/container-model';
import { buildWindow, columnOf, placeSpan, stepAnchor } from '../../../timeline/timeline-scale';
import { readDayValue } from '@nix/web-collections/core/day-math';

/**
 * The arithmetic a timeline is built from, tested without rendering one.
 *
 * The cases below are the ones a rendered assertion would prove by accident and say nothing about
 * when they break: a month boundary, a year boundary, a leap February, a quarter that opens
 * mid-week, and every way a span can miss or straddle the window. A grid can only be interrogated
 * by counting columns on screen; this can be asked directly.
 *
 * **The suite runs in `Pacific/Honolulu`, ten hours west of UTC**, for the same reason the calendar
 * suites do: a timestamp placed without being converted lands on the day it looks right on from
 * wherever it was written, and on the wrong one everywhere else.
 */

process.env.TZ = 'Pacific/Honolulu';

/** A Tuesday in the middle of March 2026. March opens on a Sunday, so the weeks straddle. */
const MARCH_17 = { year: 2026, month: 2, day: 17 };

describe('the window', () => {
  it('draws a week as seven day columns, Monday first', () => {
    const window = buildWindow('week', MARCH_17);

    expect(window.columns).toHaveLength(7);
    expect(window.fromText).toBe('2026-03-16');
    expect(window.toText).toBe('2026-03-22');
    expect(window.columns[0]?.label).toBe('Mon 16');
    expect(window.columns[0]?.name).toBe('Monday 16 March 2026');
  });
});

describe('stepping the window', () => {
  it('moves a week by seven days, across a month boundary', () => {
    expect(stepAnchor('week', { year: 2026, month: 2, day: 30 }, 1)).toEqual({
      year: 2026,
      month: 3,
      day: 6,
    });
  });

  it('moves a month by a month and a quarter by three', () => {
    expect(stepAnchor('month', MARCH_17, 1)).toEqual({ year: 2026, month: 3, day: 17 });
    expect(stepAnchor('quarter', MARCH_17, 1)).toEqual({ year: 2026, month: 5, day: 17 });
    expect(stepAnchor('quarter', MARCH_17, -1)).toEqual({ year: 2025, month: 11, day: 17 });
  });
});

describe('placing a span', () => {
  const month = buildWindow('month', MARCH_17);

  it('clips a bar that runs past either edge and says which edge it ran past', () => {
    expect(placeSpan(month, '2026-02-20', '2026-03-06')).toEqual({
      kind: 'span',
      first: 0,
      last: 5,
      continuesBefore: true,
      continuesAfter: false,
    });

    expect(placeSpan(month, '2026-03-28', '2026-04-14')).toEqual({
      kind: 'span',
      first: 27,
      last: 30,
      continuesBefore: false,
      continuesAfter: true,
    });

    // Straddling the whole window: every column is covered and neither drawn end is a date.
    expect(placeSpan(month, '2025-12-01', '2026-06-01')).toEqual({
      kind: 'span',
      first: 0,
      last: 30,
      continuesBefore: true,
      continuesAfter: true,
    });
  });

  it('reports a span that misses the window entirely rather than clamping it to an edge', () => {
    expect(placeSpan(month, '2026-01-03', '2026-01-06').kind).toBe('outside');
    expect(placeSpan(month, '2026-04-03', '2026-04-06').kind).toBe('outside');
    expect(placeSpan(month, '2026-04-03', null).kind).toBe('outside');
  });

  it('puts a day into the week column that contains it', () => {
    const quarter = buildWindow('quarter', { year: 2026, month: 1, day: 10 });

    // The first column is the week of the 29th of December, so the 5th of January is in the second.
    expect(columnOf(quarter, '2025-12-31')).toBe(0);
    expect(columnOf(quarter, '2026-01-05')).toBe(1);
    expect(columnOf(quarter, '2025-12-28')).toBeNull();
  });
});

describe('reading the day an item names', () => {
  function itemOf(properties: Record<string, unknown>): Item {
    return {
      id: 'i1',
      workspaceId: 'a1000000-0000-4000-8000-000000000001',
      parentId: 'c1000000-0000-4000-8000-000000000001',
      type: 'note',
      title: 'Rollout',
      hasChildren: false,
      seq: 1000,
      lifecycleState: 'active',
      properties,
      createdAt: '2026-03-01T00:00:00Z',
      updatedAt: '2026-03-01T00:00:00Z',
    };
  }

  it('uses a date exactly as it is stored', () => {
    expect(readDayValue(itemOf({ starts: '2026-03-17' }), 'starts', 'Pacific/Honolulu')).toBe(
      '2026-03-17',
    );
  });

  it('converts a timestamp to the day it falls on for the reader', () => {
    // 09:00 in London on Tuesday the 17th is 23:00 on Monday the 16th in Honolulu. A bar placed
    // without converting starts a day late for this reader and looks right from London.
    const standup = itemOf({ starts: '2026-03-17T09:00:00+00:00[Europe/London]' });

    expect(readDayValue(standup, 'starts', 'Pacific/Honolulu')).toBe('2026-03-16');
    expect(readDayValue(standup, 'starts', 'Europe/London')).toBe('2026-03-17');
  });

  it('reads nothing at all from a value that is neither', () => {
    expect(readDayValue(itemOf({ starts: 'next Tuesday' }), 'starts', 'UTC')).toBeNull();
    expect(readDayValue(itemOf({}), 'starts', 'UTC')).toBeNull();
  });
});
