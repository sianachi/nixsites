import { describe, expect, it, vi } from 'vitest';
import { changeFrames } from './change-frames.js';

const itemId = '11111111-1111-4111-8111-111111111111';
const cursor = { itemId, revision: 1 };
const request = { inbox: 0, unread: 0, comments: [cursor] };
const frame = { state: 'ok', inbox: 2, comments: [cursor], denied: [] };
const data = (value: unknown): string => 'data: ' + JSON.stringify(value) + '\n\n';

function source(...parts: string[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(new TextEncoder().encode(part));
      controller.close();
    },
  });
  return new Response(body, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
}

describe('interactive revision stream', () => {
  it('consumes split and coalesced frames using the authenticated POST transport', async () => {
    const denied = { state: 'ok', inbox: null, comments: [], denied: [itemId] };
    const stream = vi.fn(() => Promise.resolve(source('da', data(frame).slice(2) + data(denied))));
    const frames = changeFrames({ stream }, request, new AbortController().signal);
    expect((await frames.next()).value).toEqual(frame);
    expect((await frames.next()).value).toEqual(denied);
    expect((await frames.next()).done).toBe(true);
    expect(stream).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/api/v1/me/changes/stream', body: request }),
    );
  });

  it.each([
    'data: ' + 'x'.repeat(4097),
    data(frame).trim(),
    data({ ...frame, unexpected: 'text' }),
    data({ ...frame, inbox: -1 }),
    data({ ...frame, denied: [itemId] }),
    data({ ...frame, denied: ['22222222-2222-4222-8222-222222222222'] }),
    data({ ...frame, state: 'ended' }),
  ])('rejects invalid frame %#', async (text) => {
    const stream = () => Promise.resolve(source(text));
    await expect(
      changeFrames({ stream }, request, new AbortController().signal).next(),
    ).rejects.toBeDefined();
  });

  it('preserves throttling and validates the cursor set before opening a request', async () => {
    const stream = vi.fn(() =>
      Promise.resolve(new Response(null, { status: 429, headers: { 'retry-after': '5' } })),
    );
    const signal = new AbortController().signal;
    await expect(
      changeFrames({ stream }, { ...request, comments: [cursor, cursor] }, signal).next(),
    ).rejects.toBeDefined();
    expect(stream).not.toHaveBeenCalled();
    await expect(changeFrames({ stream }, request, signal).next()).rejects.toMatchObject({
      status: 429,
      retryAfterSeconds: 5,
    });
  });
});
