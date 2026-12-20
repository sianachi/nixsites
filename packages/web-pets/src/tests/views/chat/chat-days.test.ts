import { describe, expect, it } from 'vitest';
import { dayKey, dayLabel } from '../../../pets/chat/chat-days';

describe('chat day labels', () => {
  const now = new Date(2026, 5, 15, 12);
  it('names today and yesterday, then dates', () => {
    expect(dayLabel(new Date(2026, 5, 15, 1).toISOString(), now)).toBe('Today');
    expect(dayLabel(new Date(2026, 5, 14, 23).toISOString(), now)).toBe('Yesterday');
    expect(dayLabel(new Date(2026, 2, 3).toISOString(), now)).toMatch(/3/);
    expect(dayLabel(new Date(2025, 2, 3).toISOString(), now)).toMatch(/2025/);
  });
  it('gives no key for an unreadable time', () => {
    expect(dayKey('not a date')).toBeNull();
  });
});
