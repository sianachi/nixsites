import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { performances, useCompanionPose } from '../../pets/companion-poses';
import type { PetAnimationState } from '../../pets/pet-avatar';

function play(state: PetAnimationState, motion: 'system' | 'reduced' = 'system') {
  const ref = { current: document.createElementNS('http://www.w3.org/2000/svg', 'svg') };
  return renderHook((props) => useCompanionPose(ref, props.state, props.motion), {
    initialProps: { state, motion },
  });
}

function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe('companion playback', () => {
  let reduced: EventTarget & { matches: boolean };
  beforeEach(() => {
    vi.useFakeTimers();
    reduced = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal('matchMedia', () => reduced);
    vi.stubGlobal('IntersectionObserver', undefined);
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('plays all nine reactions and loops each one back to its initial pose', () => {
    for (const state of Object.keys(performances) as PetAnimationState[]) {
      const { result, unmount } = play(state);
      const sequence = performances[state];
      expect(new Set(sequence.map(([pose]) => pose)).size).toBeGreaterThan(1);
      for (const [pose, duration] of sequence) {
        expect(result.current).toBe(pose);
        advance(duration);
      }
      expect(result.current).toBe(sequence[0][0]);
      unmount();
    }
  });

  it('changes state immediately without a stale timeout interrupting the new pose', () => {
    const { result, rerender } = play('speaking');
    advance(performances.speaking[0][1]);
    expect(result.current).not.toBe('talk');
    rerender({ state: 'working', motion: 'system' });
    expect(result.current).toBe('book');
    advance(performances.working[0][1] - 1);
    expect(result.current).toBe('book');
    advance(1);
    expect(result.current).toBe('read');
  });

  it('keeps reduced portraits still and resumes when animation is enabled', () => {
    const { result, rerender } = play('listening', 'reduced');
    advance(performances.listening[0][1]);
    expect(result.current).toBe('listen');
    expect(vi.getTimerCount()).toBe(0);
    rerender({ state: 'listening', motion: 'system' });
    advance(performances.listening[0][1]);
    expect(result.current).toBe('tilt');
    act(() => {
      reduced.matches = true;
      reduced.dispatchEvent(new Event('change'));
    });
    expect(result.current).toBe('listen');
    expect(vi.getTimerCount()).toBe(0);
    act(() => {
      reduced.matches = false;
      reduced.dispatchEvent(new Event('change'));
    });
    advance(performances.listening[0][1]);
    expect(result.current).toBe('tilt');
  });

  it('only runs when visible and releases its timer, observer and listeners on unmount', () => {
    const disconnect = vi.fn();
    let intersect!: (...visibility: boolean[]) => void;
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(notify: (entries: { isIntersecting: boolean }[]) => void) {
          intersect = (...visibility) => {
            act(() => {
              notify(visibility.map((isIntersecting) => ({ isIntersecting })));
            });
          };
        }
        observe = vi.fn();
        disconnect = disconnect;
      },
    );
    const hidden = vi.spyOn(document, 'hidden', 'get');
    const { result, unmount } = play('idle');
    expect(vi.getTimerCount()).toBe(0);
    // Fast scrolling can batch several changes for a single target.
    intersect(true, false);
    expect(vi.getTimerCount()).toBe(0);
    intersect(false, true);
    advance(performances.idle[0][1]);
    expect(result.current).toBe('blink');
    intersect(false);
    expect(vi.getTimerCount()).toBe(0);
    hidden.mockReturnValue(true);
    intersect(true);
    expect(vi.getTimerCount()).toBe(0);
    act(() => {
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event('visibilitychange'));
    });
    advance(performances.idle[0][1]);
    expect(result.current).toBe('blink');
    unmount();
    document.dispatchEvent(new Event('visibilitychange'));
    reduced.dispatchEvent(new Event('change'));
    expect(disconnect).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    // A callback queued before disconnect must not restart a detached avatar.
    intersect(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
