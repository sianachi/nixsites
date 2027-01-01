import { lazy, Suspense, type ReactNode } from 'react';
import { Button, Input, Text } from '@nix/ui';
import { Initial } from './team';
import { useWorkspace } from './workspace';
import { Landscape } from './design';

const Note = lazy(() => import('./note'));
export function Writing({
  source,
  edit,
}: {
  source: string;
  edit?: (body: string) => void;
}): ReactNode {
  return (
    <Suspense fallback={<p role="status">Opening note…</p>}>
      <Note source={source} {...(edit ? { edit } : {})} />
    </Suspense>
  );
}
export function Writer(): ReactNode {
  const { space, page, editPage, open } = useWorkspace();
  const openCount = space.tasks.filter((t) => t.stage !== 'Done').length;
  const thread = space.discussions.find((d) => d.pageId === page.id);
  return (
    <>
      <Landscape cover={space.cover} />
      <div className="mx-auto max-w-3xl px-3 py-4 sm:px-7">
        <Input
          id="sample-title"
          aria-label="Page title"
          tone="plain"
          className="min-h-(--control-lg) px-2 text-2xl font-bold hover:bg-surface"
          value={page.title}
          placeholder="Untitled"
          maxLength={100}
          onChange={(e) => {
            editPage({ title: e.target.value });
          }}
        />
        <div className="flex flex-wrap items-center gap-1 px-1">
          <Button
            variant="subtle"
            onClick={() => {
              open('Team');
            }}
          >
            <Initial name="Maya" />
            {thread
              ? String(thread.comments.length) +
                (thread.comments.length === 1 ? ' comment' : ' comments')
              : 'Review with Maya'}
          </Button>
          <Button
            variant="subtle"
            onClick={() => {
              open('Board');
            }}
          >
            {openCount} open {openCount === 1 ? 'task' : 'tasks'}
          </Button>
        </div>
        <Writing
          key={page.id + (thread?.assignment ? '-review' : '')}
          source={page.body}
          edit={(body) => {
            editPage({ body });
          }}
        />
        <Text as="p" variant="bodySmall" tone="muted" className="px-2 pt-2">
          Click to edit. Type / on a new line for commands.
        </Text>
      </div>
    </>
  );
}
