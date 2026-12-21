import { describe, expect, it } from 'vitest';

import { CoreClient } from './core-client.ts';

const client = (body: string | ReadableStream<Uint8Array>) =>
  new CoreClient({
    baseUrl: 'http://core.test',
    secret: 's',
    fetch: () => Promise.resolve(new Response(body, { status: 200 })),
  });

describe('CoreClient response cap', () => {
  it('reads an answer under the cap', async () => {
    await expect(client('{"state":"x"}').state('j', 'e')).resolves.toEqual({ state: 'x' });
  });

  it('refuses an answer over the cap while streaming it', async () => {
    const chunk = new Uint8Array(1 << 20);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        // Endless: only a bounded reader ever finishes.
        sent += 1;
        controller.enqueue(chunk);
      },
    });
    await expect(client(body).state('j', 'e')).rejects.toThrow(/more bytes/);
    expect(sent).toBeLessThan(40);
  });
});
