import { describe, expect, it } from 'vitest';

import { chatListSchema } from '../schemas/conversations.js';
import { sidebarDestinationSchema } from '../schemas/ui-settings.js';
import { chats } from './conversations.js';
import { listForWorkspace } from './pet-runs.js';

const WORKSPACE = 'a1000000-0000-4000-8000-000000000001';

describe('the chat list', () => {
  it('reads one workspace page, continuing from a cursor', () => {
    expect(chats(WORKSPACE)).toMatchObject({
      kind: 'query',
      path: `/api/v1/workspaces/${WORKSPACE}/chats`,
    });
    expect(chats(WORKSPACE, 'abc.def').query).toEqual({ cursor: 'abc.def' });
  });

  it('accepts the three kinds and refuses an unknown one', () => {
    const item = {
      itemId: WORKSPACE,
      title: null,
      updatedAt: '2026-12-01T10:00:00+00:00',
    };
    for (const kind of ['chat_note', 'group_chat', 'thread']) {
      expect(
        chatListSchema.safeParse({ items: [{ ...item, kind }], nextCursor: null }).success,
      ).toBe(true);
    }
    expect(
      chatListSchema.safeParse({ items: [{ ...item, kind: 'other' }], nextCursor: null }).success,
    ).toBe(false);
  });

  it('carries whether a thread is unread, false when Core does not say', () => {
    const item = {
      itemId: WORKSPACE,
      kind: 'thread',
      title: 'Hi',
      updatedAt: '2026-12-01T10:00:00Z',
    };
    const parsed = chatListSchema.parse({
      items: [{ ...item, unread: true }, item],
      nextCursor: null,
    });
    expect(parsed.items.map((entry) => entry.unread)).toEqual([true, false]);
  });
});

describe('the pet run list', () => {
  it('carries the routine that started a job, or none', () => {
    const run = {
      id: WORKSPACE,
      itemId: WORKSPACE,
      workspaceId: WORKSPACE,
      brief: 'x',
      sourceItemIds: [],
      workspaceScope: false,
      abilities: [],
      status: 'running',
      revision: 1,
      proposals: [],
      results: [],
      createdAt: 'a',
      updatedAt: 'b',
    };
    const schema = listForWorkspace(WORKSPACE).schema;
    const parse = (extra: object) =>
      schema.parse({ enabled: true, abilities: [], runs: [{ ...run, ...extra }] }).runs[0];
    expect(parse({ routineRuleId: WORKSPACE })?.routineRuleId).toBe(WORKSPACE);
    expect(parse({})?.routineRuleId).toBeUndefined();
  });
});

describe('the Chats destination', () => {
  it('can be hidden from the sidebar like its peers', () => {
    expect(sidebarDestinationSchema.safeParse('chats').success).toBe(true);
  });
});
