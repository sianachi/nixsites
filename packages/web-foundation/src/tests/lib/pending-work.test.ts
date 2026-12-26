import { afterEach, describe, expect, it, vi } from 'vitest';

import { flushPendingWork, guardUnsavedWork, registerPendingWork } from '../../lib/pending-work';

const unregister: (() => void)[] = [];
const register = (flush: () => Promise<void>) => {
  const off = registerPendingWork(flush);
  unregister.push(off);
  return off;
};

afterEach(() => {
  unregister.splice(0).forEach((off) => {
    off();
  });
});

describe('pending work', () => {
  it('flushes every registered callback', async () => {
    const a = vi.fn(() => Promise.resolve());
    const b = vi.fn(() => Promise.resolve());
    register(a);
    register(b);

    await flushPendingWork();

    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });

  it('skips a callback that was unregistered', async () => {
    const kept = vi.fn(() => Promise.resolve());
    const dropped = vi.fn(() => Promise.resolve());
    register(kept);
    register(dropped)();

    await flushPendingWork();

    expect(kept).toHaveBeenCalledTimes(1);
    expect(dropped).not.toHaveBeenCalled();
  });

  it('holds automatic updates and warns on manual navigation until a draft is saved or discarded', async () => {
    const release = guardUnsavedWork();
    unregister.push(release);
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
    await expect(flushPendingWork()).rejects.toThrow('unsaved');
    release();
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
    await expect(flushPendingWork()).resolves.toBeUndefined();
  });

  it('requires a new save if another draft opens while waiting for an editor', async () => {
    register(() => {
      unregister.push(guardUnsavedWork());
      return Promise.resolve();
    });
    await expect(flushPendingWork()).rejects.toThrow();
  });

  it('rejects when a callback rejects', async () => {
    register(() => Promise.resolve());
    register(() => Promise.reject(new Error('write failed')));

    await expect(flushPendingWork()).rejects.toThrow('write failed');
  });
});
