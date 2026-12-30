import { renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { expect, it, vi } from 'vitest';
import { useCollaborationDocument } from '../../editor/use-collaboration-document';

it('releases every presence timer after repeatedly opening and closing an editor', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    for (let visit = 0; visit < 10; visit++) {
      const view = renderHook(() => useCollaborationDocument().awareness, { wrapper: StrictMode });
      const first = view.result.current;
      view.rerender();
      await Promise.resolve();
      expect(view.result.current).toBe(first);
      expect(first.getLocalState()).not.toBeNull();
      view.unmount();
      await Promise.resolve();
      expect(first.getLocalState()).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    }
  } finally {
    vi.useRealTimers();
  }
});
