import {
  Button,
  Dialog,
  Icon,
  Input,
  Select,
  Text,
  Textarea,
  cn,
  focusRing,
  useUndo,
} from '@nix/ui';
import { CalendarDays, GripVertical, Plus } from 'lucide-react';
import { DateTime } from 'luxon';
import { useState, type ReactNode } from 'react';
import { stages, task, useWorkspace, type Stage, type Task } from './workspace';
import { Initial } from './team';

export function TaskEditor({ item }: { item: Task }): ReactNode {
  const { act, inspect, space } = useWorkspace();
  const [draft, setDraft] = useState(item);
  const owners = Array.from(
    new Set(['You', 'Maya', ...space.tasks.flatMap((t) => (t.owner ? [t.owner] : []))]),
  );
  function close(): void {
    inspect(null);
  }
  return (
    <Dialog open title="Task details" onClose={close}>
      <form
        className="grid gap-4 p-4"
        onSubmit={(event) => {
          event.preventDefault();
          const title = draft.title.trim();
          const value = { ...draft, title };
          if (!value.owner) delete value.owner;
          if (!title || !draft.due) return;
          const replace = (value: Task) => (s: typeof space) => ({
            tasks: s.tasks.map((t) => (t.id === item.id ? value : t)),
          });
          act(`Updated “${title}”`, replace(value), replace(item));
          close();
        }}
      >
        <label htmlFor="work-title" className="grid gap-1 font-semibold">
          Task name
          <Input
            id="work-title"
            maxLength={140}
            required
            value={draft.title}
            onChange={(e) => {
              setDraft({ ...draft, title: e.target.value });
            }}
          />
        </label>
        <label htmlFor="work-context" className="grid gap-1">
          Notes
          <Textarea
            id="work-context"
            rows={3}
            placeholder="Add details…"
            value={draft.details ?? ''}
            maxLength={1500}
            onChange={(e) => {
              setDraft({ ...draft, details: e.target.value });
            }}
          />
        </label>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label htmlFor="work-owner" className="grid gap-1">
            Owner
            <Select
              id="work-owner"
              value={draft.owner ?? ''}
              onChange={(e) => {
                setDraft({ ...draft, owner: e.target.value });
              }}
            >
              <option value="">Unassigned</option>
              {owners.map((o) => (
                <option key={o}>{o}</option>
              ))}
            </Select>
          </label>
          <label htmlFor="work-status" className="grid gap-1">
            Status
            <Select
              id="work-status"
              value={draft.stage}
              onChange={(e) => {
                setDraft({
                  ...draft,
                  stage: stages.find((s) => s === e.target.value) ?? draft.stage,
                });
              }}
            >
              {stages.map((stage) => (
                <option key={stage}>{stage}</option>
              ))}
            </Select>
          </label>
        </div>
        <label htmlFor="work-due" className="grid gap-1">
          Due date
          <Input
            type="date"
            id="work-due"
            value={draft.due}
            required
            onChange={(e) => {
              setDraft({ ...draft, due: e.target.value });
            }}
          />
        </label>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" disabled={!draft.title.trim() || !draft.due}>
            Save task
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
function TaskTitle({ item }: { item: Task }): ReactNode {
  const { inspect } = useWorkspace();
  return (
    <button
      type="button"
      className={cn(
        focusRing,
        'min-h-(--control-lg) min-w-0 cursor-pointer rounded-md text-left text-sm font-bold wrap-anywhere hover:text-accent-text hover:underline active:opacity-75',
        item.stage === 'Done' && 'text-muted line-through',
      )}
      onClick={() => {
        inspect(item.id);
      }}
    >
      {item.title}
    </button>
  );
}

const colours: Record<Stage, string> = {
  Backlog: 'bg-muted',
  'In progress': 'bg-accent-fill',
  Done: 'bg-series-3',
};
function Status({ item }: { item: Task }): ReactNode {
  const { updateTask } = useWorkspace();
  return (
    <Select
      aria-label={`Status for ${item.title}`}
      controlClassName="min-h-(--control-lg)"
      value={item.stage}
      onChange={(e) => {
        const stage = stages.find((s) => s === e.target.value);
        if (stage) updateTask(item, { stage });
      }}
    >
      {stages.map((stage) => (
        <option key={stage}>{stage}</option>
      ))}
    </Select>
  );
}
function Deadline({ item }: { item: Task }): ReactNode {
  const { updateTask } = useWorkspace();
  return (
    <Input
      type="date"
      className="min-h-(--control-lg) min-w-0"
      aria-label={`Deadline for ${item.title}`}
      value={item.due}
      onChange={(e) => {
        if (e.target.value) updateTask(item, { due: e.target.value });
      }}
    />
  );
}

function DropZone({
  target,
  children,
}: {
  target: { stage: Stage } | { due: string };
  children: ReactNode;
}): ReactNode {
  const { space, updateTask } = useWorkspace();
  const [over, setOver] = useState(false);
  return (
    <div
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes('application/x-nix-home-task')) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!(
          event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)
        ))
          setOver(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        const id = event.dataTransfer.getData('application/x-nix-home-task');
        const item = space.tasks.find((t) => t.id === id);
        if (item && ('stage' in target ? target.stage !== item.stage : target.due !== item.due))
          updateTask(item, target);
      }}
      className={cn(
        'min-w-0 rounded-md border border-transparent bg-surface p-2 transition-colors',
        over && 'border-accent bg-accent/10 after:block after:h-1 after:bg-accent-fill',
      )}
    >
      {children}
    </div>
  );
}
function Card({ item, calendar = false }: { item: Task; calendar?: boolean }): ReactNode {
  return (
    <div
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-nix-home-task', item.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
      className="mt-2 cursor-grab space-y-2 rounded-md border border-divider bg-background p-2 shadow-sm transition hover:border-accent active:cursor-grabbing "
    >
      <div className="flex items-center gap-1">
        <Icon icon={GripVertical} className="shrink-0 text-muted" size="sm" />
        <TaskTitle item={item} />
      </div>
      {item.owner ? (
        <div className="flex items-center gap-2">
          <Initial name={item.owner} />
          <Text as="span" variant="bodySmall" className="truncate">
            {item.owner}
          </Text>
        </div>
      ) : null}
      {calendar ? (
        <Deadline item={item} />
      ) : (
        <>
          <Text as="span" variant="note" className="flex items-center gap-1 text-muted">
            <Icon icon={CalendarDays} size="sm" />
            {DateTime.fromISO(item.due).hasSame(DateTime.local(), 'day')
              ? 'Today'
              : DateTime.fromISO(item.due).toFormat('ccc, LLL d')}
          </Text>
          <Status item={item} />
        </>
      )}
    </div>
  );
}
function Board(): ReactNode {
  const { space } = useWorkspace();
  return (
    <div className="grid gap-2 md:grid-cols-3">
      {stages.map((stage) => {
        const cards = space.tasks.filter((t) => t.stage === stage);
        return (
          <DropZone key={stage} target={{ stage }}>
            <div className="flex items-center gap-2 px-1 py-2 text-sm font-bold">
              <span className={cn('size-2 rounded-full', colours[stage])} />
              {stage}
              <span className="ml-auto text-muted">{cards.length}</span>
            </div>
            {cards.map((item) => (
              <Card key={item.id} item={item} />
            ))}
            {!cards.length ? (
              <Text as="p" variant="bodySmall" tone="muted" className="py-4 text-center">
                No tasks here yet
              </Text>
            ) : null}
          </DropZone>
        );
      })}
    </div>
  );
}
function Calendar(): ReactNode {
  const { space } = useWorkspace();
  const [start, setStart] = useState(() => DateTime.local().startOf('day'));
  const days = Array.from({ length: 4 }, (_, i) => start.plus({ days: i }));
  const other = space.tasks.filter((item) => !days.some((day) => day.toISODate() === item.due));
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          variant="subtle"
          onClick={() => {
            setStart(start.minus({ days: 4 }));
          }}
        >
          Previous
        </Button>
        <Button
          variant="secondary"
          onClick={() => {
            setStart(DateTime.local().startOf('day'));
          }}
        >
          Today
        </Button>
        <Button
          variant="subtle"
          onClick={() => {
            setStart(start.plus({ days: 4 }));
          }}
        >
          Next
        </Button>
      </div>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {days.map((day) => {
          const due = day.toISODate();
          return (
            <DropZone key={due} target={{ due }}>
              <Text as="p" variant="note" className="p-1 font-bold text-accent-text">
                {day.toFormat('ccc, LLL d')}
              </Text>
              {space.tasks
                .filter((t) => t.due === due)
                .map((item) => (
                  <Card item={item} key={item.id} calendar />
                ))}
            </DropZone>
          );
        })}
      </div>
      {other.length ? (
        <div className="flex flex-wrap items-center gap-2">
          <Text as="span" variant="note" className="text-muted">
            Other dates
          </Text>
          {other.map((item) => (
            <Button
              variant="subtle"
              key={item.id}
              onClick={() => {
                const date = DateTime.fromISO(item.due);
                if (date.isValid) setStart(date);
              }}
            >
              {item.title} · {item.due}
            </Button>
          ))}
        </div>
      ) : null}
    </>
  );
}
export function TaskViews(): ReactNode {
  const { space, act } = useWorkspace();
  const [title, setTitle] = useState('');
  const undo = useUndo();
  const { tasks, view } = space;
  return (
    <div className="space-y-3 p-3 sm:p-5">
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!title.trim()) {
            undo.notify('Enter a task name.');
            return;
          }
          const item = { ...task(title.trim(), 0), owner: 'You' };
          act(
            `Added “${item.title}” to Backlog`,
            (s) => ({ tasks: [...s.tasks, item] }),
            (s) => ({ tasks: s.tasks.filter((t) => t.id !== item.id) }),
          );
          setTitle('');
        }}
      >
        <Input
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
          }}
          maxLength={120}
          placeholder="What needs doing?"
          aria-label="New task"
          className="min-h-(--control-lg)"
        />
        <Button type="submit" variant="secondary" className="shrink-0">
          <Icon icon={Plus} size="sm" />
          Add task
        </Button>
      </form>
      {view === 'Board' ? (
        <Board />
      ) : view === 'Calendar' ? (
        <Calendar />
      ) : view === 'Chart' ? (
        <div className="space-y-6 py-3">
          {stages.map((stage) => {
            const count = tasks.filter((t) => t.stage === stage).length;
            return (
              <div key={stage}>
                <div className="mb-2 flex items-center justify-between font-semibold">
                  <span>{stage}</span>
                  <span>
                    {count} / {tasks.length}
                  </span>
                </div>
                <svg
                  aria-label={`${stage}, ${String(count)} of ${String(tasks.length)}`}
                  role="img"
                  viewBox="0 0 100 8"
                  preserveAspectRatio="none"
                  className="h-8 w-full overflow-hidden rounded-md bg-surface"
                >
                  <rect
                    width={(100 * count) / tasks.length}
                    height={8}
                    className={cn(
                      'motion-safe:transition-all',
                      stage === 'Done'
                        ? 'fill-series-3'
                        : stage === 'Backlog'
                          ? 'fill-muted'
                          : 'fill-accent-fill',
                    )}
                  />
                </svg>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="overflow-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr>
                {['Task', 'Status', 'Deadline', 'Owner'].map((label) => (
                  <th className="p-2 text-muted" key={label}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tasks.map((item) => (
                <tr key={item.id} className="border-t border-divider hover:bg-surface">
                  <th scope="row" className="min-w-36 p-2 wrap-anywhere">
                    <TaskTitle item={item} />
                  </th>
                  <td className="min-w-38 p-2">
                    <Status item={item} />
                  </td>
                  <td className="min-w-44 p-2">
                    <Deadline item={item} />
                  </td>
                  <td className="p-2">{item.owner ?? 'Unassigned'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
