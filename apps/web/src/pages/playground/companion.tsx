import { Button, Checkbox, Dialog, Icon, Input, Text, cn, useUndo } from '@nix/ui';
import { lazy, Suspense, useState, type ReactNode } from 'react';
import { ListChecks, Sparkles } from 'lucide-react';
import { planNote } from '../../demo/demo-note-plan';
import { companions, task, titleOf, useWorkspace, type Friend, type Task } from './workspace';

const Avatar = lazy(async () => ({
  default: (await import('@nix/web-pets/pets/pet-avatar')).PetAvatar,
}));
export function Portrait({
  friend,
  small = false,
}: {
  friend: Friend;
  small?: boolean;
}): ReactNode {
  const size = small ? 'size-10' : 'size-24';
  if (friend.appearance === 'owl' || friend.appearance === 'cat')
    return (
      <img
        alt=""
        src={friend.appearance === 'owl' ? '/pets/gallery.webp' : '/landing/calico.webp'}
        className={cn(size, 'shrink-0 object-cover object-left')}
      />
    );
  return (
    <Suspense fallback={<span className={size} />}>
      <Avatar
        appearance={friend.appearance}
        size={small ? 'header' : 'regular'}
        motion="reduced"
        label={friend.name}
      />
    </Suspense>
  );
}
export function PickCompanion(): ReactNode {
  const { friend, setFriend, setDialog } = useWorkspace();
  const [draft, setDraft] = useState(friend);
  const undo = useUndo();
  return (
    <Dialog
      open
      title="Choose your companion"
      onClose={() => {
        setDialog(null);
      }}
    >
      <form
        className="grid gap-5 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          const name = draft.name.trim();
          if (!name) return;
          setFriend({ ...draft, name });
          setDialog(null);
          undo.push(`${name} joined your workspace`, () => {
            setFriend(friend);
          });
        }}
      >
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {companions.map((p) => (
            <Button
              key={p.kind}
              variant="secondary"
              className={cn(
                'h-auto flex-col gap-2 py-3',
                draft.appearance === p.appearance && 'border-accent-text bg-accent/10',
              )}
              aria-pressed={draft.appearance === p.appearance}
              aria-label={p.kind}
              onClick={() => {
                setDraft(p);
              }}
            >
              <Portrait friend={p} />
              {p.kind}
            </Button>
          ))}
        </div>
        <label htmlFor="friend-name" className="space-y-2 font-semibold">
          Companion name
          <Input
            id="friend-name"
            value={draft.name}
            maxLength={22}
            onChange={(e) => {
              setDraft({ ...draft, name: e.target.value });
            }}
          />
        </label>
        <Button type="submit" disabled={!draft.name.trim()}>
          Join my workspace
        </Button>
      </form>
    </Dialog>
  );
}

const tips: Record<string, string> = {
  'Write the launch brief': 'Start with the brief.',
  'Review the designs': 'Time to review the designs.',
  'Prepare the press kit': 'The press kit is next.',
  'Send the launch email': 'Ready to send the news?',
};
export function Companion(): ReactNode {
  const { project, space, page, friend, setDialog, act, updateTask } = useWorkspace();
  const { tasks } = space;
  const [preview, setPreview] = useState(false);
  const [skipped, setSkipped] = useState<string[]>([]);
  const complete = tasks.filter((t) => t.stage === 'Done').length;
  const next = tasks.find((t) => t.stage !== 'Done');
  const actionable = page.body.split('\n').filter((line) => !line.trim().startsWith('>'));
  const list = actionable.filter((line) => /^\s*(?:[-*+] |\d+[.)] )/u.test(line));
  const plan = preview ? planNote((list.length ? list : actionable).join('\n')) : null;
  const proposed = (plan?.rows ?? [])
    .filter((row) => !tasks.some((t) => t.title.toLowerCase() === row.title.toLowerCase()))
    .slice(0, 8);
  const selected = proposed.filter((row) => !skipped.includes(row.title));
  function approve(): void {
    const added: Task[] = selected.map((row, i) => ({
      ...task(row.title, Math.min(i, 3), row.done ? 'Done' : 'Backlog'),
      owner: plan?.grouping === 'person' ? row.group : 'You',
    }));
    act(
      `Added ${String(added.length)} tasks from ${titleOf(page)}`,
      (s) => ({ tasks: [...s.tasks, ...added] }),
      (s) => ({ tasks: s.tasks.filter((t) => !added.some((a) => a.id === t.id)) }),
    );
    setPreview(false);
  }
  return (
    <section
      id="companion"
      aria-labelledby="companion-heading"
      className="mx-auto grid w-full max-w-7xl items-center gap-8 border-t border-divider px-5 py-14 sm:px-10 md:grid-cols-2 lg:gap-16 lg:px-16 lg:py-20"
    >
      <div>
        <Text
          as="h2"
          variant="h1"
          className="font-bold text-balance wrap-anywhere max-lg:text-2xl"
          id="companion-heading"
        >
          A little help from {friend.name}.
        </Text>
        <Text as="p" variant="body" tone="muted" className="mt-4 max-w-md text-pretty sm:text-lg">
          Try a simulated AI action. Turn “{titleOf(page)}” into tasks, review the suggestions and
          decide what to add.
        </Text>
        <div
          className="my-5 flex items-center gap-3"
          role="status"
          aria-label={friend.name + '’s suggestion'}
        >
          <button
            type="button"
            className="shrink-0 cursor-pointer rounded-md transition hover:bg-accent/10 active:bg-accent/15"
            aria-label="Change companion"
            title="Change companion"
            onClick={() => {
              setDialog('companion');
            }}
          >
            <Portrait friend={friend} />
          </button>
          <Text
            as="p"
            variant="body"
            className="rounded-lg rounded-bl-sm border border-accent/25 bg-accent/8 px-4 py-3 font-semibold wrap-anywhere"
          >
            {next
              ? (tips[next.title] ?? `Next up, ${next.title}`)
              : project === 'Launch a product'
                ? 'All done. Happy launch day!'
                : 'Everything is checked off.'}
          </Text>
        </div>
        {!preview ? (
          <Button
            variant="secondary"
            onClick={() => {
              setSkipped([]);
              setPreview(true);
            }}
          >
            <Icon icon={Sparkles} size="sm" />
            Suggest tasks
          </Button>
        ) : (
          <div className="space-y-3">
            {proposed.length ? (
              <>
                <p className="font-bold">Suggested tasks</p>
                <ul className="space-y-1">
                  {proposed.map((row) => (
                    <li key={row.group + row.title}>
                      <label className="flex min-h-(--control-lg) cursor-pointer items-center gap-2 wrap-anywhere">
                        <Checkbox
                          aria-label={'Include ' + row.title}
                          checked={!skipped.includes(row.title)}
                          onChange={(e) => {
                            setSkipped(
                              e.target.checked
                                ? skipped.filter((t) => t !== row.title)
                                : [...skipped, row.title],
                            );
                          }}
                        />
                        {row.title}
                        {plan?.grouping === 'person' ? (
                          <Text as="span" variant="bodySmall" tone="muted" className="ml-auto">
                            {row.group}
                          </Text>
                        ) : null}
                      </label>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p role="status">
                No new tasks found. Add a few next steps to the note and try again.
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              {proposed.length ? (
                <Button onClick={approve} disabled={selected.length === 0}>
                  Approve tasks
                </Button>
              ) : null}
              <Button
                variant="ghost"
                onClick={() => {
                  setPreview(false);
                }}
              >
                Dismiss
              </Button>
            </div>
          </div>
        )}
      </div>
      <fieldset className="min-w-0 rounded-lg border border-divider bg-background bg-linear-to-b from-accent/8 to-transparent to-50% p-4 shadow-sm sm:p-7">
        <legend className="sr-only">Project checklist</legend>
        <div className="flex items-center gap-3">
          <Icon icon={ListChecks} size="lg" className="text-accent-text" />
          <Text as="span" variant="h3" className="font-bold wrap-anywhere">
            {titleOf(space.pages[0] ?? page)}
          </Text>
          <Text
            as="span"
            variant="bodySmall"
            tone="muted"
            className="ml-auto shrink-0 tabular-nums"
          >
            {complete} of {tasks.length}
          </Text>
        </div>
        <div aria-hidden="true" className="mt-4 mb-3 flex gap-1">
          {tasks.map((item, i) => (
            <span
              key={item.id}
              className={cn(
                'h-1.5 flex-1 rounded-full transition-colors',
                i < complete ? 'bg-accent-fill' : 'bg-divider',
              )}
            />
          ))}
        </div>
        <div className="max-h-96 overflow-y-auto">
          {tasks.map((item) => (
            <label
              key={item.id}
              className="flex min-h-(--control-lg) cursor-pointer items-center gap-2 border-b border-divider transition-colors last:border-none hover:bg-accent/6 active:bg-accent/12"
            >
              <Checkbox
                checked={item.stage === 'Done'}
                onChange={() => {
                  updateTask(item, { stage: item.stage === 'Done' ? 'Backlog' : 'Done' });
                }}
              />
              <span
                className={cn(
                  'wrap-anywhere',
                  item.stage === 'Done' ? 'text-muted line-through' : 'font-semibold',
                )}
              >
                {item.title}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
    </section>
  );
}
