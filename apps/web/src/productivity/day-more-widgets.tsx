import { readTrackerPages } from '@nix/web-views/habit-tracker/read-tracker-pages';
import { attachments, automations, items } from '@nix/api-client';
import { Button, Field, Input, Text, useUndo } from '@nix/ui';
import { useState, type ReactNode } from 'react';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { dateText, shiftedDay } from '@nix/web-views/habit-tracker/habit-days';
import { WorkspaceItemPicker } from '@nix/web-collections/items/item-picker';
import { useDayReads } from './day-reads';
import { DayData, DayRows, type DayRow } from './day-widget-parts';
import type { DayWidgetConfig } from './use-my-day-widgets';

export function DayHabitStreaks(): ReactNode {
  const { workspaceId } = useWorkspace();
  const shared = useDayReads();
  return (
    <DayData
      label="Habit streaks"
      load={async (client, signal): Promise<DayRow[]> => {
        const today = shared.day;
        const found = await shared.list('habits', signal);
        const selected = found.results.slice(0, 6);
        const batch = await readTrackerPages(
          client,
          workspaceId,
          selected.map((h) => h.id),
          shiftedDay(today, -60),
          today,
          signal,
        );
        const read = selected.map((habit, index) => {
          const result = batch[index];
          if (!result) throw new Error('Habit data could not be loaded.');
          if (result.status === 'rejected')
            throw result.reason instanceof Error
              ? result.reason
              : new Error('Habit data could not be loaded.');
          return { habit, tracker: result.value };
        });
        return read
          .map(({ habit, tracker }) => ({
            id: habit.id,
            itemId: habit.id,
            title: habit.title ?? 'Untitled',
            streak: tracker.progress?.currentStreak ?? 0,
            best: tracker.progress?.bestStreak ?? 0,
          }))
          .sort((a, b) => b.streak - a.streak)
          .map(({ streak, best, ...row }) => ({
            ...row,
            note: `${String(streak)} day${streak === 1 ? '' : 's'} in a row · best ${String(best)}`,
          }));
      }}
    >
      {(rows) => (
        <DayRows
          rows={rows}
          empty="No habits yet."
          seeAll={{ to: `/w/${workspaceId}/habits`, label: 'Open Habits' }}
        />
      )}
    </DayData>
  );
}

/** Rules that failed or were paused come first, then the rest by most recent run. */
export function DayAutomations(): ReactNode {
  const { workspaceId } = useWorkspace();
  return (
    <DayData
      label="Automation runs"
      load={async (client, signal): Promise<DayRow[]> => {
        const { items: rules } = await client.query(automations.list(workspaceId), { signal });
        const trouble = (rule: (typeof rules)[number]): number =>
          rule.consecutiveFailures > 0 || rule.disabledReason !== null ? 0 : 1;
        return [...rules]
          .sort(
            (a, b) =>
              trouble(a) - trouble(b) || (b.lastRunAt ?? '').localeCompare(a.lastRunAt ?? ''),
          )
          .map((rule) => ({
            id: rule.id,
            itemId: rule.scopeItemId,
            title: rule.name,
            note:
              rule.disabledReason !== null
                ? `Paused: ${rule.disabledReason}`
                : rule.consecutiveFailures > 0
                  ? `Failed ${String(rule.consecutiveFailures)} time${rule.consecutiveFailures === 1 ? '' : 's'} in a row`
                  : rule.lastRunAt === null
                    ? 'Has not run yet'
                    : `Last ran ${new Date(rule.lastRunAt).toLocaleString()}`,
          }));
      }}
    >
      {(rows) => (
        <DayRows
          rows={rows}
          empty="You have no automations in this workspace."
          seeAll={{ to: `/w/${workspaceId}/chats?tab=automations`, label: 'See all automations' }}
        />
      )}
    </DayData>
  );
}

export function DayRecentFiles(): ReactNode {
  const { workspaceId } = useWorkspace();
  return (
    <DayData
      label="Recent files"
      load={async (client, signal): Promise<DayRow[]> => {
        const page = await client.query(attachments.listAttachments(workspaceId, { limit: 6 }), {
          signal,
        });
        return page.items.map((file) => ({
          id: file.itemId,
          itemId: file.itemId,
          title: file.title,
          note: file.mediaType,
        }));
      }}
    >
      {(rows) => (
        <DayRows
          rows={rows}
          empty="No files in this workspace yet."
          seeAll={{ to: `/w/${workspaceId}/attachments`, label: 'Open Attachments' }}
        />
      )}
    </DayData>
  );
}

interface ConfigProps {
  readonly config: DayWidgetConfig;
  readonly saveConfig: (change: (config: DayWidgetConfig) => DayWidgetConfig) => Promise<boolean>;
}

/** The config with one widget's choice set, or removed when `choice` is undefined. */
function withChoice<K extends keyof DayWidgetConfig>(
  config: DayWidgetConfig,
  key: K,
  choice: DayWidgetConfig[K],
): DayWidgetConfig {
  const next = { ...config, [key]: choice };
  return Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined));
}

/** A shortcut opens an item's default view. Existing choices store the same item id. */
export function DaySavedView({ config, saveConfig }: ConfigProps): ReactNode {
  const { workspaceId } = useWorkspace();
  const [editing, setEditing] = useState(false);
  const undo = useUndo();
  const chosen = config['saved-view']?.itemId;

  async function choose(itemId: string | null): Promise<void> {
    const previous = config['saved-view'];
    const next = itemId === null ? undefined : { itemId };
    const saved = await saveConfig((current) => withChoice(current, 'saved-view', next));
    if (!saved) return;
    setEditing(false);
    undo.push(next === undefined ? 'Cleared the shortcut' : 'Updated the shortcut', async () => {
      await saveConfig((current) => withChoice(current, 'saved-view', previous));
    });
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {chosen === undefined ? null : (
        <DayData
          key={chosen}
          label="Item shortcut"
          load={async (client, signal): Promise<DayRow[]> => {
            const item = await client.query(items.itemById(chosen), { signal });
            if (item.workspaceId !== workspaceId) return [];
            return [{ id: item.id, itemId: item.id, title: item.title }];
          }}
        >
          {(rows) => <DayRows rows={rows} empty="This shortcut is outside this workspace." />}
        </DayData>
      )}
      {chosen === undefined || editing ? (
        <WorkspaceItemPicker
          label="Find an item"
          hint="Open its default view from My Day."
          value={chosen ?? ''}
          loadedItems={[]}
          onChange={(value) => void choose(value)}
          choiceLabel="Item to open"
          noneLabel={chosen === undefined ? 'Choose an item' : 'Clear shortcut'}
        />
      ) : null}
      {chosen !== undefined ? (
        <Button
          variant="ghost"
          onClick={() => {
            setEditing(!editing);
          }}
        >
          {editing ? 'Cancel' : 'Change shortcut'}
        </Button>
      ) : null}
    </div>
  );
}

function daysUntil(date: string, today: string): number {
  return Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 864e5);
}

export function DayCountdown({ config, saveConfig }: ConfigProps): ReactNode {
  const undo = useUndo();
  const saved = config.countdown;
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(saved?.title ?? '');
  const [date, setDate] = useState(saved?.date ?? '');

  async function save(): Promise<void> {
    const next = { title: title.trim(), date };
    if (!next.title || !date) return;
    const previous = saved;
    if (!(await saveConfig((current) => withChoice(current, 'countdown', next)))) return;
    setEditing(false);
    undo.push(`Countdown set to ${next.title}`, async () => {
      await saveConfig((current) => withChoice(current, 'countdown', previous));
    });
  }

  if (saved !== undefined && !editing) {
    const days = daysUntil(saved.date, dateText(new Date()));
    return (
      <div className="flex min-w-0 flex-col gap-1">
        <Text variant="h3">
          {days === 0
            ? 'Today'
            : days > 0
              ? `${String(days)} day${days === 1 ? '' : 's'}`
              : `${String(-days)} day${days === -1 ? '' : 's'} ago`}
        </Text>
        <Text variant="body" tone="muted">
          {days >= 0 ? 'until' : 'since'} {saved.title} ({saved.date})
        </Text>
        <div>
          <Button
            variant="subtle"
            onClick={() => {
              setTitle(saved.title);
              setDate(saved.date);
              setEditing(true);
            }}
          >
            Change
          </Button>
        </div>
      </div>
    );
  }
  return (
    <form
      className="flex min-w-0 flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <Field label="What are you counting down to?">
        {(control) => (
          <Input
            {...control}
            value={title}
            maxLength={80}
            onChange={(event) => {
              setTitle(event.target.value);
            }}
          />
        )}
      </Field>
      <Field label="Date">
        {(control) => (
          <Input
            {...control}
            type="date"
            value={date}
            onChange={(event) => {
              setDate(event.target.value);
            }}
          />
        )}
      </Field>
      <div className="flex gap-2">
        <Button type="submit" disabled={!title.trim() || !date}>
          Save
        </Button>
        {saved === undefined ? null : (
          <Button
            variant="subtle"
            onClick={() => {
              setEditing(false);
            }}
          >
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
