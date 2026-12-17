import { describe, expect, it } from 'vitest';

import { anchorOf, windowFor } from '../../calendar/calendar-window';
import type { CalendarDay } from '@nix/web-collections/core/calendar-dates';

/**
 * The window is arithmetic with edges, so it is tested as arithmetic - no DOM, no render.
 *
 * The edges are the whole point. A window of exactly the month leaves the grid's lead and trail
 * cells empty, and an empty cell reads as "nothing is scheduled" rather than "not fetched".
 */

const TODAY: CalendarDay = { year: 2026, month: 2, day: 17 };

describe('reading the anchor from the address', () => {
  it('falls back to today rather than throwing on a date that does not exist', () => {
    expect(anchorOf('2026-02-31', TODAY)).toEqual(TODAY);
    expect(anchorOf('not-a-date', TODAY)).toEqual(TODAY);
  });
});

describe('choosing the window a grain needs', () => {
  /**
   * A moment stored in a distant zone can belong to the reader's day while being written with the
   * neighbouring one, and the server windows on the written day - so a day grain that fetched
   * exactly its day would lose such an entry at the edge.
   */
  it('fetches a day either side of a day', () => {
    const window = windowFor('day', { year: 2026, month: 2, day: 17 });

    expect(window.from).toBe('2026-03-16');
    expect(window.to).toBe('2026-03-18');
  });

  it('never asks for a window that ends before it begins', () => {
    for (const grain of ['month', 'week', 'day'] as const) {
      for (const day of [1, 15, 28]) {
        const window = windowFor(grain, { year: 2026, month: 1, day });
        expect(window.from < window.to).toBe(true);
      }
    }
  });
});
