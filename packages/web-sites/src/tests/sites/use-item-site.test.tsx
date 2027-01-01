import type { Site } from '@nix/api-client';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useItemSite } from '../../sites/use-item-site';
import {
  BUILD_ID,
  OLD_BUILD_ID,
  ROOT_ID,
  WORKSPACE_ID,
  publishedSite,
  site,
  siteBuild,
} from './site-fixtures';

const client = {
  query: vi.fn<(endpoint: { operation: string }) => Promise<unknown>>(),
  execute: vi.fn<(endpoint: { operation: string }) => Promise<unknown>>(),
};
vi.mock('@nix/web-platform/api/api-client-provider', () => ({ useApiClient: () => client }));

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('the builds history', () => {
  it('is read when a build appears and when it ends, not at each pending step', async () => {
    const at = (status: 'queued' | 'building' | 'live'): Site => {
      const build = siteBuild({ id: BUILD_ID, status });
      return site({ latestBuild: build, liveBuild: status === 'live' ? build : null });
    };
    let current = at('queued');
    client.query.mockImplementation((endpoint) =>
      Promise.resolve(endpoint.operation === 'sites.builds.list' ? { builds: [] } : current),
    );
    const histories = (): number =>
      client.query.mock.calls.filter(([endpoint]) => endpoint.operation === 'sites.builds.list')
        .length;

    const pass = (ms: number): Promise<void> =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });

    renderHook(() => useItemSite(ROOT_ID, WORKSPACE_ID));
    await pass(10);
    expect(histories()).toBe(1);

    current = at('building');
    await pass(1000);
    expect(histories()).toBe(1);

    current = at('live');
    await pass(3000);
    expect(histories()).toBe(2);
  });
});

describe('a change made by someone else', () => {
  let current: Site;
  const pass = (ms: number): Promise<void> =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  const open = async () => {
    current = publishedSite();
    client.execute.mockReset();
    client.query.mockImplementation((endpoint) =>
      Promise.resolve(endpoint.operation === 'sites.builds.list' ? { builds: [] } : current),
    );
    const { result } = renderHook(() => useItemSite(ROOT_ID, WORKSPACE_ID));
    await pass(10);
    return result;
  };
  const status = (result: Awaited<ReturnType<typeof open>>): string | undefined =>
    result.current.state.phase === 'ready' ? result.current.state.site.status : undefined;

  it('shows in an open pane on focus, and without it after a short wait', async () => {
    const result = await open();
    expect(status(result)).toBe('published');

    current = site({ status: 'unpublished' });
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await pass(10);
    expect(status(result)).toBe('unpublished');

    current = publishedSite();
    await pass(15_000);
    expect(status(result)).toBe('published');
  });

  it.each(['unpublish', 'rollback'] as const)(
    'stops a %s that was decided on an older live build',
    async (action) => {
      const result = await open();
      const rebuilt = siteBuild({ id: OLD_BUILD_ID });
      current = publishedSite({ liveBuild: rebuilt, latestBuild: rebuilt });

      let refusal: string | null = null;
      await act(async () => {
        refusal = await result.current.actions[action](BUILD_ID);
      });
      expect(refusal).toMatch(/has changed since you opened this/);
      expect(client.execute).not.toHaveBeenCalled();

      // The pane now shows the new build, so a second try is an informed one.
      client.execute.mockResolvedValue(site({ status: 'unpublished' }));
      await act(async () => {
        refusal = await result.current.actions[action](BUILD_ID);
      });
      expect(refusal).toBeNull();
      expect(client.execute).toHaveBeenCalledTimes(1);
    },
  );
});
