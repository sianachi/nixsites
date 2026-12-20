import type { NixClient } from '../client.js';
import { NixApiError } from '../errors.js';
import {
  changeFrameSchema,
  changeRequestSchema,
  type ChangeFrame,
  type ChangeRequest,
} from '../schemas/browser-changes.js';

const MAX_FRAME = 4096;
const MAX_SILENCE_MS = 25_000;

/** Consume the bounded, single data-line events emitted by StreamMyChanges. */
export async function* changeFrames(
  client: Pick<NixClient, 'stream'>,
  request: ChangeRequest,
  signal: AbortSignal,
): AsyncGenerator<ChangeFrame, void, undefined> {
  const body = changeRequestSchema.parse(request);
  const subscribed = new Set(body.comments.map((entry) => entry.itemId));
  const watchdog = new AbortController();
  const stop = AbortSignal.any([signal, watchdog.signal]);
  const deadline = (): ReturnType<typeof setTimeout> =>
    setTimeout(() => {
      watchdog.abort();
    }, MAX_SILENCE_MS);
  let timer = deadline();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await client.stream({ path: '/api/v1/me/changes/stream', body, signal: stop });
    if (!response.ok) {
      const header = response.headers.get('retry-after') ?? '';
      const retryAfter = /^\d{1,9}$/u.test(header) ? Number(header) : undefined;
      await response.body?.cancel();
      throw NixApiError.fromStatus(response.status, undefined, retryAfter);
    }
    if (
      !response.body ||
      response.headers.get('content-type')?.split(';')[0] !== 'text/event-stream'
    ) {
      await response.body?.cancel();
      throw new TypeError('Expected a change stream.');
    }
    reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let pending = '';
    while (!stop.aborted) {
      const part = await reader.read();
      if (part.done) {
        if (pending.length > 0 || decoder.decode().length > 0)
          throw new TypeError('Truncated change frame.');
        return;
      }
      pending += decoder.decode(part.value, { stream: true });
      let boundary = pending.indexOf('\n\n');
      while (boundary >= 0) {
        if (boundary > MAX_FRAME || !pending.startsWith('data: '))
          throw new TypeError('Invalid change frame.');
        const frame = changeFrameSchema.parse(JSON.parse(pending.slice(6, boundary)));
        pending = pending.slice(boundary + 2);
        const ids = frame.comments.map((entry) => entry.itemId).concat(frame.denied);
        if (
          (frame.inbox !== null && body.inbox === null) ||
          ids.some((id) => !subscribed.has(id)) ||
          new Set(ids).size !== ids.length ||
          (frame.state !== 'ok' && (ids.length > 0 || frame.inbox !== null))
        ) {
          throw new TypeError('Unexpected change target.');
        }
        for (const id of frame.denied) subscribed.delete(id);
        clearTimeout(timer);
        timer = deadline();
        yield frame;
        boundary = pending.indexOf('\n\n');
      }
      if (pending.length > MAX_FRAME) throw new TypeError('Oversized change frame.');
    }
  } finally {
    clearTimeout(timer);
    watchdog.abort();
    if (reader) {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }
}
