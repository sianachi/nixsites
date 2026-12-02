import type { MirrorItem } from '@nix/sync-core/mirror';
import type { SqliteMirrorStore } from '@nix/sync-sqlite';
import { MirrorHttpError, MirrorUnreachableError } from '@nix/sync-core/fetch-api';
import { describe, expect, it, vi } from 'vitest';

import {
  createSyncScheduler,
  describeSyncProblem,
  downloadable,
  runFullSync,
  syncFiles,
  type SyncDeps,
} from '../../offline/sync';

const runSyncPass = vi.hoisted(() => vi.fn());
vi.mock('@nix/sync-core', () => ({ runSyncPass }));

const fileItem = (id: string, versionId: string, over: Partial<MirrorItem> = {}) =>
  ({
    id,
    lifecycleState: 'active',
    locked: false,
    file: { versionId, fileName: 'f', mediaType: 'text/plain', byteLength: 3, sha256: 'h' },
    ...over,
  }) as unknown as MirrorItem;

function setup(items: MirrorItem[], index: Record<string, string>) {
  const stored = { ...index };
  const mirror = {
    fileIndex: vi.fn(() => Promise.resolve({ ...stored })),
    setFileIndex: vi.fn((next: Record<string, string>) => {
      for (const key of Object.keys(stored)) Reflect.deleteProperty(stored, key);
      Object.assign(stored, next);
      return Promise.resolve();
    }),
    fileDownload: vi.fn(() =>
      Promise.resolve<{ bytes: number; sha256: string } | null>({ bytes: 3, sha256: 'h' }),
    ),
    fileDelete: vi.fn(() => Promise.resolve()),
  };
  const capability = vi.fn((itemId: string, versionId: string) =>
    Promise.resolve({
      url: `https://files.example/${itemId}/${versionId}`,
      byteLength: 3,
      sha256: 'h',
    }),
  );
  const deps = {
    mirror,
    store: { listFileItems: () => Promise.resolve(items) } as unknown as SqliteMirrorStore,
    capability,
  } as unknown as SyncDeps;
  return { deps, mirror, capability, stored };
}

describe('file sync', () => {
  it('downloads unstored versions and drops files that left the mirror', async () => {
    const { deps, mirror, stored } = setup(
      [fileItem('a', 'v2'), fileItem('b', 'v1'), fileItem('locked', 'v1', { locked: true })],
      { a: 'v1', gone: 'v9', b: 'v1' },
    );
    await syncFiles(deps, ['ws']);
    expect(mirror.fileDelete).toHaveBeenCalledWith('a', 'v1');
    expect(mirror.fileDelete).toHaveBeenCalledWith('gone', 'v9');
    expect(mirror.fileDownload).toHaveBeenCalledTimes(1);
    expect(mirror.fileDownload).toHaveBeenCalledWith('a', 'v2', 'https://files.example/a/v2');
    expect(stored).toEqual({ a: 'v2', b: 'v1' });
  });

  it('leaves a file above the size cap online-only and counts it, not as a failure', async () => {
    const big = fileItem('big', 'v1', {
      file: {
        versionId: 'v1',
        fileName: 'f',
        mediaType: 'video/mp4',
        byteLength: 101 * 1024 * 1024,
        sha256: 'h',
      },
    });
    const { deps, mirror, stored } = setup([big, fileItem('a', 'v1')], { big: 'v1' });
    expect(await syncFiles(deps, ['ws'])).toEqual({ failed: 0, onlineOnly: 1 });
    expect(mirror.fileDelete).toHaveBeenCalledWith('big', 'v1');
    expect(mirror.fileDownload).toHaveBeenCalledTimes(1);
    expect(stored).toEqual({ a: 'v1' });
  });

  it('neither fetches nor removes the files of a workspace whose pass did not finish', async () => {
    const { deps, mirror, stored } = setup([fileItem('a', 'v1'), fileItem('b', 'v2')], {
      a: 'v1',
      b: 'v1',
      gone: 'v9',
    });
    await syncFiles(deps, [], ['ws']);
    expect(mirror.fileDelete).toHaveBeenCalledExactlyOnceWith('gone', 'v9');
    expect(mirror.fileDownload).not.toHaveBeenCalled();
    expect(stored).toEqual({ a: 'v1', b: 'v1' });
  });

  it('preserves the file cache when an unsettled workspace cannot be enumerated', async () => {
    const { deps, mirror, stored } = setup([], { cached: 'v1' });
    vi.spyOn(deps.store, 'listFileItems').mockRejectedValueOnce(new Error('store unavailable'));
    await expect(syncFiles(deps, [], ['ws'])).rejects.toThrow('store unavailable');
    expect(stored).toEqual({ cached: 'v1' });
    expect(mirror.fileDelete).not.toHaveBeenCalled();
  });

  it('does not start a download after the syncing account changes', async () => {
    const { deps, mirror, capability } = setup([fileItem('a', 'v1')], {});
    const controller = new AbortController();
    capability.mockImplementationOnce(() => {
      controller.abort();
      return Promise.resolve({ url: 'https://files.example/a/v1', byteLength: 3, sha256: 'h' });
    });
    await expect(syncFiles({ ...deps, signal: controller.signal }, ['ws'])).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(mirror.fileDownload).not.toHaveBeenCalled();
  });

  it('skips a version that changed under it and removes a short download', async () => {
    const changed = setup([fileItem('a', 'v1')], {});
    changed.capability.mockResolvedValueOnce({
      url: 'https://f.example/x',
      byteLength: 3,
      sha256: 'other',
    });
    await syncFiles(changed.deps, ['ws']);
    expect(changed.mirror.fileDownload).not.toHaveBeenCalled();

    const short = setup([fileItem('a', 'v1')], {});
    short.mirror.fileDownload.mockResolvedValueOnce({ bytes: 2, sha256: 'h' });
    await syncFiles(short.deps, ['ws']);
    expect(short.mirror.fileDelete).toHaveBeenCalledWith('a', 'v1');
    expect(short.stored).toEqual({});
  });

  it('removes a download whose digest is not the one Core named, and skips a refused one', async () => {
    const forged = setup([fileItem('a', 'v1')], {});
    forged.mirror.fileDownload.mockResolvedValueOnce({ bytes: 3, sha256: 'evil' });
    await syncFiles(forged.deps, ['ws']);
    expect(forged.mirror.fileDelete).toHaveBeenCalledWith('a', 'v1');
    expect(forged.stored).toEqual({});

    const refused = setup([fileItem('a', 'v1')], {});
    refused.mirror.fileDownload.mockResolvedValueOnce(null);
    await syncFiles(refused.deps, ['ws']);
    expect(refused.stored).toEqual({});
  });

  it('counts the files it could not store, but not a version that changed under it', async () => {
    const failing = setup([fileItem('a', 'v1'), fileItem('b', 'v1'), fileItem('c', 'v1')], {});
    failing.mirror.fileDownload
      .mockRejectedValueOnce(new Error('Download failed.'))
      .mockResolvedValueOnce({ bytes: 3, sha256: 'evil' });
    expect((await syncFiles(failing.deps, ['ws'])).failed).toBe(2);
    expect(failing.stored).toEqual({ c: 'v1' });

    const changed = setup([fileItem('a', 'v1')], {});
    changed.capability.mockResolvedValueOnce({ url: 'https://f/a', byteLength: 3, sha256: 'new' });
    expect((await syncFiles(changed.deps, ['ws'])).failed).toBe(0);
  });

  it('only fetches from plain https or local urls', () => {
    expect(downloadable('https://files.example/x')).toBe(true);
    expect(downloadable('http://localhost:9000/x')).toBe(true);
    expect(downloadable('http://files.example/x')).toBe(false);
    expect(downloadable('https://u:p@files.example/x')).toBe(false);
  });
});

describe('sync scheduler', () => {
  it('checks again when the network returns during an unfinished pass', async () => {
    let finish: () => void = () => undefined;
    const run = vi.fn<() => Promise<boolean>>().mockResolvedValue(false);
    run.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => {
            resolve(false);
          };
        }),
    );
    const scheduler = createSyncScheduler(run);
    const stop = scheduler.start();
    try {
      window.dispatchEvent(new Event('online'));
      finish();
      await vi.waitFor(() => {
        expect(run).toHaveBeenCalledTimes(2);
      });
    } finally {
      stop();
    }
  });

  it('runs one pass at a time', async () => {
    let release: () => void = () => undefined;
    const run = vi.fn(
      () =>
        new Promise<undefined>((resolve) => {
          release = () => {
            resolve(undefined);
          };
        }),
    );
    const scheduler = createSyncScheduler(run);
    const first = scheduler.trigger();
    const second = scheduler.trigger();
    expect(run).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([first, second]);
    run.mockResolvedValueOnce(undefined);
    await scheduler.trigger();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('follows a run with another when asked to mid-run or when the run left work, up to the cap', async () => {
    let release: () => void = () => undefined;
    const run = vi.fn<() => Promise<boolean | undefined>>(
      () =>
        new Promise((resolve) => {
          release = () => {
            resolve(false);
          };
        }),
    );
    const scheduler = createSyncScheduler(run);
    const first = scheduler.trigger();
    void scheduler.trigger(true);
    release();
    await vi.waitFor(() => {
      expect(run).toHaveBeenCalledTimes(2);
    });
    release();
    await first;
    expect(run).toHaveBeenCalledTimes(2);

    const unfinished = vi.fn(() => Promise.resolve(true));
    await createSyncScheduler(unfinished, 1000, 2).trigger();
    expect(unfinished).toHaveBeenCalledTimes(3);
  });
});

describe('full sync report', () => {
  it('names failed workspaces, and marks a pass that got no answer as unreachable', async () => {
    const { deps } = setup([], {});
    const store = {
      listFileItems: () => Promise.resolve([]),
      replaceWorkspaceList: vi.fn(() => Promise.resolve()),
      setSetting: vi.fn(() => Promise.resolve()),
    };
    const workspaces = ['Home', 'Work', 'Away'].map((name) => ({
      id: name,
      name,
      lifecycleState: 'active',
    }));
    runSyncPass
      .mockResolvedValueOnce({ status: 'complete', replayedOperations: 0, conflicts: 0 })
      .mockRejectedValueOnce(new Error('Snapshot response does not advance'))
      .mockRejectedValueOnce(new MirrorUnreachableError());
    const report = await runFullSync({
      ...deps,
      store: store as unknown as SqliteMirrorStore,
      listWorkspaces: () => Promise.resolve(workspaces),
    });
    expect(report).toEqual({
      complete: false,
      failedWorkspaces: ['Work'],
      failedFiles: 0,
      onlineOnlyFiles: 0,
      unreachable: true,
      more: false,
    });
  });

  it.each([
    [
      'the shell rolled a suspended pass back',
      new Error('nixStore execute: Transaction is not open (it may have timed out).'),
    ],
    ['the server still rate limits after waiting', new MirrorHttpError(429, '/sync/replay')],
  ])('asks for another pass, and reports nothing, when %s', async (_, error) => {
    runSyncPass.mockReset();
    const { deps } = setup([], {});
    const store = {
      listFileItems: () => Promise.resolve([]),
      replaceWorkspaceList: vi.fn(() => Promise.resolve()),
      setSetting: vi.fn(() => Promise.resolve()),
    };
    runSyncPass.mockRejectedValueOnce(error);
    const report = await runFullSync({
      ...deps,
      store: store as unknown as SqliteMirrorStore,
      listWorkspaces: () =>
        Promise.resolve([{ id: 'Home', name: 'Home', lifecycleState: 'active' }]),
    });
    expect(report).toEqual({
      complete: false,
      failedWorkspaces: [],
      failedFiles: 0,
      onlineOnlyFiles: 0,
      unreachable: false,
      more: true,
    });
  });

  it('keeps a workspace a password has closed in the mirror and makes no pass at it', async () => {
    runSyncPass.mockReset();
    const { deps } = setup([], {});
    const store = {
      listFileItems: () => Promise.resolve([]),
      replaceWorkspaceList: vi.fn(() => Promise.resolve()),
      setSetting: vi.fn(() => Promise.resolve()),
    };
    const later = new Date(Date.now() + 60_000).toISOString();
    const workspaces = [
      { id: 'open', name: 'Open', lifecycleState: 'active' },
      {
        id: 'shut',
        name: 'Shut',
        lifecycleState: 'active',
        passwordProtected: true,
        unlockedUntil: null,
      },
      {
        id: 'ended',
        name: 'Ended',
        lifecycleState: 'active',
        passwordProtected: true,
        unlockedUntil: '2000-01-01T00:00:00Z',
      },
      {
        id: 'unlocked',
        name: 'Unlocked',
        lifecycleState: 'active',
        passwordProtected: true,
        unlockedUntil: later,
      },
    ];
    runSyncPass.mockResolvedValue({ status: 'complete', replayedOperations: 0, conflicts: 0 });
    await runFullSync({
      ...deps,
      store: store as unknown as SqliteMirrorStore,
      listWorkspaces: () => Promise.resolve(workspaces),
    });

    // A closed workspace is neither synced nor dropped: a 404 on its routes would wipe the
    // mirror's copy, unsynced edits included, as if access had been revoked.
    expect(
      runSyncPass.mock.calls.map(([input]) => (input as { workspaceId: string }).workspaceId),
    ).toEqual(['open', 'unlocked']);
    expect(store.setSetting).toHaveBeenCalledWith(
      'offline.protected-workspaces',
      JSON.stringify(['shut', 'ended', 'unlocked']),
    );
    expect(store.replaceWorkspaceList).toHaveBeenCalledWith(
      workspaces.map(({ id, name }) => ({ id, name })),
    );
  });

  it('says nothing when everything synced', () => {
    expect(
      describeSyncProblem({
        complete: true,
        failedWorkspaces: [],
        failedFiles: 0,
        onlineOnlyFiles: 0,
        unreachable: false,
        more: false,
      }),
    ).toBe(null);
    expect(
      describeSyncProblem({
        complete: false,
        failedWorkspaces: ['Work'],
        failedFiles: 2,
        onlineOnlyFiles: 0,
        unreachable: false,
        more: false,
      }),
    ).toBe('Work could not be synced; 2 files could not be downloaded.');
  });
});
