import { Button, Field, Select, Text, useUndo } from '@nix/ui';
import { useEffect, useState, type ReactNode } from 'react';
import { z } from 'zod';
import { browserStorage, readStoredJson } from '@nix/web-foundation/lib/browser-storage';
import { useSessionStore } from '@nix/web-foundation/lib/session-store';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';

const minutesSchema = z.union([z.literal(15), z.literal(25), z.literal(50)]);
const timerSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('paused'),
    minutes: minutesSchema,
    seconds: z.int().min(0).max(3000),
  }),
  z.object({
    kind: z.literal('running'),
    minutes: minutesSchema,
    endsAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  }),
]);
type FocusTimer = z.infer<typeof timerSchema>;
const DEFAULT_TIMER: FocusTimer = { kind: 'paused', minutes: 25, seconds: 1500 };
const TIMER_EVENT = 'nix:focus-timer';
const eventSchema = z.object({ key: z.string(), timer: timerSchema });

function remaining(timer: FocusTimer, now: number): number {
  return Math.max(
    0,
    Math.min(
      timer.minutes * 60,
      timer.kind === 'paused' ? timer.seconds : Math.ceil((timer.endsAt - now) / 1000),
    ),
  );
}

function publish(key: string, timer: FocusTimer): boolean {
  let saved = false;
  try {
    const storage = browserStorage();
    storage?.setItem(key, JSON.stringify(timer));
    saved = storage !== undefined;
  } catch {
    /* The timer can still run while storage is unavailable. */
  }
  window.dispatchEvent(new CustomEvent(TIMER_EVENT, { detail: { key, timer } }));
  return saved;
}

export function DayFocus(): ReactNode {
  const { workspaceId } = useWorkspace();
  const subject = useSessionStore((state) => state.profile?.subject ?? '');
  return (
    <FocusSession
      key={`${subject}:${workspaceId}`}
      storageKey={`nix.focus-timer:${JSON.stringify([subject, workspaceId])}`}
    />
  );
}

function FocusSession({ storageKey }: { readonly storageKey: string }): ReactNode {
  const [timer, setTimer] = useState(() =>
    readStoredJson(browserStorage(), storageKey, timerSchema, DEFAULT_TIMER),
  );
  const [now, setNow] = useState(Date.now);
  const [storageError, setStorageError] = useState(false);
  const undo = useUndo();
  useEffect(() => {
    const receive = (event: Event): void => {
      if (!(event instanceof CustomEvent)) return;
      const parsed = eventSchema.safeParse(event.detail);
      if (parsed.success && parsed.data.key === storageKey) {
        setTimer(parsed.data.timer);
        setNow(Date.now());
      }
    };
    const external = (event: StorageEvent): void => {
      if (event.key === storageKey) {
        setTimer(readStoredJson(browserStorage(), storageKey, timerSchema, DEFAULT_TIMER));
        setNow(Date.now());
      }
    };
    window.addEventListener(TIMER_EVENT, receive);
    window.addEventListener('storage', external);
    return () => {
      window.removeEventListener(TIMER_EVENT, receive);
      window.removeEventListener('storage', external);
    };
  }, [storageKey]);
  useEffect(() => {
    if (timer.kind !== 'running') return;
    const interval = setInterval(() => {
      const instant = Date.now();
      setNow(instant);
      if (instant >= timer.endsAt) clearInterval(interval);
    }, 250);
    return () => {
      clearInterval(interval);
    };
  }, [timer]);

  function change(next: FocusTimer, label: string): void {
    const previous = timer;
    setStorageError(!publish(storageKey, next));
    undo.push(label, () => {
      publish(storageKey, previous);
    });
  }
  const seconds = remaining(timer, now);
  const running = timer.kind === 'running' && seconds > 0;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div role="timer" aria-label="Focus time remaining" aria-live="off">
        <Text as="p" variant="h1" className="tabular-nums">
          {String(Math.floor(seconds / 60)).padStart(2, '0')}:
          {String(seconds % 60).padStart(2, '0')}
        </Text>
      </div>
      <Field label="Session length">
        {(control) => (
          <Select
            {...control}
            disabled={running}
            value={timer.minutes}
            onChange={(event) => {
              const minutes = minutesSchema.safeParse(Number(event.target.value));
              if (minutes.success)
                change(
                  { kind: 'paused', minutes: minutes.data, seconds: minutes.data * 60 },
                  'Changed focus session length',
                );
            }}
          >
            <option value="15">15 minutes</option>
            <option value="25">25 minutes</option>
            <option value="50">50 minutes</option>
          </Select>
        )}
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          onClick={() => {
            const instant = Date.now();
            if (running)
              change(
                { kind: 'paused', minutes: timer.minutes, seconds: remaining(timer, instant) },
                'Paused focus session',
              );
            else
              change(
                {
                  kind: 'running',
                  minutes: timer.minutes,
                  endsAt: instant + (seconds === 0 ? timer.minutes * 60 : seconds) * 1000,
                },
                'Started focus session',
              );
          }}
        >
          {running
            ? 'Pause focus'
            : seconds === timer.minutes * 60 || seconds === 0
              ? 'Start focus'
              : 'Resume focus'}
        </Button>
        <Button
          variant="ghost"
          disabled={timer.kind === 'paused' && seconds === timer.minutes * 60}
          onClick={() => {
            change(
              { kind: 'paused', minutes: timer.minutes, seconds: timer.minutes * 60 },
              'Reset focus session',
            );
          }}
        >
          Reset timer
        </Button>
      </div>
      {seconds === 0 ? (
        <Text role="status" variant="body">
          Focus session complete.
        </Text>
      ) : (
        <Text variant="note" tone="muted">
          Your session resumes when you return on this device.
        </Text>
      )}
      {storageError ? (
        <Text role="alert" variant="note">
          This timer is running here, but could not be saved on this device.
        </Text>
      ) : null}
    </div>
  );
}
