import { describe, expect, it } from 'vitest';

import { dueSignal } from '../../properties/due-signal';

describe('dueSignal', () => {
  const today = '2026-12-30';

  it('is overdue before today', () => {
    expect(dueSignal('2026-12-27', today, false)).toEqual({ kind: 'overdue', label: 'Overdue 3d' });
  });

  it('is today on the same day', () => {
    expect(dueSignal(today, today, false)).toEqual({ kind: 'today', label: 'Today' });
  });

  it('is soon at 1 and 3 days, across a year end, and nothing at 4', () => {
    expect(dueSignal('2026-12-31', today, false)).toEqual({ kind: 'soon', label: 'In 1d' });
    expect(dueSignal('2027-01-02', today, false)).toEqual({ kind: 'soon', label: 'In 3d' });
    expect(dueSignal('2027-01-03', today, false)).toBeNull();
  });

  it('is null when done or unreadable', () => {
    expect(dueSignal('2026-12-01', today, true)).toBeNull();
    expect(dueSignal('soon', today, false)).toBeNull();
  });
});
