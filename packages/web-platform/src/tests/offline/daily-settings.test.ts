import type { DailyNoteSettings } from '@nix/api-client';
import type { SqliteMirrorStore } from '@nix/sync-sqlite';
import { describe, expect, it, vi } from 'vitest';

import {
  createMirrorFetch,
  WORKSPACES_SETTING,
  type MirrorReader,
} from '../../offline/mirror-fetch';
import { runFullSync, type SyncDeps } from '../../offline/sync';

vi.mock('@nix/sync-core', () => ({
  runSyncPass: () => Promise.resolve({ status: 'complete', replayedOperations: 0, conflicts: 0 }),
}));

const id = '00000000-0000-4000-8000-000000000001';
const path = `/api/v1/workspaces/${id}/daily-notes/settings`;
const settings: DailyNoteSettings = {
  enabled: true,
  folders: 'by-month',
  titleFormat: 'weekday-long',
  template: 'My morning',
  rolloverHour: 4,
  showOnCalendar: false,
};

function fixture() {
  const values = new Map<string, string>();
  const visible = [{ id, name: 'Home' }];
  const store = {
    readWorkspaceList: () => Promise.resolve(visible),
    getSetting: (key: string) => Promise.resolve(values.get(key) ?? null),
    setSetting: (key: string, value: string | null) => {
      if (value === null) values.delete(key);
      else values.set(key, value);
      return Promise.resolve();
    },
    subscribe: () => () => undefined,
    listFileItems: () => Promise.resolve([]),
    replaceWorkspaceList: () => Promise.resolve(),
  };
  const inner = vi.fn<typeof fetch>(() => Promise.resolve(Response.json(settings)));
  const fetcher = (offline: boolean) =>
    createMirrorFetch({
      store: () => store as unknown as MirrorReader,
      isBootOffline: () => offline,
      readFile: () => Promise.resolve(null),
      onReachability: () => undefined,
      inner,
    });
  return { visible, store, inner, fetcher };
}

describe('offline daily-note settings', () => {
  it('keeps confirmed rollover, calendar and template settings across an offline relaunch', async () => {
    const { fetcher, inner } = fixture();
    await fetcher(false)(path);
    expect(await (await fetcher(true)(path)).json()).toEqual(settings);
    const updated = { ...settings, rolloverHour: 6 };
    inner.mockResolvedValueOnce(Response.json(updated));
    await fetcher(false)(path, { method: 'PUT', body: JSON.stringify(updated) });
    expect(await (await fetcher(true)(path)).json()).toEqual(updated);
    expect(inner).toHaveBeenCalledTimes(2);
  });

  it('keeps a good copy through a gateway outage and forgets it when Core refuses access', async () => {
    const { fetcher, inner } = fixture();
    await fetcher(false)(path);
    inner.mockResolvedValueOnce(new Response(null, { status: 502 }));
    expect(await (await fetcher(false)(path)).json()).toEqual(settings);
    inner.mockResolvedValueOnce(new Response(null, { status: 403 }));
    expect((await fetcher(false)(path)).status).toBe(403);
    expect((await fetcher(true)(path)).status).toBe(503);
  });

  it('keeps a removed or password-closed workspace template out of offline responses', async () => {
    const { fetcher, store, visible } = fixture();
    await fetcher(false)(path);
    await store.setSetting(WORKSPACES_SETTING, JSON.stringify([{ id, passwordProtected: true }]));
    expect((await fetcher(true)(path)).status).toBe(404);
    await store.setSetting(WORKSPACES_SETTING, null);
    visible.pop();
    expect((await fetcher(true)(path)).status).toBe(404);
  });

  it('keeps malformed and non-JSON successes out of the mirror', async () => {
    const { fetcher, inner } = fixture();
    inner.mockResolvedValueOnce(Response.json({ ...settings, rolloverHour: 34 }));
    await fetcher(false)(path);
    inner.mockResolvedValueOnce(new Response(JSON.stringify(settings)));
    await fetcher(false)(path);
    expect((await fetcher(true)(path)).status).toBe(503);
  });

  it('warms an unopened eligible workspace once across consecutive passes', async () => {
    const { fetcher, store } = fixture();
    const loadDailySettings = vi.fn(() => Promise.resolve(settings));
    const workspace = { id, name: 'Home', lifecycleState: 'active', canUseDailyNotes: true };
    const deps = {
      store: store as unknown as SqliteMirrorStore,
      listWorkspaces: () =>
        Promise.resolve([
          workspace,
          { ...workspace, id: 'disabled', canUseDailyNotes: false },
          { ...workspace, id: 'closed', passwordProtected: true },
          { ...workspace, id: 'archived', lifecycleState: 'archived' },
        ]),
      mirror: { fileIndex: () => Promise.resolve({}), setFileIndex: () => Promise.resolve() },
      loadDailySettings,
    } as unknown as SyncDeps;
    expect(await runFullSync(deps)).toMatchObject({ complete: true });
    expect(await runFullSync(deps)).toMatchObject({ complete: true });
    expect(loadDailySettings).toHaveBeenCalledExactlyOnceWith(id);
    expect(await (await fetcher(true)(path)).json()).toEqual(settings);
  });
});
