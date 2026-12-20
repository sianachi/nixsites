import { createNixClient } from '@nix/api-client';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readComments } from '@nix/web-editor/editor/comment-anchors';
import { useCommentFeed } from '@nix/web-editor/editor/use-comment-sync';
import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import { useItemLock } from '../../../locks/use-item-lock';
import { useNotificationsInbox } from '../../../shell/notifications/use-notifications-inbox';

const note = '22222222-2222-4222-8222-222222222222';
function setup(status = 200, snapshotStatus = 200) {
  const paths: string[] = [];
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let revision = 1;
  let locked = false;
  const transport = vi.fn((url: string) => {
    paths.push(new URL(url).pathname);
    if (url.includes('/comments') && revision > 1 && snapshotStatus !== 200) {
      locked = true;
      return Promise.resolve(new Response(null, { status: snapshotStatus }));
    }
    if (url.endsWith('/lock')) {
      return Promise.resolve(
        Response.json({
          locked,
          unlockedUntil: null,
          lockItemId: locked ? note : null,
          selfLocked: locked,
        }),
      );
    }
    if (url.endsWith('/changes/stream')) {
      if (status !== 200) return Promise.resolve(new Response(null, { status }));
      return Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start(active) {
              controller = active;
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        ),
      );
    }
    return Promise.resolve(
      Response.json(
        url.includes('/comments')
          ? { revision, threads: [], enabled: true, canComment: true }
          : { items: [], nextCursor: null, unread: revision, revision },
      ),
    );
  });
  vi.stubGlobal('fetch', transport);
  const client = createNixClient({
    baseUrl: 'https://nix.test',
    tokens: {
      getAccessToken: () => Promise.resolve('token'),
      refreshAccessToken: () => Promise.resolve(null),
    },
  });
  function wrapper({ children }: { readonly children: ReactNode }) {
    return <ApiClientOverrideProvider client={client}>{children}</ApiClientOverrideProvider>;
  }
  const hook = renderHook(
    () => {
      useCommentFeed(note);
      useCommentFeed(note);
      const lock = useItemLock(note);
      return { ...useNotificationsInbox(), open: lock.open };
    },
    { wrapper },
  );
  return {
    ...hook,
    paths,
    notify: (override: Record<string, unknown>) => {
      revision++;
      if (override.denied) locked = true;
      controller?.enqueue(
        new TextEncoder().encode(
          'data: ' +
            JSON.stringify({ state: 'ok', inbox: null, comments: [], denied: [], ...override }) +
            '\n\n',
        ),
      );
    },
  };
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('live updates in the shell and editor', () => {
  it('uses one connection, reloads each changed snapshot and removes denied data', async () => {
    const active = setup();
    await advance(350);
    expect(active.paths.filter((path) => path.endsWith('/changes/stream'))).toHaveLength(1);
    expect(active.paths.filter((path) => path.endsWith('/watch'))).toHaveLength(0);
    expect(readComments(note).revision).toBe(1);
    expect(active.result.current.unread).toBe(1);
    active.notify({ inbox: 2, comments: [{ itemId: note, revision: 2 }] });
    await advance(5);
    expect(readComments(note).revision).toBe(2);
    expect(active.result.current.unread).toBe(2);
    expect(active.result.current.open).toBe(true);
    active.notify({ denied: [note] });
    await advance(5);
    await advance(5);
    expect(active.result.current.open).toBe(false);
    expect(active.paths.filter((path) => path.endsWith('/lock'))).toHaveLength(2);
    expect(readComments(note)).toMatchObject({
      status: 'error',
      revision: -1,
      canComment: null,
      threads: [],
    });
    expect(active.result.current.unread).toBe(2);
    active.unmount();
  });

  it.each([403, 404, 423])(
    'closes a note when access changes between a signal and snapshot (%i)',
    async (status) => {
      const active = setup(200, status);
      await advance(350);
      expect(active.result.current.open).toBe(true);
      active.notify({ comments: [{ itemId: note, revision: 2 }] });
      await advance(5);
      await advance(5);
      expect(active.result.current.open).toBe(false);
      expect(active.result.current.unread).toBe(1);
      expect(active.paths.filter((path) => path.endsWith('/lock'))).toHaveLength(2);
      expect(readComments(note)).toMatchObject({ status: 'error', threads: [] });
      active.unmount();
    },
  );

  it.each([403, 405, 501])(
    'clears unavailable data and never starts individual watches after HTTP %i',
    async (status) => {
      const active = setup(status);
      await advance(2000);
      expect(active.paths.filter((path) => path.endsWith('/changes/stream'))).toHaveLength(1);
      expect(active.paths.filter((path) => path.endsWith('/watch'))).toHaveLength(0);
      expect(active.result.current.unread).toBe(0);
      expect(readComments(note).status).toBe('error');
      active.unmount();
    },
  );
});
