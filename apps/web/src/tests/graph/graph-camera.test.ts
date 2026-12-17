import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readArrangement, writeArrangement } from '../../graph/graph-arrangement';
import { memoryStorage } from '@nix/web-foundation/testing/memory-storage';

describe('the stored arrangement', () => {
  let storage: Storage;
  beforeEach(() => {
    storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps a view and opens an entry from before views fitted rather than off-centre', () => {
    const view = { centreX: 10, centreY: 20, scale: 0.5 };
    writeArrangement('workspace-a', { offsets: new Map(), collapsed: new Set(['n1']), view });
    expect(readArrangement('workspace-a', new Set(['n1'])).view).toEqual(view);

    storage.setItem(
      'nix.graph-arrangement',
      JSON.stringify({
        'workspace-b': { offsets: {}, collapsed: ['n1'], camera: { x: -300, y: 0, scale: 1 } },
      }),
    );
    const legacy = readArrangement('workspace-b', new Set(['n1']));
    expect(legacy.view).toBeNull();
    expect([...legacy.collapsed]).toEqual(['n1']);
  });
});
