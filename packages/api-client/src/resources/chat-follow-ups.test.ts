import { describe, expect, it } from 'vitest';
import { change, list } from './chat-follow-ups.js';

const target = {
  workspaceId: 'a1000000-0000-4000-8000-000000000001',
  conversationId: 'a1000000-0000-4000-8000-000000000002',
  messageId: 'a1000000-0000-4000-8000-000000000003',
  kind: 'direct',
} as const;
const id = 'a1000000-0000-4000-8000-000000000004';
const remindAt = '2030-12-27T12:30:00Z';

describe('personal chat follow-ups', () => {
  it('keeps both page cursors and message previews out of retained results', () => {
    const first = list();
    const next = list(id);
    expect(first.retain).toBe(false);
    expect(next.retain).toBe(false);
    expect(first.cacheKey).not.toEqual(next.cacheKey);
    expect(next.query).toEqual({ before: id });
    const row = { ...target, position: 10, id, preview: 'Private', bookmarkedAt: null, remindAt };
    expect(first.schema.parse({ items: [row], before: null }).items).toEqual([row]);
    expect(
      first.schema.safeParse({ items: [{ ...row, kind: 'unknown' }], before: null }).success,
    ).toBe(false);
  });

  it('sends only the address and the requested change, even when given a complete row', () => {
    const row = { ...target, preview: 'Private', position: 10, id, remindAt };
    for (const action of ['bookmark', 'unbookmark', 'cancel'] as const) {
      const command = change(row, { action });
      expect(command.method).toBe('PUT');
      expect(command.body).toEqual({ target, action });
      expect(command.invalidates).toContainEqual(['me', 'chat-follow-ups']);
    }
    expect(change(row, { action: 'remind', remindAt }).body).toEqual({
      target,
      action: 'remind',
      remindAt,
    });
  });
});
