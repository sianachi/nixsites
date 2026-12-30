import { createNixClient, type NixClient } from '@nix/api-client';
import { requestUrl } from '@nix/web-foundation/testing/request-url';
import { item } from '@nix/web-foundation/testing/api-stub';
import { selectedViewId } from '../../../pets/selected-view';
import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useMessageContext } from '../../../pets/conversation/state/use-message-context';

let client: NixClient;
vi.mock('@nix/web-platform/api/api-client-provider', () => ({ useApiClient: () => client }));

it.each([
  { locked: false, withheld: false, include: true },
  { locked: true, withheld: false, include: false },
  { locked: false, withheld: true, include: false },
])('only automatically attaches an unprotected page: %j', async ({ locked, withheld, include }) => {
  const page = item({
    id: '11111111-1111-4111-8111-111111111111',
    title: 'Open page',
    settings: {
      comments: false,
      suggesting: false,
      reviewStates: false,
      fullWidth: false,
      withholdFromPets: withheld,
    },
  });
  client = createNixClient({
    baseUrl: 'http://nix.invalid',
    tokens: { getAccessToken: () => null, refreshAccessToken: () => Promise.resolve(null) },
    fetch: (input) =>
      Promise.resolve(
        Response.json(
          requestUrl(input).endsWith('/lock')
            ? {
                locked,
                unlockedUntil: locked ? '2099-01-01T00:00:00Z' : null,
                lockItemId: locked ? page.id : null,
                selfLocked: locked,
              }
            : page,
        ),
      ),
  });
  const query = client.query.bind(client);
  const pending: Promise<unknown>[] = [];
  vi.spyOn(client, 'query').mockImplementation((...args) => {
    const response = query(...args);
    pending.push(response);
    return response;
  });
  const { result } = renderHook(() =>
    useMessageContext({ currentItem: page.id, noteScope: undefined, workspaceAccess: true }),
  );
  await act(async () => {
    await Promise.all(pending);
  });
  expect(result.current.contextFields()).toEqual(include ? { itemId: page.id } : {});
});

it.each([
  ['pending', true, false],
  ['unavailable', false, false],
  ['missing', false, false],
  ['pending', true, true],
] as const)(
  'keeps the selected saved view on a removable chip (%s, visible %s, note %s)',
  async (id, included, note) => {
    const page = item({ id: '11111111-1111-4111-8111-111111111111', title: 'Orders' });
    const calls: string[] = [];
    client = createNixClient({
      baseUrl: 'http://nix.invalid',
      tokens: { getAccessToken: () => null, refreshAccessToken: () => Promise.resolve(null) },
      fetch: (input) => {
        const url = requestUrl(input);
        calls.push(url);
        return Promise.resolve(
          Response.json(
            url.endsWith('/lock')
              ? { locked: false, unlockedUntil: null, lockItemId: null, selfLocked: false }
              : url.endsWith('/views')
                ? {
                    views: [
                      { id: 'pending', name: 'Pending', kind: 'list' },
                      { id: 'unavailable', name: 'Hidden', kind: 'list' },
                    ],
                    default: 'pending',
                    unrenderable: ['unavailable'],
                  }
                : page,
          ),
        );
      },
    });
    const { result, rerender } = renderHook(
      ({ access, itemId }) =>
        useMessageContext({
          currentItem: itemId,
          currentViewId: id,
          noteScope: note ? { rootItemId: page.id, readOnly: true } : undefined,
          workspaceAccess: access,
        }),
      { initialProps: { access: true, itemId: page.id } },
    );
    await waitFor(() => {
      expect(result.current.chips).toHaveLength(1);
    });
    expect(result.current.contextFields()).toEqual({
      itemId: page.id,
      ...(note ? { readOnly: true } : {}),
      ...(included ? { currentViewId: id } : {}),
    });
    if (included) expect(result.current.chips[0]?.label).toContain('Pending');
    const chip = result.current.chips[0];
    if (!chip) throw new Error('Missing open page');
    act(() => {
      result.current.removeContext(chip);
    });
    const after = note ? { itemId: page.id, readOnly: true } : {};
    expect(result.current.contextFields()).toEqual(after);
    rerender({ access: false, itemId: page.id });
    expect(result.current.contextFields()).toEqual(after);
    expect(calls.filter((url) => url.endsWith('/views'))).toHaveLength(1);
  },
);

it('selects only an unambiguous view in this pane and leaves filters out', () => {
  const search = new URLSearchParams('view=first&view2=second&f2.owner=Sam&event=some-id');
  expect(selectedViewId(search)).toBe('first');
  expect(selectedViewId(search, 1)).toBe('second');
  expect(selectedViewId(search, 2)).toBeNull();
  for (const raw of ['view=document', 'view=a&view=b', 'view=not%20a%20view', 'view=foo%26bar']) {
    expect(selectedViewId(new URLSearchParams(raw))).toBeNull();
  }
});
