import { describe, expect, it } from 'vitest';

import { createGroupChat, updateGroupChat } from '../resources/items.js';
import { readGroupChat } from './group-chat.js';

const PET = '33333333-3333-4333-8333-333333333333';

describe('readGroupChat', () => {
  it('reads the participants a chat item carries', () => {
    const properties = { $chat: JSON.stringify({ pets: [{ id: PET, name: 'Pip' }] }) };
    expect(readGroupChat({ type: 'chat', properties })).toEqual({
      pets: [{ id: PET, name: 'Pip' }],
    });
  });

  it('never throws on another kind, a missing key or damaged JSON', () => {
    expect(readGroupChat({ type: 'note', properties: { $chat: '{"pets":[]}' } })).toBeNull();
    expect(readGroupChat({ type: 'chat', properties: {} })).toBeNull();
    expect(readGroupChat({ type: 'chat', properties: { $chat: '{nope' } })).toBeNull();
  });
});

describe('group chat requests', () => {
  it('creates at the workspace top level by default', () => {
    expect(createGroupChat('w', { petIds: [PET] })).toMatchObject({
      method: 'POST',
      path: '/api/v1/workspaces/w/group-chats',
      body: { parentId: null, title: null, petIds: [PET] },
    });
  });

  it('leaves a field out of an update as null', () => {
    expect(updateGroupChat('w', 'i', { title: 'Roadmap' })).toMatchObject({
      method: 'PUT',
      path: '/api/v1/items/i/group-chat',
      body: { title: 'Roadmap', petIds: null },
    });
  });
});
