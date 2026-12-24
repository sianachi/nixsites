import { ScrollRegion, Button, cn, focusRing, Text, useUndo } from '@nix/ui';
import { items } from '@nix/api-client';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ShownItems } from '@nix/web-collections/core/item-selection-context';
import type { ContainerData } from '@nix/web-collections/core/use-container';
import type { View } from '@nix/web-collections/core/container-model';
import {
  EmptyPanel,
  ErrorPanel,
  LoadingPanel,
  PartialNotice,
} from '@nix/web-foundation/components/states/status-panels';
import { useHabits } from './use-habits';
import type { HabitTracker } from '@nix/api-client';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { browserStorage } from '@nix/web-foundation/lib/browser-storage';
import { localTimeZone } from '@nix/web-foundation/lib/date-format';
import { HabitCatchUp } from './habit-catch-up';
import { HabitMonth } from './habit-month';
import { HabitQuickAdd } from './habit-quick-add';
import { HabitChartWidgets, type HabitWidgetConfig } from './habit-chart-widgets';
import { HabitInsights } from './habit-insights';
import { HabitRow } from './habit-row';
import { HabitSetup } from './habit-setup';
import { HabitTrackerHeader } from './habit-tracker-header';
import {
  dateText,
  habitDone,
  habitScheduled,
  missedYesterdayOf,
  monthWindow,
  shiftedDay,
  spokenDayName,
  todayInTimezone,
  weekOffsetFor,
  weekWindow,
  WEEKDAYS,
} from './habit-days';

// The tracker's public surface stays here; tests import these from this module.
export { HabitSetup, todayInTimezone, weekWindow };

export interface HabitTrackerViewProps {
  readonly container: Pick<ContainerData, 'itemId' | 'reload' | 'truncated'> & {
    readonly children: readonly {
      readonly id: string;
      readonly title: string;
      readonly sourceTitle?: string;
    }[];
    readonly views?: ContainerData['views'];
    readonly setViews?: ContainerData['setViews'];
  };
  readonly view?: View;
  readonly presentation?: 'full' | 'today';
  readonly onOpen: (itemId: string) => void;
}

const NO_IDS: readonly string[] = [];
const TODAY_ONLY_STORAGE_KEY = 'nix.habit-tracker.today-only';

/** The person's own Today/week choice, if they have made one. `null` means none was ever stored,
 * so a narrow screen's own default still applies. */
function readStoredTodayOnly(storage: Storage | undefined): boolean | null {
  try {
    const raw = storage?.getItem(TODAY_ONLY_STORAGE_KEY) ?? null;
    return raw === null ? null : raw === 'true';
  } catch {
    // Private browsing, or a policy that blocks storage. Falling back to the screen-width default
    // is a small loss; an application that will not start because of it is not.
    return null;
  }
}

function storeTodayOnly(storage: Storage | undefined, value: boolean): void {
  try {
    storage?.setItem(TODAY_ONLY_STORAGE_KEY, value ? 'true' : 'false');
  } catch {
    // Nothing to do and nothing worth failing over.
  }
}

export function HabitTrackerView({
  container,
  view,
  onOpen,
  presentation = 'full',
}: HabitTrackerViewProps): ReactNode {
  const [weekOffset, setWeekOffset] = useState(0);
  // The day the Day screen shows; `null` is today (each habit in its own timezone).
  const [viewDay, setViewDay] = useState<string | null>(null);
  const [todayOnlyChoice, setTodayOnlyChoice] = useState<boolean | null>(() =>
    readStoredTodayOnly(browserStorage()),
  );
  const todayOnly = presentation === 'today' || (todayOnlyChoice ?? true);
  const [screen, setScreen] = useState<'checkins' | 'insights' | 'month'>('checkins');
  const [monthOffset, setMonthOffset] = useState(0);
  const chooseTodayOnly = useCallback((value: boolean) => {
    setScreen('checkins');
    setTodayOnlyChoice(value);
    storeTodayOnly(browserStorage(), value);
  }, []);
  const [, refreshClock] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => {
      refreshClock((value) => value + 1);
    }, 60_000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  const window = weekWindow(weekOffset);
  const [showSetup, setShowSetup] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [widgets, setWidgets] = useState<readonly HabitWidgetConfig[]>(view?.habitWidgets ?? []);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [widgetError, setWidgetError] = useState<string | null>(null);
  const [widgetsPending, setWidgetsPending] = useState(false);
  // Stable identity prevents unrelated input edits from reloading every habit.
  const ids = useMemo(() => container.children.map((item) => item.id), [container.children]);
  // Across UTC-12 to UTC+14, a habit's today can be two dates away, and its yesterday three.
  const state = useHabits(ids, shiftedDay(window.from, -3), shiftedDay(window.to, 2));
  // The Month screen reads its own range; nothing is fetched for it until it is open.
  const month = monthWindow(monthOffset);
  const monthState = useHabits(
    screen === 'month' ? ids : NO_IDS,
    shiftedDay(month.from, -3),
    shiftedDay(month.to, 2),
  );
  const localDaySignature = ids
    .map((id) => `${id}:${todayInTimezone(state.trackers.get(id)?.timezone ?? 'UTC')}`)
    .join('|');
  const previousLocalDaySignature = useRef(localDaySignature);
  const observedLocalDays = useRef(false);
  useEffect(() => {
    if (!observedLocalDays.current) {
      if (state.status === 'loading' && state.trackers.size === 0) return;
      observedLocalDays.current = true;
      previousLocalDaySignature.current = localDaySignature;
      return;
    }
    if (previousLocalDaySignature.current !== localDaySignature) {
      previousLocalDaySignature.current = localDaySignature;
      state.reload();
    }
  }, [localDaySignature, state]);
  const client = useApiClient();
  const workspace = useWorkspace();
  const undo = useUndo();
  const createdHabitId = useRef<string | null>(null);
  const refetchHabitEverywhere = useCallback(
    (habitId: string) => {
      return state.refetchHabit(habitId);
    },
    [state],
  );
  const saveCheckInAndRefresh = useCallback(
    async (
      habitId: string,
      day: string,
      completed: boolean,
      quantity: number | null,
    ): Promise<string | null> => {
      const refusal = await state.saveCheckIn(habitId, day, completed, quantity);
      if (refusal === null) await refetchHabitEverywhere(habitId);
      return refusal;
    },
    [state, refetchHabitEverywhere],
  );
  const undoCheckInAndRefresh = useCallback(
    async (habitId: string, day: string): Promise<string | null> => {
      const refusal = await state.undoCheckIn(habitId, day);
      if (refusal === null) await refetchHabitEverywhere(habitId);
      return refusal;
    },
    [state, refetchHabitEverywhere],
  );
  const habits = container.children.flatMap((item) => {
    const tracker = state.trackers.get(item.id);
    if (!showArchived && tracker?.status === 'archived') return [];
    return tracker === undefined ? [] : [{ ...item, tracker }];
  });
  const calendarToday = dateText(new Date());
  const activeHabits = habits.filter((item) => item.tracker.status === 'active');
  const dayOf = (item: { readonly tracker: HabitTracker }): string =>
    viewDay ?? todayInTimezone(item.tracker.timezone);
  const dueToday = activeHabits.filter((item) => habitScheduled(item.tracker, dayOf(item)));
  const dayDone = dueToday.filter((item) => habitDone(item.tracker, dayOf(item))).length;
  const displayed = presentation === 'today' ? dueToday : habits;
  const missedYesterday =
    viewDay === null
      ? activeHabits.filter((item) => missedYesterdayOf(item.tracker) !== null).length
      : 0;
  const goToDay = (day: string | null): void => {
    setViewDay(day);
    setWeekOffset(day === null ? 0 : weekOffsetFor(day));
  };
  const openMonthDay = (day: string): void => {
    chooseTodayOnly(true);
    goToDay(day >= calendarToday ? null : day);
  };
  const quickAdd = async (title: string, weekdaysOnly: boolean): Promise<string | null> => {
    try {
      const created = await client.execute(
        items.createItem(workspace.workspaceId, {
          type: 'note',
          title,
          parentId: container.itemId,
        }),
      );
      const refusal = await state.saveHabit(created.id, {
        frequency: weekdaysOnly ? 'weekly' : 'daily',
        weekdays: weekdaysOnly ? [1, 2, 3, 4, 5] : [],
        timezone: localTimeZone(),
        startDate: dateText(new Date()),
        target: 1,
        unit: 'times',
        reminderTime: null,
      });
      const remove = (): Promise<undefined> =>
        client.execute(items.deleteItem(workspace.workspaceId, created.id));
      if (refusal !== null) {
        // Never leave a plain note behind that the tracker cannot show.
        await remove().catch(() => undefined);
        return refusal;
      }
      await container.reload();
      undo.push(`Added ${title} (${weekdaysOnly ? 'weekdays' : 'every day'})`, async () => {
        await remove();
        await container.reload();
      });
      return null;
    } catch (reason) {
      return reason instanceof Error ? reason.message : 'The habit could not be created.';
    }
  };
  const shownHabitIds =
    screen === 'checkins' && (state.status === 'ready' || state.status === 'partial')
      ? habits.map((item) => item.id)
      : [];

  const renderHabitDay = (habitId: string, day: string, tracker: HabitTracker): ReactNode => (
    <table className="block w-full border-collapse @lg:table" aria-label="Edit historical check-in">
      <tbody className="block @lg:table-row-group">
        <HabitRow
          key={`${habitId}:${day}`}
          itemId={habitId}
          title={habits.find((item) => item.id === habitId)?.title ?? 'Untitled habit'}
          days={[day]}
          tracker={tracker}
          onOpen={onOpen}
          onSave={saveCheckInAndRefresh}
          onUndo={undoCheckInAndRefresh}
          onEdit={() => {
            setEditingId(habitId);
          }}
          onStatus={state.setStatus}
        />
      </tbody>
    </table>
  );

  return (
    <section
      className="@container flex min-w-0 flex-col gap-6"
      aria-labelledby="habit-tracker-title"
    >
      {presentation === 'today' ? (
        <Text id="habit-tracker-title" variant="bodySmall" tone="muted" role="status">
          {dayDone} of {dueToday.length} done today
        </Text>
      ) : (
        <HabitTrackerHeader
          screen={screen}
          todayOnly={todayOnly}
          dayTitle={
            viewDay === null
              ? 'Today'
              : viewDay === shiftedDay(calendarToday, -1)
                ? 'Yesterday'
                : spokenDayName(viewDay)
          }
          dayDone={dayDone}
          dayTotal={dueToday.length}
          viewingEarlierDay={viewDay !== null}
          nextDayDisabled={viewDay === null}
          missedYesterday={missedYesterday}
          weekOffset={weekOffset}
          windowFrom={window.from}
          windowTo={window.to}
          showSetup={showSetup}
          showArchived={showArchived}
          onToday={() => {
            chooseTodayOnly(true);
            goToDay(null);
          }}
          onShiftDay={(delta) => {
            const next = shiftedDay(viewDay ?? calendarToday, delta);
            goToDay(next >= calendarToday ? null : next);
          }}
          onReviewYesterday={() => {
            goToDay(shiftedDay(calendarToday, -1));
          }}
          onWeek={() => {
            chooseTodayOnly(false);
          }}
          onMonth={() => {
            setScreen('month');
          }}
          onInsights={() => {
            setScreen('insights');
          }}
          onToggleSetup={() => {
            setShowSetup((value) => !value);
          }}
          onToggleArchived={() => {
            setShowArchived((value) => !value);
          }}
          onShiftWeek={(delta) => {
            setWeekOffset((value) => value + delta);
          }}
          onThisWeek={() => {
            setWeekOffset(0);
          }}
        />
      )}
      <ShownItems ids={shownHabitIds} />
      {showSetup ? (
        <HabitSetup
          onCreate={async (title, settings) => {
            try {
              const created =
                createdHabitId.current === null
                  ? await client.execute(
                      items.createItem(workspace.workspaceId, {
                        type: 'note',
                        title,
                        parentId: container.itemId,
                      }),
                    )
                  : { id: createdHabitId.current };
              createdHabitId.current = created.id;
              const refusal = await state.saveHabit(created.id, settings);
              await container.reload();
              if (refusal === null) {
                createdHabitId.current = null;
                setShowSetup(false);
              }
              return refusal;
            } catch (reason) {
              return reason instanceof Error ? reason.message : 'The habit could not be created.';
            }
          }}
        />
      ) : null}
      {editingId !== null && state.trackers.get(editingId) !== undefined ? (
        <HabitSetup
          key={editingId}
          onCancel={() => {
            setEditingId(null);
          }}
          initial={state.trackers.get(editingId)}
          initialTitle={container.children.find((item) => item.id === editingId)?.title ?? ''}
          submitLabel="Save changes"
          onCreate={async (title, settings) => {
            // Rename first: a refused rename then saves nothing, and a refused schedule says so.
            const renameRefusal = await client
              .execute(items.renameItem(workspace.workspaceId, editingId, title))
              .then(() => null as string | null)
              .catch((reason: unknown) =>
                reason instanceof Error ? reason.message : 'The habit name could not be saved.',
              );
            if (renameRefusal !== null) return renameRefusal;
            const refusal = await state.saveHabit(editingId, settings);
            await container.reload();
            if (refusal !== null) return `The name was saved but the schedule was not: ${refusal}`;
            setEditingId(null);
            return null;
          }}
        />
      ) : null}
      {state.status === 'loading' && state.trackers.size === 0 ? (
        <LoadingPanel label="habits" />
      ) : null}
      {state.status === 'error' ? (
        <ErrorPanel
          title="Habits could not be loaded"
          detail={state.error ?? 'Try again.'}
          action={<Button onClick={state.reload}>Retry</Button>}
        />
      ) : null}
      {container.children.length === 0 && state.status !== 'loading' ? (
        <EmptyPanel
          title="No habits yet"
          detail="Add a habit to begin your week."
          action={
            <Button
              onClick={() => {
                setShowSetup(true);
              }}
            >
              Add a habit
            </Button>
          }
        />
      ) : null}
      {container.truncated ? (
        <PartialNotice pending="Some habits have not been loaded. These totals cover the displayed habits only." />
      ) : null}
      {state.status === 'partial' ? (
        <div className="flex flex-wrap items-center gap-3">
          <PartialNotice pending={state.error ?? 'Some habits are unavailable.'} />
          <Button variant="secondary" onClick={state.reload}>
            Reload habits
          </Button>
        </div>
      ) : null}
      {presentation === 'full' && screen === 'checkins' && todayOnly && viewDay === null ? (
        <HabitCatchUp
          habits={activeHabits}
          onSave={saveCheckInAndRefresh}
          onUndo={undoCheckInAndRefresh}
        />
      ) : null}
      {habits.length === 0 && container.children.length > 0 && state.status !== 'error' ? (
        <EmptyPanel
          title="No configured habits"
          detail="Configure a habit to see it in this tracker."
          action={
            <Button
              onClick={() => {
                setShowSetup(true);
              }}
            >
              Add a habit
            </Button>
          }
        />
      ) : habits.length > 0 && screen === 'checkins' ? (
        <ScrollRegion
          aria-label={todayOnly ? 'Today habit check-ins' : 'Weekly habit check-ins'}
          className={cn('min-w-0 max-w-full overflow-x-auto', focusRing)}
        >
          <table
            className="block w-full border-collapse @lg:table"
            aria-label={todayOnly ? 'Today habit check-ins' : 'Weekly habit check-ins'}
          >
            <thead
              className={todayOnly ? 'sr-only' : 'block bg-view-header @lg:table-header-group'}
            >
              <tr className={todayOnly ? '' : 'grid grid-cols-7 @lg:table-row'}>
                <th scope="col" className="p-2 text-left @max-lg:sr-only">
                  <Text variant="caption">Habit</Text>
                </th>
                {(todayOnly ? [viewDay ?? dateText(new Date())] : window.days).map((day, index) => (
                  <th
                    key={day}
                    scope="col"
                    className={cn(
                      'p-2 text-center',
                      day === dateText(new Date()) &&
                        (!todayOnly || viewDay === null) &&
                        'rounded-t-md bg-view-selected text-accent-text',
                    )}
                  >
                    <Text variant="caption">
                      {todayOnly
                        ? viewDay === null
                          ? 'Today'
                          : spokenDayName(viewDay)
                        : WEEKDAYS[index]?.slice(0, 3)}
                      <br />
                      {todayOnly ? '' : day.slice(8)}
                    </Text>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="block @lg:table-row-group">
              {displayed.map((item) => (
                <HabitRow
                  key={item.id}
                  itemId={item.id}
                  title={item.title}
                  sourceTitle={item.sourceTitle}
                  days={todayOnly ? [dayOf(item)] : window.days}
                  tracker={item.tracker}
                  onOpen={onOpen}
                  onSave={saveCheckInAndRefresh}
                  onUndo={undoCheckInAndRefresh}
                  onEdit={() => {
                    setEditingId(item.id);
                  }}
                  onStatus={state.setStatus}
                  streak={weekOffset === 0 ? 'week' : 'streak'}
                />
              ))}
            </tbody>
          </table>
        </ScrollRegion>
      ) : null}
      {screen === 'month' && container.children.length > 0 ? (
        monthState.status === 'loading' && monthState.trackers.size === 0 ? (
          <LoadingPanel label="month" />
        ) : monthState.status === 'error' ? (
          <ErrorPanel
            title="The month could not be loaded"
            detail={monthState.error ?? 'Try again.'}
            action={<Button onClick={monthState.reload}>Retry</Button>}
          />
        ) : (
          <HabitMonth
            offset={monthOffset}
            today={calendarToday}
            trackers={activeHabits.flatMap((item) => {
              const tracker = monthState.trackers.get(item.id);
              return tracker?.status === 'active' ? [tracker] : [];
            })}
            onShift={(delta) => {
              setMonthOffset((value) => (delta === 'now' ? 0 : value + delta));
            }}
            onOpenDay={openMonthDay}
          />
        )
      ) : null}
      {presentation === 'full' && screen === 'checkins' && state.status !== 'loading' ? (
        <HabitQuickAdd onAdd={quickAdd} />
      ) : null}
      <Text variant="bodySmall" tone="muted" className="sr-only">
        Progress is calculated from saved check-ins. Select a habit name to open its details.
      </Text>
      {presentation === 'today' && habits.length > 0 && dueToday.length === 0 ? (
        <Text variant="body" tone="muted">
          No habits scheduled today.
        </Text>
      ) : null}
      {habits.length > 0 && screen === 'insights' ? (
        <>
          <HabitInsights
            habits={habits}
            renderDay={(item, day, tracker) => renderHabitDay(item.id, day, tracker)}
          />
          {view !== undefined && container.setViews !== undefined ? (
            <details>
              <summary
                className={cn(
                  'flex min-h-6 cursor-pointer items-center rounded-md py-2 text-sm font-medium any-pointer-coarse:min-h-(--control-lg)',
                  focusRing,
                )}
              >
                Custom charts{widgets.length > 0 ? ` (${String(widgets.length)})` : ''}
              </summary>
              <fieldset disabled={widgetsPending} className="mt-3">
                <HabitChartWidgets
                  widgets={widgets}
                  trackers={state.trackers}
                  availableHabits={habits}
                  renderDay={renderHabitDay}
                  onChange={(next) => {
                    const previous = widgets;
                    setWidgetError(null);
                    const saved = container.views?.views.map((candidate) =>
                      candidate.id === view.id
                        ? { ...candidate, habitWidgets: [...next] }
                        : candidate,
                    );
                    if (saved === undefined) {
                      setWidgetError(
                        'Chart settings are unavailable. Reload this view and try again.',
                      );
                      return;
                    }
                    setWidgets(next);
                    setWidgetsPending(true);
                    void container.setViews?.(saved).then((refusal) => {
                      if (refusal !== null) {
                        setWidgets(previous);
                        setWidgetError(refusal);
                      }
                      setWidgetsPending(false);
                    });
                  }}
                />
              </fieldset>
            </details>
          ) : null}
        </>
      ) : null}
      {widgetError ? (
        <Text variant="note" role="alert">
          {widgetError}
        </Text>
      ) : null}
      {widgetsPending ? (
        <Text variant="caption" tone="muted">
          Saving widgets
        </Text>
      ) : null}
    </section>
  );
}
