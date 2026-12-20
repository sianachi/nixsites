import type { ReactNode } from 'react';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { dateText, shiftedDay } from '@nix/web-views/habit-tracker/habit-days';
import { DayData, DayRows, queryRows, weekOf, type DayQuery } from './day-widget-parts';

function TaskList({
  label,
  empty,
  query,
}: {
  readonly label: string;
  readonly empty: string;
  readonly query: (day: string) => DayQuery;
}): ReactNode {
  const { workspaceId } = useWorkspace();
  return (
    <DayData
      followsTasks
      label={label}
      load={(client, signal) => queryRows(client, workspaceId, query(dateText(new Date())), signal)}
    >
      {(rows) => <DayRows rows={rows} empty={empty} />}
    </DayData>
  );
}

export function DayOverdue(): ReactNode {
  return (
    <TaskList
      label="Overdue tasks"
      empty="Nothing is overdue."
      query={(today) => ({ preset: 'overdue', today, limit: 50, sort: { property: 'due_date' } })}
    />
  );
}

export function DayAssigned(): ReactNode {
  return (
    <TaskList
      label="Assigned tasks"
      empty="Nothing is assigned to you."
      query={(today) => ({ preset: 'assigned-to-me', today, limit: 50 })}
    />
  );
}

export function dueThisWeek(today: string): DayQuery {
  return {
    today,
    limit: 50,
    sort: { property: 'due_date' },
    filters: [
      { property: '$done', operator: 'equals', value: 'false' },
      { property: 'due_date', operator: 'on-or-after', value: today },
      { property: 'due_date', operator: 'before', value: shiftedDay(weekOf(today)[6] ?? today, 1) },
    ],
  };
}

export function DayDueWeek(): ReactNode {
  return (
    <TaskList label="Due this week" empty="Nothing else is due this week." query={dueThisWeek} />
  );
}
