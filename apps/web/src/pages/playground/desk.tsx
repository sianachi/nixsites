import { Button, Icon, Select, Text, cn, focusRing, inkWashStates } from '@nix/ui';
import {
  CalendarDays,
  ChartColumn,
  Columns3,
  FilePlus,
  FileText,
  Images,
  MessagesSquare,
  Network,
  Palette,
  PenTool,
  Search,
  Table2,
  type LucideIcon,
} from 'lucide-react';
import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import { useMediaQuery } from '@nix/web-foundation/layout/viewport';
import { CommandPalette } from '../../search/command-palette';
import { Design, symbols } from './design';
import { PickCompanion, Portrait } from './companion';
import { TaskEditor, TaskViews } from './tasks';
import { Team } from './team';
import { Writer } from './writing';
import { jump, pageTree, projects, titleOf, useWorkspace, views, type View } from './workspace';

const MapView = lazy(() => import('./maps'));
const icons: Record<View, LucideIcon> = {
  Write: FileText,
  Board: Columns3,
  Table: Table2,
  Calendar: CalendarDays,
  Chart: ChartColumn,
  Canvas: PenTool,
  Graph: Network,
  Team: MessagesSquare,
};
const control = cn(
  'flex min-h-(--control-lg) cursor-pointer items-center gap-2 rounded-md px-3 text-base font-semibold transition aria-pressed:bg-accent/12 aria-pressed:text-accent-text',
  inkWashStates,
  focusRing,
);

function SearchWorkspace(): ReactNode {
  const { space, open, setDialog, inspect } = useWorkspace();
  const items = [
    ...space.pages.map((p) => ({
      id: p.id,
      title: titleOf(p),
      body: p.body,
      go: () => {
        open('Write', p.id);
      },
    })),
    ...space.tasks.map((t) => ({
      id: t.id,
      title: t.title,
      body: [t.stage, t.owner, t.due, t.details].join(' '),
      go: () => {
        open('Table');
        inspect(t.id);
      },
    })),
    ...space.stickies.map((n) => ({
      id: n.id,
      title: n.text,
      body: 'Canvas',
      go: () => {
        open('Canvas');
      },
    })),
    ...space.discussions.flatMap((d) =>
      d.comments.map((c, i) => ({
        id: 'reply' + d.pageId + '-' + String(i),
        title: c.body,
        body: c.author,
        go: () => {
          open('Team', d.pageId);
        },
      })),
    ),
  ];
  return (
    <CommandPalette
      open
      localItems={items}
      onClose={() => {
        setDialog(null);
      }}
      commands={views.map((view) => ({
        id: view,
        label: 'Open ' + view,
        keywords: [view],
        icon: icons[view],
        run: () => {
          open(view);
          jump('workspace');
        },
      }))}
      onSelectItem={(id) => {
        items.find((item) => item.id === id)?.go();
        jump('workspace');
      }}
    />
  );
}

export function Desk({ children }: { children: ReactNode }): ReactNode {
  const {
    space,
    inspected,
    project,
    select,
    friend,
    dialog,
    setDialog,
    gallery,
    setGallery,
    page,
    addPage,
    open,
  } = useWorkspace();
  const small = !useMediaQuery('(min-width: 768px)');
  const tree = pageTree(space.pages);
  useEffect(() => {
    function shortcut(e: KeyboardEvent): void {
      if (
        !inspected &&
        !dialog &&
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        e.key.toLowerCase() === 'k'
      ) {
        e.preventDefault();
        setDialog('search');
      }
    }
    window.addEventListener('keydown', shortcut);
    return () => {
      window.removeEventListener('keydown', shortcut);
    };
  }, [dialog, inspected, setDialog]);
  return (
    <section
      id="workspace"
      aria-label="Try a workspace"
      className="scroll-mt-3 bg-linear-to-b from-accent/10 to-background to-65%"
    >
      <div className="mx-auto w-full max-w-7xl px-3 pb-12 sm:px-10 sm:pb-20 lg:px-16">
        <div className="overflow-hidden rounded-lg border border-divider bg-surface shadow-lg">
          <div className="flex flex-wrap items-center gap-1 p-2 sm:gap-2 sm:p-3">
            {small ? (
              <Select
                className="min-w-0 flex-1"
                aria-label="Sample project"
                value={project}
                onChange={(e) => {
                  select(projects.find((p) => p === e.target.value) ?? projects[0]);
                  setGallery(false);
                }}
              >
                {projects.map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </Select>
            ) : (
              projects.map((p) => (
                <button
                  key={p}
                  type="button"
                  className={control}
                  aria-pressed={!gallery && p === project}
                  onClick={() => {
                    select(p);
                    setGallery(false);
                  }}
                >
                  {p}
                </button>
              ))
            )}
            <button
              type="button"
              className={cn(control, 'ml-auto')}
              aria-pressed={gallery}
              onClick={() => {
                setGallery(!gallery);
              }}
            >
              <Icon icon={Images} size="sm" />
              {gallery ? 'Edit project' : 'Gallery'}
            </button>
          </div>
          {gallery ? (
            children
          ) : (
            <div
              key={project}
              className="mx-2 mb-2 overflow-hidden rounded-md border border-divider bg-background sm:mx-3 sm:mb-3"
            >
              <div className="flex min-w-0 items-center gap-1 border-b border-divider px-2 py-1 sm:gap-3">
                <div className="flex min-w-0 items-center gap-2 sm:pl-2">
                  <span className="grid size-8 shrink-0 place-items-center rounded-md bg-accent-fill text-background">
                    <Icon icon={symbols[space.icon]} size="sm" />
                  </span>
                  <strong className="truncate">{space.name}</strong>
                </div>
                <Button
                  variant="subtle"
                  className="ml-auto shrink-0"
                  aria-label="Search workspace"
                  title="Search workspace"
                  onClick={() => {
                    setDialog('search');
                  }}
                >
                  <Icon icon={Search} size="sm" />
                  <span className="hidden sm:inline">Search</span>
                  <kbd className="hidden text-sm text-muted sm:inline">⌘K</kbd>
                </Button>
                <Button
                  variant="subtle"
                  aria-label="Personalise workspace"
                  title="Personalise workspace"
                  onClick={() => {
                    setDialog('design');
                  }}
                >
                  <Icon icon={Palette} size="sm" />
                  <span className="hidden sm:inline">Personalise</span>
                </Button>
                <button
                  type="button"
                  className={cn(control, 'max-w-40 shrink-0 gap-1 px-1')}
                  aria-label="Choose companion"
                  title="Choose companion"
                  onClick={() => {
                    setDialog('companion');
                  }}
                >
                  <Portrait friend={friend} small />
                  <span className="hidden truncate sm:block">{friend.name}</span>
                </button>
              </div>
              <div className="grid min-w-0 lg:grid-cols-[14rem_minmax(0,1fr)]">
                <aside className="flex min-w-0 flex-wrap items-center gap-1 border-b border-divider bg-surface p-2 lg:block lg:border-r lg:border-b-0 lg:p-3">
                  <Text
                    as="h2"
                    variant="bodySmall"
                    tone="muted"
                    className="hidden px-3 py-3 font-bold lg:block"
                  >
                    Pages
                  </Text>
                  <div className="hidden max-h-96 overflow-auto lg:grid">
                    {tree.map(({ page: p, depth }) => (
                      <button
                        type="button"
                        key={p.id}
                        aria-pressed={p.id === page.id}
                        className={cn(
                          control,
                          'min-w-0',
                          depth === 1 && 'pl-6',
                          depth > 1 && 'pl-10',
                        )}
                        onClick={() => {
                          open('Write', p.id);
                        }}
                      >
                        <Icon icon={FileText} size="sm" className="shrink-0" />
                        <span className="truncate">{titleOf(p)}</span>
                      </button>
                    ))}
                  </div>
                  <Select
                    className="min-w-0 flex-1 lg:hidden"
                    aria-label="Current page"
                    value={page.id}
                    onChange={(e) => {
                      open('Write', e.target.value);
                    }}
                  >
                    {tree.map(({ page: p, depth }) => (
                      <option key={p.id} value={p.id}>
                        {'– '.repeat(depth) + titleOf(p)}
                      </option>
                    ))}
                  </Select>
                  <button
                    type="button"
                    className={cn(control, 'text-accent-text lg:mt-2')}
                    onClick={() => {
                      addPage('');
                    }}
                  >
                    <Icon icon={FilePlus} size="sm" />
                    New subpage
                  </button>
                </aside>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1 border-b border-divider p-2">
                    {small ? (
                      <Select
                        aria-label="Project view"
                        value={space.view}
                        onChange={(e) => {
                          open(views.find((v) => v === e.target.value) ?? 'Write');
                        }}
                      >
                        {views.map((v) => (
                          <option key={v}>{v}</option>
                        ))}
                      </Select>
                    ) : (
                      views.map((v) => (
                        <button
                          key={v}
                          type="button"
                          aria-pressed={space.view === v}
                          className={cn(control, 'gap-1 px-2')}
                          onClick={() => {
                            open(v);
                          }}
                        >
                          <Icon icon={icons[v]} size="sm" />
                          {v}
                        </button>
                      ))
                    )}
                  </div>
                  <div className="max-h-150 min-h-85 overflow-auto">
                    {space.view === 'Write' ? (
                      <Writer />
                    ) : space.view === 'Team' ? (
                      <Team key={page.id} />
                    ) : space.view === 'Canvas' || space.view === 'Graph' ? (
                      <Suspense fallback={<p role="status">Opening {space.view}…</p>}>
                        <MapView key={space.view} />
                      </Suspense>
                    ) : (
                      <TaskViews />
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
        <Text
          variant="bodySmall"
          as="p"
          tone="muted"
          className="mx-auto mt-5 text-center text-balance"
        >
          {gallery
            ? 'See Nixsites on a phone or desktop.'
            : 'This workspace is yours to edit. Everything stays in this tab until you refresh.'}
        </Text>
      </div>
      {inspected ? (
        <TaskEditor item={inspected} key={inspected.id} />
      ) : dialog === 'companion' ? (
        <PickCompanion />
      ) : dialog === 'design' ? (
        <Design />
      ) : dialog === 'search' ? (
        <SearchWorkspace />
      ) : null}
    </section>
  );
}
