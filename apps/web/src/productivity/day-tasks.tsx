import { useDayReads } from './day-reads';
import { structure, type WorkspaceQueryResults } from '@nix/api-client';
import { Button, Checkbox, Text, useUndo } from '@nix/ui';
import { useState, type ReactNode } from 'react';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useHiddenItems } from '@nix/web-collections/items/use-hidden-items';
import {
  LoadingPanel,
  ErrorPanel,
  PartialNotice,
} from '@nix/web-foundation/components/states/status-panels';
import { useOpenItem } from '../tabs/use-open-item';
import { useProductivityItems } from './use-productivity-items';

type Task = WorkspaceQueryResults['results'][number];

export function DayTasks({ upcoming = false }: { readonly upcoming?: boolean }): ReactNode {
  const client = useApiClient();
  const shared = useDayReads();
  const state = useProductivityItems(upcoming ? 'upcoming' : 'tasks');
  const { openPreview } = useOpenItem();
  const { hiddenSet } = useHiddenItems();
  const undo = useUndo();
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [writeError, setWriteError] = useState<string | null>(null);

  async function complete(task: Task): Promise<void> {
    setWriteError(null);
    setPending((ids) => new Set(ids).add(task.id));
    try {
      await client.execute(structure.setItemProperties(task.id, { completion: true }));
      undo.push(`Completed ${task.title ?? 'Untitled task'}`, async () => {
        try {
          await client.execute(
            structure.setItemProperties(task.id, {
              completion: task.properties.completion ?? null,
            }),
          );
          await shared.tasksChanged(task.id, upcoming ? 'upcoming' : 'tasks');
        } catch (reason) {
          setWriteError(
            reason instanceof Error ? reason.message : 'Completion could not be undone.',
          );
          throw reason;
        }
      });
      await shared.tasksChanged(task.id, upcoming ? 'upcoming' : 'tasks');
    } catch (reason) {
      setWriteError(reason instanceof Error ? reason.message : 'This task could not be completed.');
    } finally {
      setPending((ids) => {
        const next = new Set(ids);
        next.delete(task.id);
        return next;
      });
    }
  }

  if (state.results === null && state.error === null) return <LoadingPanel label="tasks" />;
  const tasks = (state.results?.results ?? []).filter((task) => !hiddenSet.has(task.id));
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {state.error === null ? null : (
        <ErrorPanel
          title="Tasks could not be loaded"
          detail={state.error}
          action={
            <Button
              onClick={() => {
                void state.reload();
              }}
            >
              Retry
            </Button>
          }
        />
      )}
      {writeError === null ? null : (
        <Text variant="note" role="alert">
          {writeError}
        </Text>
      )}
      {state.results?.truncated ? (
        <PartialNotice pending="Showing the first 500 tasks. Some tasks are not shown." />
      ) : null}
      {state.results !== null && tasks.length === 0 ? (
        <Text variant="body" tone="muted">
          {upcoming ? 'No tasks due in the next seven days.' : 'No tasks due today or overdue.'}
        </Text>
      ) : null}
      <ul className="divide-y divide-divider">
        {tasks.map((task) => (
          <li key={task.id} className="flex min-w-0 items-start gap-2 py-2">
            <Checkbox
              aria-label={`Complete ${task.title ?? 'Untitled task'}`}
              checked={pending.has(task.id)}
              disabled={pending.has(task.id)}
              onChange={() => {
                void complete(task);
              }}
            />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <Button
                variant="ghost"
                className="max-w-full justify-start whitespace-normal text-left"
                onClick={() => {
                  openPreview(task.id);
                }}
              >
                {task.title ?? 'Untitled task'}
              </Button>
              <Text variant="caption" tone="muted">
                {task.containerTitle ?? 'Workspace root'}
                {typeof task.properties.due_date === 'string'
                  ? ` · ${task.properties.due_date.slice(0, 10)}`
                  : ''}
              </Text>
              {pending.has(task.id) ? (
                <Text role="status" variant="caption">
                  Saving…
                </Text>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
