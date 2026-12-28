import { describe, expect, it } from 'vitest';
import * as direct from './direct-messages.js';

const workspace = 'a1000000-0000-4000-8000-000000000001';
const conversation = 'a1000000-0000-4000-8000-000000000002';
const otherId = 'a1000000-0000-4000-8000-000000000003';
const file = 'a1000000-0000-4000-8000-000000000004';
const message = 'a1000000-0000-4000-8000-000000000005';
const createdAt = '2026-12-25T10:31:00+00:00';
const base = `/api/v1/workspaces/${workspace}/direct-messages`;
const path = `${base}/${conversation}`;

describe('private messages', () => {
  it('keeps private conversation pages and file capabilities out of the retained cache', () => {
    const first = direct.list(workspace);
    const next = direct.list(workspace, createdAt, conversation);
    const current = direct.read(workspace, conversation);
    const older = direct.read(workspace, conversation, 21);
    const thumbnail = direct.download(workspace, conversation, file, true);
    const download = direct.download(workspace, conversation, file);
    const status = direct.attachmentStatus(workspace, conversation, file);
    const queries = [first, next, current, older, thumbnail, download, status];
    for (const query of queries) expect(query.retain).toBe(false);
    expect(new Set(queries.map((query) => JSON.stringify(query.cacheKey))).size).toBe(
      queries.length,
    );
    expect(next.query).toEqual({ before: createdAt, beforeId: conversation });
    expect(older.query).toEqual({ before: 21 });
    expect(thumbnail.query).toEqual({ thumbnail: true });
    expect(download.path).toBe(`${path}/attachments/${file}/download`);
    expect(status.schema.safeParse({ status: 'ready' }).success).toBe(true);
    expect(status.schema.safeParse({ status: 'unknown' }).success).toBe(false);
  });

  it('sends file metadata and the retry id to Core and links the uploaded file by id only', () => {
    const document = new File(['draft'], 'Plan.txt', { type: 'text/plain' });
    expect(direct.open(workspace, otherId)).toMatchObject({
      method: 'POST',
      path: base,
      body: { personId: otherId },
    });
    const start = direct.startAttachment(workspace, conversation, document, file);
    expect(start.path).toBe(`${path}/attachments`);
    expect(start.body).toEqual({ id: file, name: 'Plan.txt', mediaType: 'text/plain', bytes: 5 });
    expect(direct.completeAttachment(workspace, conversation, file).path).toBe(
      `${path}/attachments/${file}/complete`,
    );
    const payload = { id: message, text: '', attachments: [file] };
    const send = direct.send(workspace, conversation, payload);
    expect(send).toMatchObject({ method: 'POST', path: `${path}/messages`, body: payload });
    const read = direct.markRead(workspace, conversation, 21);
    expect(read).toMatchObject({ method: 'POST', path: `${path}/read`, body: { through: 21 } });
    for (const command of [send, read]) {
      expect(command.invalidates).toContainEqual(['directMessages', workspace]);
    }
  });

  it('accepts a file-only message and checks the unread count and message positions', () => {
    const schema = direct.read(workspace, conversation).schema;
    const page = {
      conversation: {
        id: conversation,
        otherId,
        otherName: 'Ada',
        updatedAt: createdAt,
        readPosition: 20,
        unread: 1,
      },
      items: [{ id: message, text: '', mine: false, position: 21, createdAt }],
      attachments: [
        {
          id: file,
          messageId: message,
          name: 'Plan.txt',
          bytes: 5,
          mediaType: 'text/plain',
          thumbnail: false,
        },
      ],
      before: 21,
    };
    expect(schema.parse(page)).toEqual(page);
    expect(
      schema.safeParse({ ...page, conversation: { ...page.conversation, unread: -1 } }).success,
    ).toBe(false);
    expect(
      schema.safeParse({ ...page, items: [{ ...page.items[0], position: 1.5 }] }).success,
    ).toBe(false);
  });
});
