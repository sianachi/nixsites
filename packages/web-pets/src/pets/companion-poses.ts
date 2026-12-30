import { useEffect, useState, type RefObject } from 'react';
import type { PetAnimationState } from './pet-avatar';

// Row-major cells in each human sheet. Vector companions draw the same beats.
export const cells = {
  rest: 0,
  blink: 1,
  talk: 2,
  smile: 3,
  round: 4,
  greet: 5,
  wave: 6,
  hello: 7,
  listen: 8,
  tilt: 9,
  think: 10,
  ponder: 11,
  reflect: 12,
  ask: 13,
  lean: 14,
  book: 15,
  read: 16,
  write: 17,
  jot: 18,
  idea: 19,
  crouch: 20,
  jump: 21,
  cheer: 22,
  sad: 23,
  bow: 24,
} as const;
export type Pose = keyof typeof cells;
type Beat<T> = readonly [frame: T, milliseconds: number];
export type Sequence<T> = readonly [Beat<T>, ...Beat<T>[]];

// The first pose also serves as the still for reduced motion. Give blinks and
// syllables shorter holds than deliberate gestures, like opening the notebook.
export const performances: Readonly<Record<PetAnimationState, Sequence<Pose>>> = {
  idle: [
    ['rest', 1950],
    ['blink', 130],
    ['rest', 2800],
    ['blink', 110],
    ['rest', 185],
    ['blink', 105],
  ],
  hover: [
    ['greet', 155],
    ['wave', 150],
    ['hello', 245],
    ['wave', 160],
    ['hello', 205],
    ['greet', 320],
    ['rest', 890],
  ],
  listening: [
    ['listen', 520],
    ['tilt', 640],
    ['listen', 300],
    ['tilt', 320],
    ['listen', 780],
  ],
  thinking: [
    ['think', 480],
    ['ponder', 610],
    ['reflect', 370],
    ['think', 420],
    ['ponder', 340],
  ],
  working: [
    ['book', 245],
    ['read', 205],
    ['write', 155],
    ['jot', 155],
    ['write', 140],
    ['jot', 160],
    ['read', 220],
    ['jot', 155],
    ['write', 175],
    ['idea', 400],
  ],
  'awaiting-approval': [
    ['ask', 920],
    ['lean', 405],
    ['ask', 415],
    ['lean', 350],
    ['ask', 1260],
  ],
  speaking: [
    ['talk', 120],
    ['smile', 140],
    ['round', 120],
    ['rest', 105],
    ['smile', 145],
    ['talk', 110],
    ['rest', 195],
    ['round', 155],
    ['talk', 125],
    ['smile', 155],
    ['rest', 140],
  ],
  success: [
    ['cheer', 130],
    ['crouch', 145],
    ['jump', 290],
    ['crouch', 100],
    ['cheer', 550],
    ['rest', 560],
  ],
  error: [
    ['sad', 290],
    ['bow', 630],
    ['sad', 395],
    ['bow', 310],
    ['sad', 850],
  ],
};

export function useCompanionPose(
  element: RefObject<SVGSVGElement | null>,
  state: PetAnimationState,
  motion: 'system' | 'reduced',
): Pose {
  return useTimedFrames(element, performances[state], motion);
}

// Picker thumbnails and larger companions share the same pause and cleanup rules.
// Offset the first beat of a group so neighbouring cards don't all blink together.
export function useTimedFrames<T>(
  element: RefObject<Element | null>,
  sequence: Sequence<T>,
  motion: 'system' | 'reduced',
  staggerMs = 0,
): T {
  const [current, setCurrent] = useState<{ sequence: Sequence<T>; frame: T } | null>(null);

  useEffect(() => {
    const target = element.current;
    if (!target || motion === 'reduced') return;
    const reduced = globalThis.matchMedia('(prefers-reduced-motion: reduce)');
    let visible = typeof IntersectionObserver === 'undefined';
    let disposed = false;
    let timer: number | undefined;
    function show(index: number, offset = 0): void {
      if (disposed) return;
      const [frame, delay] = sequence[index] ?? sequence[0];
      setCurrent({ sequence, frame });
      timer = window.setTimeout(() => {
        show((index + 1) % sequence.length);
      }, delay + offset);
    }
    function sync(): void {
      if (disposed) return;
      window.clearTimeout(timer);
      if (visible && !document.hidden && !reduced.matches) show(0, staggerMs);
      else setCurrent(null);
    }
    const observer =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver((entries) => {
            visible = entries.at(-1)?.isIntersecting ?? false;
            sync();
          });
    observer?.observe(target);
    reduced.addEventListener('change', sync);
    document.addEventListener('visibilitychange', sync);
    sync();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      observer?.disconnect();
      reduced.removeEventListener('change', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [element, motion, sequence, staggerMs]);

  return motion === 'system' && current?.sequence === sequence ? current.frame : sequence[0][0];
}
