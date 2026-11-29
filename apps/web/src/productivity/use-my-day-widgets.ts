import { uiSettings, type UiSettings } from '@nix/api-client';
import { useEffect, useRef, useState } from 'react';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { withViewTransition } from '@nix/web-foundation/lib/view-transition';

export type DayWidget = NonNullable<UiSettings['myDay.widgets']>[number];
export type DayWidgetSizes = NonNullable<UiSettings['myDay.widgetSizes']>;
export type DayWidgetSize = NonNullable<DayWidgetSizes[DayWidget]>;
export const DEFAULT_WIDGET_SIZE: DayWidgetSize = { columns: 1, height: 0 };
export const DEFAULT_WIDGETS: DayWidget[] = ['tasks', 'habits', 'schedule', 'daily-note'];
export const WIDGET_CATALOG: DayWidget[] = [
  ...DEFAULT_WIDGETS,
  'capture',
  'focus',
  'upcoming',
  'bookmarks',
  'recent',
];
export const WIDGET_NAMES: Record<DayWidget, string> = {
  tasks: 'Tasks',
  habits: 'Habits',
  schedule: 'Schedule',
  'daily-note': "Today's note",
  capture: 'Quick capture',
  focus: 'Focus timer',
  upcoming: 'Upcoming tasks',
  bookmarks: 'Bookmarks',
  recent: 'Recently opened',
};

/** The existing /me settings boundary keeps each person's dashboard private. */
export function useMyDayWidgets(): {
  readonly widgets: DayWidget[];
  readonly sizes: DayWidgetSizes;
  readonly saveSizes: (change: (sizes: DayWidgetSizes) => DayWidgetSizes) => Promise<boolean>;
  readonly status: 'loading' | 'ready' | 'error';
  readonly error: string | null;
  readonly saving: boolean;
  readonly save: (change: (widgets: DayWidget[]) => DayWidget[]) => Promise<boolean>;
  readonly reload: () => void;
} {
  const client = useApiClient();
  const [widgets, setWidgets] = useState<DayWidget[]>([]);
  const [sizes, setSizes] = useState<DayWidgetSizes>({});
  const currentSizes = useRef(sizes);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const mounted = useRef(false);
  const writes = useRef(Promise.resolve());
  const current = useRef(widgets);
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    void client
      .query(uiSettings.settings(), { signal: controller.signal, forceRefresh: true })
      .then((result) => {
        if (controller.signal.aborted) return;
        const next = result.settings['myDay.widgets'] ?? DEFAULT_WIDGETS;
        current.current = next;
        setWidgets(next);
        const nextSizes = result.settings['myDay.widgetSizes'] ?? {};
        currentSizes.current = nextSizes;
        setSizes(nextSizes);
        setStatus('ready');
        setError(null);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setError(reason instanceof Error ? reason.message : 'Your widgets could not be loaded.');
        setStatus('error');
      });
    return () => {
      mounted.current = false;
      controller.abort();
    };
  }, [client, generation]);

  function enqueue(write: () => Promise<boolean>): Promise<boolean> {
    const saved = writes.current.then(write);
    writes.current = saved.then(() => undefined);
    return saved;
  }

  function save(change: (widgets: DayWidget[]) => DayWidget[]): Promise<boolean> {
    return enqueue(() => persist('myDay.widgets', change(current.current)));
  }

  function saveSizes(change: (sizes: DayWidgetSizes) => DayWidgetSizes): Promise<boolean> {
    return enqueue(() => persist('myDay.widgetSizes', change(currentSizes.current)));
  }

  async function persist(
    ...[key, next]: ['myDay.widgets', DayWidget[]] | ['myDay.widgetSizes', DayWidgetSizes]
  ): Promise<boolean> {
    setSaving(true);
    setError(null);
    const before = { widgets: current.current, sizes: currentSizes.current };
    const transition = withViewTransition(() => {
      if (key === 'myDay.widgets') {
        current.current = next;
        setWidgets(next);
      } else {
        currentSizes.current = next;
        setSizes(next);
      }
    });
    try {
      await client.execute(uiSettings.patchSettings({ [key]: next }));
      await transition?.finished;
      return true;
    } catch (reason) {
      if (mounted.current) {
        const rollback = withViewTransition(() => {
          if (key === 'myDay.widgets') {
            current.current = before.widgets;
            setWidgets(before.widgets);
          } else {
            currentSizes.current = before.sizes;
            setSizes(before.sizes);
          }
        });
        await rollback?.finished;
        setError(
          reason instanceof Error ? reason.message : 'Your layout could not be saved. Try again.',
        );
      }
      return false;
    } finally {
      if (mounted.current) setSaving(false);
    }
  }

  return {
    widgets,
    sizes,
    saveSizes,
    status,
    error,
    saving,
    save,
    reload: () => {
      setGeneration((value) => value + 1);
    },
  };
}
