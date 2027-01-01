import { Button, Input, Text, cn } from '@nix/ui';
import { useState, type ReactNode } from 'react';
import { samples, task, titleOf, useWorkspace, type Discussion } from './workspace';

export function Initial({ name }: { name: string }): ReactNode {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid size-7 shrink-0 place-items-center rounded-full text-sm font-bold text-foreground',
        name === 'You' ? 'bg-accent/15' : name === 'Maya' ? 'bg-series-4/20' : 'bg-series-3/20',
      )}
    >
      {name.charAt(0).toUpperCase()}
    </span>
  );
}

export function Team(): ReactNode {
  const { space, project, page, act, open, inspect } = useWorkspace();
  const [reply, setReply] = useState('');
  const thread = space.discussions.find((d) => d.pageId === page.id);
  const assigned = space.tasks.find((t) => t.id === thread?.assignment);
  const { update, request } = samples[project];

  function post(body: string, review = false): void {
    const title = titleOf(page);
    const entry = review
      ? { ...task(`Review ${title}`, 1), owner: 'You', details: body }
      : undefined;
    const edit = `\n\n> Maya’s update — ${page.parent === null ? update : 'Read through this together before we share it.'}`;
    const discussion: Discussion = {
      ...thread,
      pageId: page.id,
      comments: [...(thread?.comments ?? []), { author: review ? 'Maya' : 'You', body }],
      ...(entry ? { assignment: entry.id } : {}),
    };
    const replace = (all: Discussion[], next?: Discussion): Discussion[] => {
      const rest = all.filter((d) => d.pageId !== page.id);
      return next ? [...rest, next] : rest;
    };
    act(
      review ? 'Maya edited the page and assigned you a review' : 'Replied to Maya',
      (s) => ({
        discussions: replace(s.discussions, discussion),
        ...(entry
          ? {
              pages: s.pages.map((p) => (p.id === page.id ? { ...p, body: p.body + edit } : p)),
              tasks: [...s.tasks, entry],
            }
          : {}),
      }),
      (s) => ({
        discussions: replace(s.discussions, thread),
        ...(entry
          ? {
              pages: s.pages.map((p) =>
                p.id === page.id ? { ...p, body: p.body.replace(edit, '') } : p,
              ),
              tasks: s.tasks.filter((t) => t.id !== entry.id),
            }
          : {}),
      }),
    );
  }
  return (
    <div className="mx-auto max-w-2xl space-y-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-divider pb-3">
        <div className="min-w-0">
          <Text as="h2" variant="h3" className="font-bold wrap-anywhere">
            {titleOf(page)}
          </Text>
          <Text as="p" variant="bodySmall" tone="muted">
            Sample conversation · Maya is simulated
          </Text>
        </div>
        <Button
          variant="subtle"
          onClick={() => {
            open('Write');
          }}
        >
          Open note
        </Button>
      </div>
      {thread?.comments.map(({ author, body }, i) => (
        <div key={i} className="flex items-start gap-3">
          <Initial name={author} />
          <div className="min-w-0 space-y-1">
            <strong>{author}</strong>
            <p className="wrap-anywhere">{body}</p>
          </div>
        </div>
      ))}
      {assigned ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-divider bg-surface p-3">
          <div className="min-w-0">
            <p
              className={cn(
                'font-semibold wrap-anywhere',
                assigned.stage === 'Done' && 'line-through',
              )}
            >
              {assigned.title}
            </p>
            <Text as="p" variant="bodySmall" tone="muted">
              {assigned.owner ?? 'Unassigned'} · {assigned.stage}
            </Text>
          </div>
          <Button
            variant="secondary"
            onClick={() => {
              inspect(assigned.id);
            }}
          >
            View assignment
          </Button>
        </div>
      ) : (
        <Button
          variant="secondary"
          onClick={() => {
            post(
              page.parent === null
                ? request
                : `I left a note on “${titleOf(page)}”. Can you give it a final read?`,
              true,
            );
          }}
        >
          Ask Maya to review
        </Button>
      )}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!reply.trim()) return;
          post(reply.trim());
          setReply('');
        }}
      >
        <Input
          className="min-h-(--control-lg)"
          aria-label="Reply to Maya"
          value={reply}
          maxLength={500}
          placeholder="Write a reply…"
          onChange={(e) => {
            setReply(e.target.value);
          }}
        />
        <Button type="submit" disabled={!reply.trim()}>
          Reply
        </Button>
      </form>
    </div>
  );
}
