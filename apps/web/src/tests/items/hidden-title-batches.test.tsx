import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app';
import { stubCoreApi, STUB_WORKSPACE_ID } from '@nix/web-foundation/testing/api-stub';
import { renderAt, signedIn } from '@nix/web-editor/testing/render-with-router';
import { memoryStorage } from '@nix/web-foundation/testing/memory-storage';
import { stubViewport } from '@nix/web-foundation/testing/stub-viewport';
import { hiddenItemsKey, writeHiddenItems } from '@nix/web-foundation/lib/view-hidden-items';
import { openProfileMenu } from '../workspaces/workspace-menu';

function pendingResponse(): { promise: Promise<Response>; resolve: (response: Response) => void } {
  let finish: (response: Response) => void = () => undefined;
  const promise = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  return {
    promise,
    resolve: (response) => {
      finish(response);
    },
  };
}

const ids = Array.from(
  { length: 51 },
  (_, i) => '04000000-0000-4000-8000-' + String(i + 1).padStart(12, '0'),
);
const key = hiddenItemsKey('test-subject', STUB_WORKSPACE_ID);

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  signedIn();
  stubViewport(true);
  stubCoreApi();
});
afterEach(() => vi.unstubAllGlobals());

function open(
  count: number,
  read: (ids: readonly string[], signal?: AbortSignal | null) => Promise<Response>,
) {
  writeHiddenItems(key, ids.slice(0, count));
  const original = globalThis.fetch;
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.origin);
    if (url.pathname.endsWith('/hidden-item-titles')) {
      expect(url.pathname).toBe('/api/v1/workspaces/' + STUB_WORKSPACE_ID + '/hidden-item-titles');
      return read(
        (url.searchParams.get('ids') ?? '').split(','),
        init?.signal ?? (input instanceof Request ? input.signal : undefined),
      );
    }
    return original(input, init);
  });
  const user = userEvent.setup();
  const view = renderAt(<App />);
  const show = async () => {
    await openProfileMenu(user);
    await user.click(
      screen.getByRole('button', {
        name: count ? 'Hidden items (' + String(count) + ')' : 'Hidden items',
      }),
    );
    return within(await screen.findByRole('region', { name: 'Hidden items' }));
  };
  return { user, show, view };
}
const titles = (items: readonly string[]) =>
  Response.json({
    entries: items.map((id) => ({
      id,
      title: 'Row ' + String(ids.indexOf(id) + 1),
      retryable: false,
    })),
  });

describe('showing personal hidden items', () => {
  it('only resolves the additional page and keeps the previous titles in order', async () => {
    const read = vi.fn((items: readonly string[]) => Promise.resolve(titles(items)));
    const { user, show } = open(51, read);
    const panel = await show();
    await user.click(await panel.findByRole('button', { name: 'Load more hidden items' }));
    expect(await panel.findByText('Row 51')).toBeVisible();
    expect(panel.getAllByRole('listitem')).toHaveLength(51);
    expect(panel.getAllByRole('listitem')[0]).toHaveTextContent('Row 1');
    expect(read.mock.calls.map(([values]) => values)).toEqual([ids.slice(0, 50), ids.slice(50)]);
    await user.click(panel.getByText('Show all hidden items'));
    expect(await panel.findByText('No hidden items.')).toBeVisible();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('distinguishes a retryable lock from a missing item and clears titles before retry', async () => {
    const read = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(titles(ids.slice(0, 3)))
      .mockResolvedValueOnce(
        Response.json({
          entries: [
            { id: ids[0], title: null, retryable: true },
            { id: ids[1], title: null, retryable: false },
            { id: ids[2], title: '', retryable: false },
          ],
        }),
      );
    const { user, show } = open(3, read);
    const panel = await show();
    expect(await panel.findByText('Row 1')).toBeVisible();
    await user.click(panel.getByText('Reload hidden items'));
    expect(await panel.findByText('Could not load item')).toBeVisible();
    expect(panel.getByText('Unavailable item')).toBeVisible();
    expect(panel.getByText('Untitled')).toBeVisible();
    expect(panel.queryByText('Row 1')).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('cancels the page when the panel closes and reads again on reopen', async () => {
    const pending = pendingResponse();
    let aborted = false;
    const read = vi.fn((_items: readonly string[], signal?: AbortSignal | null) => {
      if (aborted) return Promise.resolve(titles(_items));
      signal?.addEventListener('abort', () => {
        aborted = true;
      });
      return pending.promise;
    });
    const { user, show } = open(1, read);
    await show();
    await waitFor(() => {
      expect(read).toHaveBeenCalledTimes(1);
    });
    await user.click(
      within(screen.getByRole('dialog', { name: 'Hidden items' })).getByRole('button', {
        name: 'Close',
      }),
    );
    expect(screen.queryByRole('region', { name: 'Hidden items' })).toBeNull();
    await waitFor(() => {
      expect(aborted).toBe(true);
    });
    pending.resolve(
      Response.json({ entries: [{ id: ids[0], title: 'Outdated', retryable: false }] }),
    );
    const next = await show();
    expect(await next.findByText('Row 1')).toBeVisible();
    expect(next.queryByText('Outdated')).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  });
});
