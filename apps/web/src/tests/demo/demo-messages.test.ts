import 'fake-indexeddb/auto';
import { createNixClient, items, messages, readMessage, type Item } from '@nix/api-client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDemoFetch, DEMO_WORKSPACE } from '../../demo/demo-core';

const client = () =>
  createNixClient({
    baseUrl: 'https://demo.test',
    tokens: {
      getAccessToken: () => Promise.resolve('demo'),
      refreshAccessToken: () => Promise.resolve('demo'),
    },
    fetch: createDemoFetch(),
  });

/** The thread the way the message view reads it: the root, then everything under it, oldest first. */
async function thread(nix: ReturnType<typeof client>, rootId: string): Promise<Item[]> {
  const all: Item[] = [];
  let level = [rootId];
  while (level.length > 0) {
    const next: Item[] = [];
    for (const parentId of level)
      for await (const row of nix.paginate(items.listItems(DEMO_WORKSPACE, { parentId }), {
        forceRefresh: true,
      }))
        next.push(row);
    all.push(...next);
    level = next.map((row) => row.id);
  }
  return all.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

const authors = (rows: readonly Item[]) =>
  rows.map((row) => {
    const message = readMessage(row);
    return `${message?.author.name ?? '?'}: ${message?.text ?? ''}`;
  });

async function hostingDecision(nix: ReturnType<typeof client>): Promise<Item> {
  for await (const item of nix.paginate(items.listItems(DEMO_WORKSPACE, {})))
    if (item.title === 'Hosting decision') return item;
  throw new Error('The demo has no Hosting decision thread');
}

describe('the demo group chat', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('seeds the Hosting decision thread with four messages and their authors', async () => {
    const nix = client();
    const root = await hostingDecision(nix);

    expect(root.type).toBe('message');
    expect(readMessage(root)?.to.map((entry) => entry.name)).toEqual(['Fox', 'Octo', 'Pip']);
    expect(authors([root, ...(await thread(nix, root.id))])).toEqual([
      'Ada Demo: Managed, or our own server? Please talk it through and tell me what you would pick.',
      'Fox: Managed. Backups are handled.',
      'Octo: Our own server costs a third.',
      'Pip: Summary: go managed, review at 50 seats.',
    ]);
  });

  it('posts a message, then each addressed pet answers with a scripted reply', async () => {
    vi.useFakeTimers();
    const nix = client();
    const root = await hostingDecision(nix);
    const before = (await thread(nix, root.id)).length;
    const [fox, octo] = readMessage(root)?.to ?? [];

    const posted = await nix.execute(
      messages.post(DEMO_WORKSPACE, root.id, {
        text: 'And for backups?',
        to: [fox, octo].flatMap((entry) => (entry ? [{ id: entry.id, kind: entry.kind }] : [])),
      }),
    );
    expect(readMessage(posted.message)?.text).toBe('And for backups?');
    expect(posted.pets.map((pet) => pet.status)).toEqual(['working', 'working']);
    expect((await thread(nix, root.id)).length).toBe(before + 1);

    await vi.advanceTimersByTimeAsync(2000);
    const rows = await thread(nix, root.id);
    expect(rows.length).toBe(before + 3);
    expect(authors(rows.slice(-3)).map((line) => line.split(':')[0])).toEqual([
      'Ada Demo',
      'Fox',
      'Octo',
    ]);
    expect(authors(rows).at(-1)).toContain('our replies are scripted');
    const turns = await nix.query(messages.petTurns(posted.message.id), { forceRefresh: true });
    expect(turns.pets).toEqual([]);
  });
});
