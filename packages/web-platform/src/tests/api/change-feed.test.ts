import { createNixClient, type NixClient } from '@nix/api-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { followChanges } from '../../api/change-feed';

const id = '11111111-1111-4111-8111-111111111111';
const status = { state: 'ok', inbox: null, comments: [], denied: [] };
const comment = (revision: number) => ({ ...status, comments: [{ itemId: id, revision }] });

function setup() {
  const client = createNixClient({
    baseUrl: 'https://nix.test',
    tokens: {
      getAccessToken: () => Promise.resolve('test'),
      refreshAccessToken: () => Promise.resolve('test'),
    },
  });
  const connections: ReadableStreamDefaultController<Uint8Array>[] = [];
  const stream = vi.spyOn(client, 'stream').mockImplementation((request) => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        connections.push(controller);
        request.signal?.addEventListener('abort', () => {
          controller.error(new DOMException('Abort', 'AbortError'));
        });
      },
    });
    return Promise.resolve(
      new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
    );
  });
  const send = (frame: unknown): void => {
    connections
      .at(-1)
      ?.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(frame) + '\n\n'));
  };
  return { client, stream, send };
}

const cleanup: (() => void)[] = [];
function join(client: NixClient, itemId: string | null = id) {
  const source = {
    itemId,
    revision: 0,
    applied: () =>
      itemId ? { revision: source.revision } : { revision: source.revision, unread: 0 },
    read: vi.fn(() => {
      source.revision++;
      return Promise.resolve();
    }),
    denied: vi.fn(),
  };
  const feed = followChanges(client, source);
  cleanup.push(feed.stop);
  return { source, feed };
}

const advance = (ms = 200) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  for (const stop of cleanup.splice(0)) stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('one live subscription per signed-in client', () => {
  it('coalesces rapid changes, resumes from applied cursors and cancels on final unsubscribe', async () => {
    const { client, stream, send } = setup();
    const inbox = join(client, null);
    join(client).feed.stop();
    const note = join(client);
    await advance();
    expect(stream).toHaveBeenCalledTimes(1);
    expect(stream.mock.calls[0]?.[0].body).toEqual({
      inbox: 0,
      unread: 0,
      comments: [{ itemId: id, revision: 0 }],
    });
    send({ ...comment(1), inbox: 1 });
    await advance(0);
    send(comment(1));
    await advance(0);
    expect(note.source.read).toHaveBeenCalledTimes(1);
    expect(inbox.source.read).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('online'));
    await advance();
    expect(stream.mock.calls[0]?.[0].signal?.aborted).toBe(true);
    expect(stream.mock.calls[1]?.[0].body).toEqual({
      inbox: 1,
      unread: 0,
      comments: [{ itemId: id, revision: 1 }],
    });
    note.feed.stop();
    inbox.feed.stop();
    expect(stream.mock.calls[1]?.[0].signal?.aborted).toBe(true);
    await advance(60_000);
    expect(stream).toHaveBeenCalledTimes(2);
  });

  it('skips short intermediate visits but checks the latest selection within a second', async () => {
    const { client, stream } = setup();
    join(client, null);
    let note = join(client);
    await advance();
    expect(stream).toHaveBeenCalledTimes(1);
    for (let step = 2; step <= 4; step++) {
      note.feed.stop();
      note = join(client, id.slice(0, -1) + String(step));
      await advance(300);
      expect(stream).toHaveBeenCalledTimes(1);
    }
    expect(stream.mock.calls[0]?.[0].signal?.aborted).toBe(true);
    await advance(100);
    expect(stream).toHaveBeenCalledTimes(2);
    expect(stream.mock.calls[1]?.[0].body).toEqual({
      inbox: 0,
      unread: 0,
      comments: [{ itemId: id.slice(0, -1) + '4', revision: 0 }],
    });
  });

  it('retries a failed snapshot without needing another change event', async () => {
    const { client, send } = setup();
    const { source } = join(client);
    source.read.mockRejectedValueOnce(new Error('temporary'));
    await advance();
    send(comment(1));
    await advance(1400);
    expect(source.read).toHaveBeenCalledTimes(2);
    expect(source.revision).toBe(1);
  });

  it('drops only a denied note, then purges remaining subscribers on expiry', async () => {
    const { client, stream, send } = setup();
    const note = join(client);
    const inbox = join(client, null);
    await advance();
    send({ ...status, denied: [id] });
    await advance(300);
    expect(note.source.denied).toHaveBeenCalledOnce();
    expect(stream.mock.calls[1]?.[0].body).toEqual({ inbox: 0, unread: 0, comments: [] });
    expect(inbox.source.denied).not.toHaveBeenCalled();
    send({ ...status, state: 'ended' });
    await advance(1000);
    expect(inbox.source.denied).toHaveBeenCalledOnce();
    expect(stream).toHaveBeenCalledTimes(2);
  });

  it.each([401, 403, 404, 409, 423, 429, 500, 501, 405])(
    'handles HTTP %i without a second active transport',
    async (code) => {
      const { client, stream } = setup();
      stream.mockResolvedValueOnce(
        new Response(null, { status: code, headers: { 'retry-after': '5' } }),
      );
      const { source } = join(client);
      await advance(2000);
      expect(stream).toHaveBeenCalledOnce();

      expect(source.denied).toHaveBeenCalledTimes(
        [401, 403, 404, 405, 409, 423, 501].includes(code) ? 1 : 0,
      );
    },
  );
});
