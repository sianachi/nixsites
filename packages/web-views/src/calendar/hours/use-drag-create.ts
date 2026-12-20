import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

import type { CalendarDay } from '@nix/web-collections/core/calendar-dates';
import { DRAG_THRESHOLD_PX, MINUTES_PER_DAY, ROW_HEIGHT } from './geometry';
import { momentAt, writeMoment } from './placement';

const STEP = 15;

export interface Draft {
  readonly start: number;
  readonly end: number;

  /** False while the pointer is still drawing it; true once it waits for a title. */
  readonly drawn: boolean;
}

interface Options {
  readonly day: CalendarDay;
  readonly zone: string;
  readonly dateProperty: string;
  readonly endDateProperty: string | null;
  readonly onCreate?:
    ((title: string, properties?: Record<string, unknown>) => Promise<string | null>) | undefined;
}

/**
 * Drawing a block across empty time in one day column, snapped to 15 minutes, then naming it.
 *
 * Mouse only: a finger dragging a column is scrolling it, and the hour "+" controls stay as the
 * keyboard and touch road to the same create.
 */
export function useDragCreate(options: Options): {
  readonly draft: Draft | null;
  readonly refusal: string | null;
  readonly begin: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly cancel: () => void;
  readonly submit: (title: string) => Promise<void>;
} {
  const { day, zone, dateProperty, endDateProperty, onCreate } = options;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const stop = useRef<(() => void) | null>(null);

  useEffect(
    () => () => {
      stop.current?.();
    },
    [],
  );

  function cancel(): void {
    stop.current?.();
    setDraft(null);
    setRefusal(null);
  }

  function begin(event: ReactPointerEvent<HTMLElement>): void {
    if (
      onCreate === undefined ||
      event.button !== 0 ||
      event.pointerType !== 'mouse' ||
      draft !== null ||
      // Only empty time starts a block: a press on a control or a card is that one's own.
      !(event.target instanceof Element) ||
      event.target.closest('[data-calendar-pick]') === null ||
      event.target.closest('button,input,form,a') !== null
    ) {
      return;
    }

    const column = event.currentTarget;
    const minuteAt = (clientY: number): number =>
      Math.min(
        MINUTES_PER_DAY - STEP,
        Math.max(
          0,
          Math.floor(((clientY - column.getBoundingClientRect().top) / ROW_HEIGHT) * (60 / STEP)) *
            STEP,
        ),
      );

    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    const from = minuteAt(startY);
    let to = from;
    let active = false;

    const show = (drawn: boolean): void => {
      setDraft({ start: Math.min(from, to), end: Math.max(from, to) + STEP, drawn });
    };
    const finish = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      stop.current = null;
    };
    const onMove = (moved: PointerEvent): void => {
      if (moved.pointerId !== pointerId) return;
      if (!active) {
        if (Math.hypot(moved.clientX - startX, moved.clientY - startY) < DRAG_THRESHOLD_PX) return;
        active = true;
      }
      moved.preventDefault();
      to = minuteAt(moved.clientY);
      show(false);
    };
    const onUp = (released: PointerEvent): void => {
      if (released.pointerId !== pointerId) return;
      finish();
      // A press with no travel is not a drag: the slot's own control is the way to add at a point.
      if (active) show(true);
    };
    const onCancel = (cancelled: PointerEvent): void => {
      if (cancelled.pointerId !== pointerId) return;
      finish();
      setDraft(null);
    };
    const onKey = (pressed: KeyboardEvent): void => {
      if (pressed.key !== 'Escape') return;
      pressed.preventDefault();
      pressed.stopPropagation();
      finish();
      setDraft(null);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
    stop.current = finish;
  }

  async function submit(title: string): Promise<void> {
    const named = title.trim();
    if (draft === null || onCreate === undefined || named.length === 0) return;

    const properties: Record<string, unknown> = {
      [dateProperty]: writeMoment(momentAt(day, draft.start, zone), zone),
    };
    if (endDateProperty !== null) {
      properties[endDateProperty] = writeMoment(momentAt(day, draft.end, zone), zone);
    }

    const reason = await onCreate(named, properties);
    // Kept open on a refusal, with what was typed, so nothing is lost to an empty screen.
    setRefusal(reason);
    if (reason === null) setDraft(null);
  }

  return { draft, refusal, begin, cancel, submit };
}
