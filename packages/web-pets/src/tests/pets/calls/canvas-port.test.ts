import { compileCanvasPlan } from '@nix/companion/canvas-plan';
import { useSessionStore } from '@nix/web-foundation/lib/session-store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { createCallCanvas } from '../../../pets/calls/canvas-port';

const { bodyCacheAccountEpoch } = vi.hoisted(() => ({
  bodyCacheAccountEpoch: vi.fn<() => string | null>(),
}));
vi.mock('@nix/web-foundation/lib/body-cache', () => ({ bodyCacheAccountEpoch }));

const itemId = '851e53ee-2eab-4c0c-95c3-e7571eed386b';
const docId = '66e6d2d7-de82-457d-bc6c-ba636f827096';
const linkedItemId = '590e27a0-a894-475c-b76a-1dd5fef759c4';
const getAccessToken = vi.fn<() => Promise<string | null>>();

function canvasCheckpoint(hasMore = false): Response {
  const draft = new Y.Doc();
  const elements = draft.getMap('elements');
  const bounds = { x: 100, y: 200, width: 80, height: 40 };
  for (const { after } of compileCanvasPlan(
    [],
    {
      elements: [
        { id: 'box', type: 'rectangle', ...bounds },
        { id: 'card', type: 'rectangle', ...bounds, x: 400, nixItemId: linkedItemId },
        { id: 'private-label', type: 'text', containerId: 'card', text: 'Linked item title' },
        { id: 'card-arrow', type: 'arrow', from: 'box', to: 'card' },
        { id: 'label', type: 'text', containerId: 'box', text: 'Ordinary canvas label' },
      ],
    },
    1,
  ))
    elements.set(after.id, after);
  const update = Buffer.from(Y.encodeStateAsUpdate(draft)).toString('base64');
  draft.destroy();
  return Response.json({
    docId,
    headSeq: hasMore ? '10' : '8',
    checkpoint: { seq: '8', update },
    updates: hasMore ? [{ seq: '9', update }] : [],
  });
}

describe('call canvas port', () => {
  beforeEach(() => {
    useSessionStore.getState().signInSucceeded({ subject: 'owner', name: 'Owner', email: null });
    bodyCacheAccountEpoch.mockReturnValue('open-browser-epoch');
    getAccessToken.mockResolvedValue('test-access-token');
  });

  afterEach(() => {
    useSessionStore.getState().signedOut();
    vi.resetAllMocks();
    vi.unstubAllGlobals();
  });

  it('uses the current browser token only on a guarded same-origin read and omits linked elements', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(canvasCheckpoint())
      .mockResolvedValueOnce(canvasCheckpoint());
    vi.stubGlobal('fetch', fetch);
    const port = createCallCanvas(getAccessToken);
    const { signal } = new AbortController();

    await expect(port.read(itemId, { limit: 1 }, signal)).resolves.toEqual({
      total: 2,
      elements: [{ id: 'box', type: 'rectangle', x: 100, y: 200, width: 80, height: 40 }],
      next: 'box',
    });
    await expect(port.read(itemId, { after: 'box', limit: 1 }, signal)).resolves.toMatchObject({
      total: 2,
      elements: [{ id: 'label', text: 'Ordinary canvas label' }],
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toEqual(
      new URL(`/collab/documents/${itemId}/updates?after=0&fromCheckpoint=true`, location.origin),
    );
    expect(init).toMatchObject({
      cache: 'no-store',
      credentials: 'omit',
      headers: { authorization: 'Bearer test-access-token' },
      redirect: 'error',
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('refuses to send a read after renewal changes the signed-in account', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    getAccessToken.mockImplementationOnce(() => {
      useSessionStore.getState().signInSucceeded({ subject: 'other', name: 'Other', email: null });
      return Promise.resolve('other-browser-token');
    });
    const port = createCallCanvas(getAccessToken);
    await expect(port.read(itemId, {}, new AbortController().signal)).rejects.toThrow(
      'The browser session changed',
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('discards a canvas fetched as the current session is replaced', async () => {
    const fetch = vi.fn().mockImplementation(() => {
      bodyCacheAccountEpoch.mockReturnValue('new-browser-epoch');
      return Promise.resolve(canvasCheckpoint());
    });
    vi.stubGlobal('fetch', fetch);
    const port = createCallCanvas(getAccessToken);
    await expect(port.read(itemId, {}, new AbortController().signal)).rejects.toThrow(
      'The browser session changed',
    );
  });

  it('stops paging when the browser session changes during a read', async () => {
    const fetch = vi.fn().mockImplementation(() => {
      bodyCacheAccountEpoch.mockReturnValue('new-browser-epoch');
      return Promise.resolve(canvasCheckpoint(true));
    });
    vi.stubGlobal('fetch', fetch);
    const port = createCallCanvas(getAccessToken);
    await expect(port.read(itemId, {}, new AbortController().signal)).rejects.toThrow(
      'The browser session changed',
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('does not request credentials or send canvas writes', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const port = createCallCanvas(getAccessToken);
    await expect(port.edit(itemId, { clear: true }, new AbortController().signal)).rejects.toThrow(
      'open a plan',
    );
    expect(getAccessToken).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
});
