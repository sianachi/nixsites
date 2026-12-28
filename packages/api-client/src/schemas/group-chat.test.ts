import { describe, expect, it } from 'vitest';

import {
  changeGroupMembership,
  createGroupChat,
  groupChatDetails,
  updateGroupChat,
} from '../resources/items.js';
import { readGroupChat } from './group-chat.js';

const ELI = '66666666-6666-4666-8666-666666666666';
const PET = '33333333-3333-4333-8333-333333333333';

describe('readGroupChat', () => {
  it('reads the participants a chat item carries', () => {
    const properties = { $chat: JSON.stringify({ pets: [{ id: PET, name: 'Pip' }] }) };
    expect(readGroupChat({ type: 'chat', properties })).toEqual({
      pets: [{ id: PET, name: 'Pip' }],
    });
  });

  it('reads people from a human or mixed group without changing older pet-only chats', () => {
    const people = [{ id: ELI, name: 'Eli' }];
    for (const pets of [[], [{ id: PET, name: 'Pip' }]]) {
      const properties = { $chat: JSON.stringify({ people, pets }) };
      expect(readGroupChat({ type: 'chat', properties })).toEqual({ people, pets });
    }
  });

  it('never throws on another kind, a missing key or damaged JSON', () => {
    expect(readGroupChat({ type: 'note', properties: { $chat: '{"pets":[]}' } })).toBeNull();
    expect(readGroupChat({ type: 'chat', properties: {} })).toBeNull();
    expect(readGroupChat({ type: 'chat', properties: { $chat: '{nope' } })).toBeNull();
  });
});

describe('group chat requests', () => {
  it('reads the current roster and binds every action to its revision', () => {
    const details = groupChatDetails('group');
    expect(details.path).toBe('/api/v1/items/group/group-chat');
    expect(
      details.schema.parse({
        ownerId: ELI,
        people: [{ id: ELI, name: 'Eli', active: true }],
        pets: [],
        revision: 3,
        canEdit: false,
      }).ownerId,
    ).toBe(ELI);
    expect(changeGroupMembership('w', 'group', 3, { action: 'leave' })).toMatchObject({
      method: 'PATCH',
      path: details.path,
      body: { action: 'leave', expectedRevision: 3 },
    });
    expect(
      changeGroupMembership('w', 'group', 3, { action: 'transfer-and-leave', successorId: ELI })
        .body,
    ).toEqual({ action: 'transfer-and-leave', successorId: ELI, expectedRevision: 3 });
    expect(
      updateGroupChat('w', 'group', { expectedRevision: 3, personIds: [ELI] }).body,
    ).toMatchObject({ expectedRevision: 3 });
  });

  it('creates at the workspace top level by default', () => {
    expect(createGroupChat('w', { petIds: [PET] })).toMatchObject({
      method: 'POST',
      path: '/api/v1/workspaces/w/group-chats',
      body: { parentId: null, title: null, petIds: [PET] },
    });
  });

  it('sends selected people and distinguishes clearing the list from leaving it alone', () => {
    expect(createGroupChat('w', { personIds: [ELI], petIds: [] }).body).toMatchObject({
      personIds: [ELI],
      petIds: [],
    });
    expect(updateGroupChat('w', 'i', { personIds: [] }).body).toMatchObject({
      personIds: [],
      petIds: null,
    });
    expect(updateGroupChat('w', 'i', { petIds: [PET] }).body).not.toHaveProperty('personIds');
  });

  it('leaves a field out of an update as null', () => {
    expect(updateGroupChat('w', 'i', { title: 'Roadmap' })).toMatchObject({
      method: 'PUT',
      path: '/api/v1/items/i/group-chat',
      body: { title: 'Roadmap', petIds: null },
    });
  });
});
