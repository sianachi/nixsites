import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { DateTime } from 'luxon';
import { describe, expect, it } from 'vitest';

import {
  durationOf,
  nextHalfHour,
  suggestSlot,
  workingWindows,
} from '../../../calendar/schedule-slot';
import { anItem } from '../../../testing/suggest-fixtures';

const ZONE = 'Europe/London';

function at(local: string): number {
  return DateTime.fromISO(local, { zone: ZONE }).toMillis();
}

function stamp(local: string): string {
  const moment = DateTime.fromISO(local, { zone: ZONE }).toISO({ suppressMilliseconds: true });
  return `${moment ?? ''}[${ZONE}]`;
}

describe('the calendar free slot', () => {
  it('builds weekday working windows only', () => {
    // Thursday 2026-10-01.
    const windows = workingWindows(at('2026-10-01T08:00'), ZONE);
    const days = windows.map((window) =>
      DateTime.fromMillis(window.start, { zone: ZONE }).toFormat('ccc HH:mm'),
    );
    expect(days.slice(0, 3)).toEqual(['Thu 09:00', 'Fri 09:00', 'Mon 09:00']);
  });

  it('rounds up to the next half hour', () => {
    expect(nextHalfHour(at('2026-10-01T10:07'), ZONE)).toBe(at('2026-10-01T10:30'));
    expect(nextHalfHour(at('2026-10-01T10:31'), ZONE)).toBe(at('2026-10-01T11:00'));
    expect(nextHalfHour(at('2026-10-01T10:30'), ZONE)).toBe(at('2026-10-01T10:30'));
  });

  it('takes the item’s own span as its duration, else an hour', () => {
    const spanned = anItem('Workshop', {
      start: stamp('2026-10-05T09:00'),
      end: stamp('2026-10-05T11:00'),
    });
    expect(durationOf(spanned, 'start', 'end')).toBe(2 * 60 * 60 * 1000);
    expect(durationOf(anItem('Loose'), 'start', 'end')).toBe(60 * 60 * 1000);
  });

  it('finds the first gap after the loaded events, ignoring the item itself', () => {
    const item = anItem('Move me', { start: stamp('2026-10-01T09:00') });
    const siblings = [
      item,
      anItem('Standup', { start: stamp('2026-10-01T09:00'), end: stamp('2026-10-01T10:00') }),
      anItem('Review', { start: stamp('2026-10-01T10:00') }),
    ];
    const slot = suggestSlot(item, siblings, 'start', 'end', at('2026-10-01T08:00'), ZONE);
    expect(slot).toEqual({
      start: '2026-10-01T11:00',
      end: '2026-10-01T12:00',
      label: 'Thu 1 Oct, 11:00 to 12:00',
    });
  });

  it('moves to the next working day after hours', () => {
    const item = anItem('Late');
    const slot = suggestSlot(item, [], 'start', null, at('2026-10-02T18:00'), ZONE);
    expect(slot?.start).toBe('2026-10-05T09:00');
  });
});

interface FreeSlotCase {
  name: string;
  zone: string;
  now: string;
  durationMinutes: number;
  allDay?: string[];
  busy: { start: string; end?: string; zone?: string }[];
  expected: { start: string; end: string }[];
}

// The same cases Core's FindFreeSlotsTests replays, so the view and the server agree.
const cases = (
  JSON.parse(
    readFileSync(
      join(import.meta.dirname, '../../../../../view-compute/fixtures/free-slots/cases.json'),
      'utf8',
    ),
  ) as { cases: FreeSlotCase[] }
).cases;

describe('the shared free-slot fixtures', () => {
  it.each(cases)('$name', (fixture) => {
    const stampIn = (local: string, zone: string) => {
      const moment = DateTime.fromISO(local, { zone }).toISO({ suppressMilliseconds: true });
      return `${moment ?? ''}[${zone}]`;
    };
    const siblings = fixture.busy.map((entry) =>
      anItem('busy', {
        start: stampIn(entry.start, entry.zone ?? fixture.zone),
        ...(entry.end === undefined ? {} : { end: stampIn(entry.end, entry.zone ?? fixture.zone) }),
      }),
    );
    // All-day entries must not block, on this side as in Core.
    siblings.push(...(fixture.allDay ?? []).map((day) => anItem('all-day', { start: day })));
    const start = DateTime.fromISO(fixture.now, { zone: fixture.zone });
    const wanted = anItem('new', {
      start: stampIn(fixture.now, fixture.zone),
      end: stampIn(
        start.plus({ minutes: fixture.durationMinutes }).toFormat("yyyy-MM-dd'T'HH:mm"),
        fixture.zone,
      ),
    });

    const slot = suggestSlot(wanted, siblings, 'start', 'end', start.toMillis(), fixture.zone);

    expect(slot).toMatchObject(fixture.expected[0] ?? {});
  });
});
