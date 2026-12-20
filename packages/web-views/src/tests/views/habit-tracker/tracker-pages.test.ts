import { createNixClient, navigation } from '@nix/api-client';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readTrackerPages } from '../../../habit-tracker/read-tracker-pages';

const id = (n: number) => '04000000-0000-4000-8000-' + String(n).padStart(12, '0');
const ws = id(101);
const ids = Array.from({ length: 100 }, (_, i) => id(i));
function client() {
  return createNixClient({
    baseUrl: 'https://nix.test',
    tokens: {
      getAccessToken: () => Promise.resolve('test'),
      refreshAccessToken: () => Promise.resolve('test'),
    },
  });
}
const from = '2024-01-01';
const to = '2024-01-30';
afterEach(() => vi.unstubAllGlobals());

describe('tracker ranges', () => {
  it.each([
    [1, '2024-01-07', 1],
    [10, to, 1],
    [50, to, 1],
    [100, to, 2],
    [100, '2024-12-31', 10],
  ] as const)(
    'reads %d habits through %s with %d bounded requests',
    async (count, end, expected) => {
      const groups: string[][] = [];
      const fetch = vi.fn((input: RequestInfo | URL) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        const values = url.searchParams.get('ids')?.split(',') ?? [];
        groups.push(values);
        return Promise.resolve(
          Response.json({
            entries: values.map((habitId) => ({
              habitId,
              tracker: null,
              error: 'habits.not_configured',
            })),
          }),
        );
      });
      vi.stubGlobal('fetch', fetch);
      const result = await readTrackerPages(
        client(),
        ws,
        ids.slice(0, count),
        from,
        end,
        new AbortController().signal,
      );
      expect(fetch).toHaveBeenCalledTimes(expected);
      expect(groups.flat()).toEqual(ids.slice(0, count));
      expect(result).toHaveLength(count);
      expect(result[0]).toMatchObject({
        status: 'rejected',
        reason: { code: 'habits.not_configured' },
      });
    },
  );
  it('does no work on empty input and refuses mismatched ids', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(
      readTrackerPages(client(), ws, [], from, to, new AbortController().signal),
    ).resolves.toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
    const schema = navigation.habitTrackers(ws, [id(1)], from, to).schema;
    expect(
      schema.safeParse({ entries: [{ habitId: id(2), tracker: null, error: 'unavailable' }] })
        .success,
    ).toBe(false);
    expect(
      schema.safeParse({ entries: [{ habitId: id(1), tracker: null, error: null }] }).success,
    ).toBe(false);
  });
});
