import { readAccountSetting } from '@nix/web-platform/api/account-settings';
import { uiSettings, type UiSettings } from '@nix/api-client';
import { useEffect, useRef, useState } from 'react';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { withViewTransition } from '@nix/web-foundation/lib/view-transition';

export type DayWidget = Exclude<NonNullable<UiSettings['myDay.widgets']>[number], 'automations'>;
export type DayWidgetSizes = NonNullable<UiSettings['myDay.widgetSizes']>;
export type DayWidgetSize = NonNullable<DayWidgetSizes[DayWidget]>;
export type DayWidgetConfig = NonNullable<UiSettings['myDay.widgetConfig']>;
export const DEFAULT_WIDGET_SIZE: DayWidgetSize = { columns: 1, height: 0 };
export const DEFAULT_WIDGETS: DayWidget[] = ['tasks', 'habits', 'schedule', 'daily-note'];
export const WIDGET_CATALOG: DayWidget[] = [
  ...DEFAULT_WIDGETS,
  'capture',
  'focus',
  'upcoming',
  'bookmarks',
  'recent',
  'next-meeting',
  'free-time',
  'week',
  'overdue',
  'assigned',
  'due-week',
  'reminders',
  'habit-streaks',
  'messages',
  'comments',
  'notifications',
  'pet-approvals',
  'pet-activity',
  'ask-pet',
  'pet-spend',
  'recent-files',
  'saved-view',
  'countdown',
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
  'next-meeting': 'Next meeting',
  'free-time': 'Free time today',
  week: 'Week at a glance',
  overdue: 'Overdue tasks',
  assigned: 'Assigned to me',
  'due-week': 'Due this week',
  reminders: 'Reminders',
  'habit-streaks': 'Habit streaks',
  messages: 'Unread messages',
  comments: 'Comments waiting for my reply',
  notifications: 'Notifications',
  'pet-approvals': 'Companion approvals waiting',
  'pet-activity': 'Recent companion activity',
  'ask-pet': 'Ask my companion',
  'pet-spend': 'Companion spend this month',
  'recent-files': 'Recent files',
  'saved-view': 'Item shortcut',
  countdown: 'Countdown to a date',
};

/** The existing /me settings boundary keeps each person's dashboard private. */
export function useMyDayWidgets(): {
  readonly widgets: DayWidget[];
  readonly sizes: DayWidgetSizes;
  readonly saveSizes: (change: (sizes: DayWidgetSizes) => DayWidgetSizes) => Promise<boolean>;
  readonly config: DayWidgetConfig;
  readonly saveConfig: (change: (config: DayWidgetConfig) => DayWidgetConfig) => Promise<boolean>;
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
  const [config, setConfig] = useState<DayWidgetConfig>({});
  const currentConfig = useRef(config);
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
    void readAccountSetting(client, uiSettings.settings(), controller.signal, generation === 0)
      .then((result) => {
        if (controller.signal.aborted) return;
        // Older layouts can still include the retired widget. Preserve the other choices in order.
        const next =
          result.settings['myDay.widgets']?.filter((widget) => widget !== 'automations') ??
          DEFAULT_WIDGETS;
        current.current = next;
        setWidgets(next);
        const nextSizes = result.settings['myDay.widgetSizes'] ?? {};
        currentSizes.current = nextSizes;
        setSizes(nextSizes);
        const nextConfig = result.settings['myDay.widgetConfig'] ?? {};
        currentConfig.current = nextConfig;
        setConfig(nextConfig);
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

  function saveConfig(change: (config: DayWidgetConfig) => DayWidgetConfig): Promise<boolean> {
    return enqueue(() => persist('myDay.widgetConfig', change(currentConfig.current)));
  }

  async function persist(
    ...[key, next]:
      | ['myDay.widgets', DayWidget[]]
      | ['myDay.widgetSizes', DayWidgetSizes]
      | ['myDay.widgetConfig', DayWidgetConfig]
  ): Promise<boolean> {
    setSaving(true);
    setError(null);
    const before = {
      widgets: current.current,
      sizes: currentSizes.current,
      config: currentConfig.current,
    };
    const transition = withViewTransition(() => {
      if (key === 'myDay.widgets') {
        current.current = next;
        setWidgets(next);
      } else if (key === 'myDay.widgetSizes') {
        currentSizes.current = next;
        setSizes(next);
      } else {
        currentConfig.current = next;
        setConfig(next);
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
          } else if (key === 'myDay.widgetSizes') {
            currentSizes.current = before.sizes;
            setSizes(before.sizes);
          } else {
            currentConfig.current = before.config;
            setConfig(before.config);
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
    config,
    saveConfig,
    status,
    error,
    saving,
    save,
    reload: () => {
      setGeneration((value) => value + 1);
    },
  };
}
