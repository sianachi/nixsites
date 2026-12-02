import { webcrypto } from 'node:crypto';
import type { MirrorItem } from '@nix/sync-core/mirror';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { saveDailySettings } from '../../offline/daily-settings';
import {
  createMirrorFetch,
  WORKSPACES_SETTING,
  type MirrorReader,
} from '../../offline/mirror-fetch';

// DeterministicProvisioningIdTests' cross-implementation daily-note vector and its first successor.
const workspace = 'a223a8a8-2d53-8a5a-82ba-a33b57dd8b3d';
const day = '2026-08-30';
const original = 'ccf9ed8d-7ee0-83e4-81f8-afeb647964b1';
const successor = 'e76da45d-8b59-870a-9a59-a4e19289e892';
const folder = '55c2ace6-bfed-4c4d-8ec4-62c34cd27faa';
const other = '18755704-c49d-4fdb-a61c-8b01ca89d96a';
const item = (id: string, over: Partial<MirrorItem> = {}) =>
  ({
    id,
    workspaceId: workspace,
    parentId: null,
    canWrite: true,
    locked: false,
    title: 'Renamed note',
    properties: {},
    lifecycleState: 'active',
    ...over,
  }) as MirrorItem;

function fixture(items: MirrorItem[], entry: Record<string, unknown> = {}, serverStatus?: number) {
  const settings = new Map<string, string | null>();
  const inner = vi.fn(() =>
    serverStatus === undefined
      ? Promise.reject(new TypeError('Load failed'))
      : Promise.resolve(new Response(null, { status: serverStatus })),
  );
  const enqueue = vi.fn();
  const run = createMirrorFetch({
    inner,
    isBootOffline: () => serverStatus === undefined,
    onReachability: () => undefined,
    readFile: () => Promise.resolve(null),
    store: () =>
      ({
        subscribe: () => () => undefined,
        readItems: (ids: string[]) => Promise.resolve(items.filter((row) => ids.includes(row.id))),
        readWorkspaceList: () => Promise.resolve([{ id: workspace, name: 'Home' }]),
        getSetting: (key: string) =>
          Promise.resolve(
            key === WORKSPACES_SETTING
              ? JSON.stringify([
                  { id: workspace, canUseDailyNotes: true, lifecycleState: 'active', ...entry },
                ])
              : (settings.get(key) ?? null),
          ),
        enqueue,
      }) as unknown as MirrorReader,
  });
  return {
    open: () => run('/api/v1/workspaces/' + workspace + '/daily-notes/' + day, { method: 'PUT' }),
    disable: () =>
      saveDailySettings(
        {
          setSetting: (key, value) => {
            settings.set(key, value);
            return Promise.resolve();
          },
        },
        workspace,
        {
          enabled: false,
          folders: 'flat',
          titleFormat: 'iso',
          template: '',
          rolloverHour: 0,
          showOnCalendar: false,
        },
      ),
    inner,
    enqueue,
  };
}

beforeAll(() => {
  vi.stubGlobal('crypto', webcrypto);
});
afterAll(() => {
  vi.unstubAllGlobals();
});

describe('offline daily-note opening', () => {
  it('opens a previously synced dated note by identity after a rename and move', async () => {
    const { open, enqueue, inner } = fixture([
      item(original, { parentId: folder }),
      item(folder),
      item(other, { properties: { $daily: day } }),
    ]);
    const result = await open();
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ itemId: original, created: false });
    expect(inner).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('opens from the mirror after a gateway outage but preserves an authoritative refusal', async () => {
    expect(await (await fixture([item(original)], {}, 502).open()).json()).toEqual({
      itemId: original,
      created: false,
    });
    expect((await fixture([item(original)], {}, 403).open()).status).toBe(403);
  });

  it('selects the newest candidate held by the workspace, matching a replaced daily note', async () => {
    const { open } = fixture([item(original), item(successor)]);
    expect(await (await open()).json()).toEqual({ itemId: successor, created: false });
  });

  it('refuses a dated note when daily notes were disabled after the last workspace-list read', async () => {
    const { disable, open } = fixture([item(original)]);
    await disable();
    expect((await open()).status).toBe(409);
  });

  it.each([
    ['a locked note', [item(original, { locked: true })], 423],
    [
      'a locked folder',
      [item(original, { parentId: folder }), item(folder, { locked: true })],
      423,
    ],
    ['a trashed note', [item(original, { lifecycleState: 'deleted' })], 409],
    [
      'a trashed folder',
      [item(original, { parentId: folder }), item(folder, { lifecycleState: 'deleted' })],
      409,
    ],
    ['an unavailable ancestor', [item(original, { parentId: folder })], 503],
    ['a different workspace', [item(original, { workspaceId: other })], 503],
    ['a matching date on a different item', [item(other, { properties: { $daily: day } })], 503],
  ] as const)('does not open %s', async (_name, rows, status) => {
    const { open, enqueue } = fixture([...rows]);
    expect((await open()).status).toBe(status);
    expect(enqueue).not.toHaveBeenCalled();
  });
  it.each([{ canUseDailyNotes: false }, { passwordProtected: true, unlockedUntil: null }])(
    'does not open a day when its workspace cannot use daily notes',
    async (entry) => {
      const response = await fixture([item(original)], entry).open();
      expect(response.ok).toBe(false);
      expect(await response.text()).not.toContain(original);
    },
  );
});
