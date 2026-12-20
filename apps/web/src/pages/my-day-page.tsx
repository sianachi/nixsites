import { useAiConfigured } from '@nix/web-platform/api/use-ai-configured';
import { useWorkspaceDay, DayReadsContext } from '../productivity/day-reads';
import { Button, Icon, Menu, Text, focusRing, useUndo } from '@nix/ui';
import { Plus } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { paneScroller } from '@nix/web-foundation/layout/regions';
import { useDocumentTitle } from '@nix/web-foundation/lib/use-document-title';
import { LoadingPanel, ErrorPanel } from '@nix/web-foundation/components/states/status-panels';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { WorkspaceHabits } from '../productivity/workspace-habits';
import { DayTasks } from '../productivity/day-tasks';
import { DaySchedule } from '../productivity/day-schedule';
import { DayCapture } from '../productivity/day-capture';
import { DayFocus } from '../productivity/day-focus';
import { DayBookmarks, DayRecent } from '../productivity/day-shortcuts';
import { DayAssigned, DayDueWeek, DayOverdue } from '../productivity/day-task-lists';
import { DayFreeTime, DayNextMeeting, DayWeek } from '../productivity/day-calendar-widgets';
import {
  DayComments,
  DayMessages,
  DayNotifications,
  DayReminders,
} from '../productivity/day-inbox-widgets';
import {
  DayAskPet,
  DayPetActivity,
  DayPetApprovals,
  DayPetSpend,
} from '../productivity/day-pet-widgets';
import {
  DayAutomations,
  DayCountdown,
  DayHabitStreaks,
  DayRecentFiles,
  DaySavedView,
} from '../productivity/day-more-widgets';
import {
  DEFAULT_WIDGET_SIZE,
  WIDGET_CATALOG,
  WIDGET_NAMES,
  useMyDayWidgets,
  type DayWidget,
  type DayWidgetConfig,
  type DayWidgetSize,
} from '../productivity/use-my-day-widgets';

import { DayWidgetFrame, type WidgetDrop } from '../productivity/day-widget-frame';

/** Moves only this widget, so an Undo leaves later edits to other widgets intact. */
function place(
  widgets: DayWidget[],
  widget: DayWidget,
  before: DayWidget | undefined,
): DayWidget[] {
  const remaining = widgets.filter((id) => id !== widget);
  const index = before === undefined ? -1 : remaining.indexOf(before);
  remaining.splice(index < 0 ? remaining.length : index, 0, widget);
  return remaining;
}

export function MyDayPage(): ReactNode {
  const { workspaceId, workspace } = useWorkspace();
  useDocumentTitle('My Day', workspace.name);
  const { now, reads } = useWorkspaceDay(workspaceId);
  return (
    <div className={`${paneScroller} flex min-w-0 flex-col gap-6 p-3 sm:p-6`}>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <Text as="h1" variant="h2">
            My Day
          </Text>
          <Text variant="body" tone="muted">
            {new Intl.DateTimeFormat(undefined, {
              weekday: 'long',
              day: 'numeric',
              month: 'long',
            }).format(now)}
          </Text>
        </div>
        <Text variant="note" tone="muted">
          Your widgets, saved to your account
        </Text>
      </header>
      <Text as="h2" variant="h6" className="sr-only">
        Widgets
      </Text>
      <DayReadsContext value={reads}>
        <DayDashboard key={workspaceId} day={reads.day} />
      </DayReadsContext>
    </div>
  );
}

const AI_WIDGETS: readonly DayWidget[] = ['pet-approvals', 'pet-activity', 'ask-pet', 'pet-spend'];

function DayDashboard({ day }: { readonly day: string }): ReactNode {
  const saved = useMyDayWidgets();
  // Saved AI widgets stay in the person's layout; they are only skipped while AI is not configured.
  const aiConfigured = useAiConfigured();
  const offered = (id: DayWidget): boolean => aiConfigured || !AI_WIDGETS.includes(id);
  const layout = { ...saved, widgets: saved.widgets.filter(offered) };
  const catalog = WIDGET_CATALOG.filter(offered);
  const undo = useUndo();
  const [dragging, setDragging] = useState<DayWidget | null>(null);
  const [target, setTarget] = useState<WidgetDrop | null>(null);
  const addControl = useRef<HTMLDivElement>(null);
  const headings = useRef(new Map<DayWidget, HTMLElement>());

  function focusWidget(widget: DayWidget | null): void {
    requestAnimationFrame(() => {
      if (widget === null) addControl.current?.querySelector('button')?.focus();
      else headings.current.get(widget)?.focus();
    });
  }

  async function change(widget: DayWidget, action: 'add' | 'remove'): Promise<void> {
    const index = layout.widgets.indexOf(widget);
    const previousNext = layout.widgets[index + 1];
    const saved = await layout.save((current) =>
      action === 'remove'
        ? current.filter((id) => id !== widget)
        : current.includes(widget)
          ? current
          : [...current, widget],
    );
    if (!saved) return;
    focusWidget(action === 'remove' ? null : widget);
    undo.push(
      `${action === 'add' ? 'Added' : 'Removed'} ${WIDGET_NAMES[widget]} widget`,
      async () => {
        const reverted = await layout.save((current) =>
          action === 'add'
            ? current.filter((id) => id !== widget)
            : place(current, widget, previousNext),
        );
        if (reverted) focusWidget(action === 'add' ? null : widget);
      },
    );
  }

  async function moveWidget(widget: DayWidget, before: DayWidget | undefined): Promise<void> {
    const index = layout.widgets.indexOf(widget);
    const previousNext = layout.widgets[index + 1];
    if (index < 0 || before === widget || before === previousNext) return;
    const saved = await layout.save((current) => place(current, widget, before));
    if (!saved) return;
    focusWidget(widget);
    undo.push(`Moved ${WIDGET_NAMES[widget]} widget`, async () => {
      const reverted = await layout.save((current) =>
        current.includes(widget) ? place(current, widget, previousNext) : current,
      );
      if (reverted) focusWidget(widget);
    });
  }

  async function resizeWidget(widget: DayWidget, size: DayWidgetSize): Promise<void> {
    const previous = layout.sizes[widget] ?? DEFAULT_WIDGET_SIZE;
    if (previous.columns === size.columns && previous.height === size.height) return;
    const saved = await layout.saveSizes((current) => ({ ...current, [widget]: size }));
    if (!saved) return;
    undo.push(`Resized ${WIDGET_NAMES[widget]} widget`, async () => {
      await layout.saveSizes((current) => ({ ...current, [widget]: previous }));
    });
  }

  if (layout.status === 'loading') return <LoadingPanel label="your widgets" />;
  if (layout.status === 'error')
    return (
      <ErrorPanel
        title="My Day could not be loaded"
        detail={layout.error ?? 'Try again.'}
        action={<Button onClick={layout.reload}>Retry</Button>}
      />
    );

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-end gap-3">
        {layout.saving ? (
          <Text role="status" variant="note">
            Saving layout…
          </Text>
        ) : null}
        <div ref={addControl}>
          <Menu
            label="Add a widget"
            items={catalog
              .filter((id) => !layout.widgets.includes(id))
              .map((id) => ({
                kind: 'action',
                label: WIDGET_NAMES[id],
                onSelect: () => {
                  void change(id, 'add');
                },
              }))}
          >
            {(trigger) => (
              <Button
                {...trigger}
                variant="secondary"
                disabled={layout.saving || layout.widgets.length === catalog.length}
              >
                <Icon icon={Plus} size="sm" />
                Add widget
              </Button>
            )}
          </Menu>
        </div>
      </div>
      {layout.error === null ? null : (
        <Text variant="note" role="alert">
          {layout.error}
        </Text>
      )}
      {layout.widgets.length === 0 ? (
        <Text variant="body">Add a widget to start your day.</Text>
      ) : null}
      <div className="grid min-w-0 items-start gap-6 xl:grid-cols-2">
        {layout.widgets.map((widget, index) => (
          <DayWidgetFrame
            key={widget}
            widget={widget}
            size={layout.sizes[widget] ?? DEFAULT_WIDGET_SIZE}
            first={index === 0}
            last={index === layout.widgets.length - 1}
            saving={layout.saving}
            dragging={dragging}
            target={target}
            headingRef={(node) => {
              if (node) headings.current.set(widget, node);
              else headings.current.delete(widget);
            }}
            onMove={(direction) => {
              void moveWidget(
                widget,
                direction === 'up' ? layout.widgets[index - 1] : layout.widgets[index + 2],
              );
            }}
            onRemove={() => {
              void change(widget, 'remove');
            }}
            onResize={(size) => {
              void resizeWidget(widget, size);
            }}
            onDrag={setDragging}
            onTarget={setTarget}
            onDrop={(destination) => {
              if (dragging === null) return;
              const remaining = layout.widgets.filter((id) => id !== dragging);
              const before =
                destination.edge === 'before'
                  ? destination.widget
                  : remaining[remaining.indexOf(destination.widget) + 1];
              void moveWidget(dragging, before);
            }}
          >
            <WidgetContent
              widget={widget}
              day={day}
              config={layout.config}
              saveConfig={layout.saveConfig}
            />
          </DayWidgetFrame>
        ))}
      </div>
    </div>
  );
}

function WidgetContent({
  widget,
  day,
  config,
  saveConfig,
}: {
  readonly widget: DayWidget;
  readonly day: string;
  readonly config: DayWidgetConfig;
  readonly saveConfig: (change: (config: DayWidgetConfig) => DayWidgetConfig) => Promise<boolean>;
}): ReactNode {
  const { workspaceId, workspace } = useWorkspace();
  const home = `/w/${workspaceId}`;
  const link = `mt-3 inline-flex min-h-(--control-lg) items-center text-accent-text underline ${focusRing}`;
  switch (widget) {
    case 'tasks':
      return <DayTasks />;
    case 'upcoming':
      return <DayTasks upcoming />;
    case 'capture':
      return <DayCapture />;
    case 'focus':
      return <DayFocus />;
    case 'bookmarks':
      return <DayBookmarks />;
    case 'recent':
      return <DayRecent />;
    case 'next-meeting':
      return <DayNextMeeting />;
    case 'free-time':
      return <DayFreeTime />;
    case 'week':
      return <DayWeek />;
    case 'overdue':
      return <DayOverdue />;
    case 'assigned':
      return <DayAssigned />;
    case 'due-week':
      return <DayDueWeek />;
    case 'reminders':
      return <DayReminders />;
    case 'habit-streaks':
      return <DayHabitStreaks />;
    case 'messages':
      return <DayMessages />;
    case 'comments':
      return <DayComments />;
    case 'notifications':
      return <DayNotifications />;
    case 'pet-approvals':
      return <DayPetApprovals />;
    case 'pet-activity':
      return <DayPetActivity />;
    case 'ask-pet':
      return <DayAskPet />;
    case 'pet-spend':
      return <DayPetSpend />;
    case 'automations':
      return <DayAutomations />;
    case 'recent-files':
      return <DayRecentFiles />;
    case 'saved-view':
      return <DaySavedView config={config} saveConfig={saveConfig} />;
    case 'countdown':
      return <DayCountdown config={config} saveConfig={saveConfig} />;
    case 'habits':
      return (
        <>
          <WorkspaceHabits today />
          <Link className={link} to={`${home}/habits`}>
            Open Habits
          </Link>
        </>
      );
    case 'schedule':
      return (
        <>
          <DaySchedule day={day} />
          <Link className={link} to={`${home}/calendar?grain=day&on=${day}`}>
            Open Calendar
          </Link>
        </>
      );
    case 'daily-note':
      return (
        <div className="flex flex-col gap-3">
          <Text variant="body" tone="muted">
            {workspace.canUseDailyNotes
              ? 'Capture your plan, notes and reflections for today.'
              : 'Daily notes are available in your personal workspace.'}
          </Text>
          <Link
            className={link}
            to={workspace.canUseDailyNotes ? `${home}/daily` : `${home}/workspaces`}
          >
            {workspace.canUseDailyNotes ? "Open today's note" : 'Choose a workspace'}
          </Link>
        </div>
      );
    default: {
      const exhaustive: never = widget;
      return exhaustive;
    }
  }
}
