import { describe, expect, it } from 'vitest';

import { anthropicWire, emptyUsage, openrouterWire, type HttpThread } from './wire.ts';

const TOOL = {
  name: 'nix_read_note',
  description: 'Reads a note.',
  inputSchema: { type: 'object' },
};

/** Runs two rounds of one tool loop and returns the two request bodies. */
async function twoRounds(
  wire: typeof anthropicWire,
  model: string,
): Promise<Record<string, unknown>[]> {
  const bodies: Record<string, unknown>[] = [];
  const doFetch = ((_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(init?.body as string) as Record<string, unknown>);
    return Promise.resolve(new Response('', { status: 200 }));
  }) as typeof fetch;
  const context = {
    fetch: doFetch,
    base: 'http://provider.test',
    apiKey: 'k',
    signal: new AbortController().signal,
  };
  const thread: HttpThread = {
    id: 't',
    model,
    system: 'The rules.',
    skills: 'The skills.',
    tools: [TOOL],
    messages: [{ role: 'user', text: 'Read my note.' }],
    ephemeral: true,
    usage: emptyUsage(),
  };
  const noop = (): void => undefined;
  // The empty stream fails after the request is sent; only the request matters here.
  await wire.stream(context, thread, noop, noop, { limit: 20, remaining: 20 }).catch(noop);
  thread.messages.push(
    { role: 'assistant', toolCalls: [{ id: 'call-1', name: TOOL.name, arguments: {} }] },
    { role: 'user', toolResults: [{ callId: 'call-1', text: 'The note.', isError: false }] },
  );
  await wire.stream(context, thread, noop, noop, { limit: 20, remaining: 19 }).catch(noop);
  expect(bodies).toHaveLength(2);
  return bodies;
}

const uncached = (value: unknown): string =>
  JSON.stringify(value, (key, v: unknown) => (key === 'cache_control' ? undefined : v));

describe('tool allowance and prompt caching', () => {
  it('keeps the Anthropic system blocks byte-identical across the rounds of a tool loop', async () => {
    const [first, second] = await twoRounds(anthropicWire, 'claude-x');
    expect(JSON.stringify(second?.system)).toBe(JSON.stringify(first?.system));
    expect(JSON.stringify(first?.system)).not.toContain('tool allowance');
    const firstMessages = first?.messages as unknown[];
    const secondMessages = second?.messages as { content: Record<string, unknown>[] }[];
    // The first round's messages, allowance line included, are the prefix of the second round's.
    expect(uncached(secondMessages.slice(0, firstMessages.length))).toBe(uncached(firstMessages));
    expect(uncached(firstMessages)).toContain('used 0 of 20');
    const last = secondMessages.at(-1)?.content ?? [];
    expect(last.map((block) => block.type)).toEqual(['tool_result', 'text']);
    expect(last.at(-1)?.text).toContain('used 1 of 20');
    expect(last.at(-1)).toHaveProperty('cache_control');
  });

  it('keeps the system message identical for a Claude model through OpenRouter', async () => {
    const [first, second] = await twoRounds(openrouterWire, 'anthropic/claude-x');
    const firstMessages = first?.messages as unknown[];
    const secondMessages = second?.messages as unknown[];
    expect(JSON.stringify(secondMessages[0])).toBe(JSON.stringify(firstMessages[0]));
    expect(JSON.stringify(firstMessages[0])).not.toContain('tool allowance');
    expect(uncached(secondMessages.slice(0, firstMessages.length))).toBe(uncached(firstMessages));
    expect(JSON.stringify(secondMessages.at(-1))).toContain('used 1 of 20');
    expect(JSON.stringify(secondMessages.at(-1))).toContain('cache_control');
  });

  it('leaves the allowance in the system message for other OpenRouter models', async () => {
    const [first, second] = await twoRounds(openrouterWire, 'vendor/tools');
    expect(JSON.stringify((first?.messages as unknown[])[0])).toContain('used 0 of 20');
    expect(JSON.stringify((second?.messages as unknown[])[0])).toContain('used 1 of 20');
    expect(JSON.stringify((second?.messages as unknown[]).slice(1))).not.toContain(
      'tool allowance',
    );
  });
});
