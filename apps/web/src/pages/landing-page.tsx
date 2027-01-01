import {
  Button,
  Checkbox,
  Icon,
  Select,
  StatusLine,
  Text,
  UndoProvider,
  cn,
  focusRing,
  inkWashStates,
  useUndo,
} from '@nix/ui';
import {
  ArrowRight,
  ArrowUpRight,
  CalendarDays,
  ChartColumn,
  ChevronRight,
  Columns3,
  Download,
  FileInput,
  FileOutput,
  FileText,
  House,
  ListChecks,
  MessageCircle,
  Menu,
  Monitor,
  Moon,
  Pause,
  Play,
  Smartphone,
  Sun,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

import { useMediaQuery } from '@nix/web-foundation/layout/viewport';
import { selectIsBusy, useSessionStore } from '@nix/web-foundation/lib/session-store';
import { useTheme, type Theme } from '@nix/web-foundation/theme/use-theme';
import { version } from '../../package.json';

export interface LandingPageProps {
  readonly onSignIn: () => void;
  readonly demo: boolean;
}

const REPOSITORY = 'https://github.com/sianachi/nixsites';
const SUPPORT = 'https://buymeacoffee.com/osi_codes';
const DOCS = 'https://nix.nixsites.com/';
const PUBLISHING_GUIDE = `${DOCS}sites/publishing/`;
const OUTSIDE = { target: '_blank', rel: 'noopener noreferrer' } as const;
const interior = 'mx-auto w-full max-w-7xl px-5 sm:px-10 lg:px-16';
const link = cn(
  'inline-flex min-h-(--control-lg) items-center gap-1 font-semibold underline-offset-4 transition-colors hover:text-accent-text hover:underline active:text-foreground',
  focusRing,
);
const action = cn(
  'inline-flex min-h-(--control-lg) items-center justify-center gap-2 rounded-md px-3 py-3 font-bold transition motion-safe:active:scale-95 sm:gap-3 sm:px-7',
  focusRing,
);
const primary = cn(
  action,
  'bg-accent-fill text-background shadow-sm hover:bg-accent-fill-hover active:bg-accent-fill-pressed',
);
const secondary = cn(
  action,
  'border border-divider bg-background shadow-sm hover:border-accent hover:bg-surface active:bg-surface',
);
const sectionTitle = 'max-w-md font-bold text-balance max-lg:text-2xl';
const sectionCopy = 'mt-4 max-w-md text-pretty sm:text-lg sm:leading-relaxed';

function ReleaseLink(): ReactNode {
  return (
    <a
      className={cn(
        'inline-flex min-h-(--control-lg) items-center rounded-full text-accent-text',
        focusRing,
      )}
      href={`${REPOSITORY}/releases`}
      {...OUTSIDE}
    >
      <Text
        as="span"
        variant="bodySmall"
        tone="accent"
        className="inline-flex items-center gap-2 rounded-full border border-accent/25 bg-accent/8 py-1.5 pr-2 pl-3 font-bold transition-colors hover:bg-accent/15 active:bg-accent/25"
      >
        <span className="sr-only">Nixsites release </span>v{version.replace('-rc.', ' RC')}
        <Icon icon={ChevronRight} size="sm" />
      </Text>
    </a>
  );
}

function Header({
  onSignIn,
  theme,
}: {
  readonly onSignIn: () => void;
  readonly theme: Theme;
}): ReactNode {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const isBusy = useSessionStore(selectIsBusy);
  const next = theme.ground === 'dark' ? 'light' : 'dark';

  function closeOnEscape(event: KeyboardEvent): void {
    if (menuOpen && event.key === 'Escape') {
      setMenuOpen(false);
      menuButton.current?.focus();
    }
  }

  return (
    <header className="border-b border-divider">
      <div
        className={cn(
          interior,
          'flex min-h-20 flex-wrap items-center justify-between gap-y-1 px-3 py-3',
        )}
      >
        <div className="flex items-center gap-3">
          <a
            className={cn(
              'inline-flex min-h-(--control-lg) items-center gap-2 rounded-md transition-opacity hover:opacity-80 active:opacity-65',
              focusRing,
            )}
            href="#intro"
          >
            <img
              src="/landing/brand.webp"
              className="size-9 sm:size-10"
              width={34}
              height={34}
              alt=""
            />
            <Text as="span" variant="h3" className="font-bold">
              Nixsites
            </Text>
          </a>
          <div className="hidden sm:block">
            <ReleaseLink />
          </div>
        </div>
        <div className="flex items-center sm:gap-3 lg:order-2">
          <Button
            variant="subtle"
            className="size-(--control-lg) cursor-pointer"
            aria-label={`Switch to ${next} theme`}
            title={`Switch to ${next} theme`}
            onClick={() => {
              theme.setTheme(next, theme.palette);
            }}
          >
            <Icon icon={next === 'light' ? Sun : Moon} />
          </Button>
          <Button
            variant="secondary"
            className="cursor-pointer px-3 font-bold whitespace-nowrap sm:px-5"
            onClick={onSignIn}
            disabled={isBusy}
          >
            {isBusy ? 'Redirecting…' : 'Sign in'}
            <Icon icon={ArrowRight} size="sm" className="hidden sm:block" />
          </Button>
          <Button
            ref={menuButton}
            onKeyDown={closeOnEscape}
            variant="subtle"
            className="size-(--control-lg) cursor-pointer lg:hidden"
            aria-label="Site menu"
            title="Site menu"
            aria-expanded={menuOpen}
            aria-controls="home-navigation"
            onClick={() => {
              setMenuOpen(!menuOpen);
            }}
          >
            <Icon icon={menuOpen ? X : Menu} />
          </Button>
        </div>
        <nav
          id="home-navigation"
          className={cn(
            'order-last w-full flex-col gap-x-7 pb-2 sm:flex-row sm:justify-center lg:order-1 lg:flex lg:w-auto lg:pb-0 xl:gap-x-10',
            menuOpen ? 'flex' : 'hidden',
          )}
          aria-label="Site navigation"
        >
          {[
            ['Workspace', '#workspace'],
            ['Companion', '#companion'],
            ['Import & export', '#portability'],
            ['Publishing', '#publishing'],
          ].map(([label, href]) => (
            <a
              key={href}
              onKeyDown={closeOnEscape}
              href={href}
              className={link}
              onClick={() => {
                setMenuOpen(false);
              }}
            >
              {label}
            </a>
          ))}
          <a href={DOCS} className={link} onKeyDown={closeOnEscape} {...OUTSIDE}>
            Docs
            <Icon icon={ArrowUpRight} size="sm" />
          </a>
        </nav>
      </div>
    </header>
  );
}

function Introduction({ demo }: { readonly demo: boolean }): ReactNode {
  const pattern = useId();
  const illustration =
    'pointer-events-none aspect-square w-1/4 max-w-30 object-cover sm:absolute sm:bottom-6 sm:w-1/5 sm:max-w-68 lg:bottom-4';
  return (
    <section
      aria-labelledby="home-title"
      className="relative isolate bg-linear-to-b from-background to-accent/10"
    >
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 size-full text-accent/25 mask-t-from-10% mask-t-to-95%"
      >
        <defs>
          <pattern id={pattern} width="18" height="18" patternUnits="userSpaceOnUse">
            <circle cx="3" cy="3" r="1" fill="currentColor" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill={`url(#${pattern})`} />
      </svg>
      <div
        className={cn(
          interior,
          'relative pt-5 pb-10 text-center sm:pt-32 sm:pb-14 md:pt-39 lg:pt-42',
          demo ? 'lg:pb-20' : 'sm:pb-22 lg:pb-28',
        )}
      >
        <div className="flex items-center justify-evenly gap-1 sm:block">
          {/* Each half of the illustration is square, so the pair can frame the copy at any width. */}
          <img
            src="/landing/workspace-pip.webp"
            alt=""
            className={cn(illustration, 'object-left sm:left-4')}
          />
          <img
            src="/landing/workspace-pip.webp"
            alt=""
            className={cn(illustration, 'order-last object-right sm:right-4')}
          />
          <div className="sm:hidden">
            <ReleaseLink />
          </div>
        </div>
        <Text
          as="h1"
          id="home-title"
          variant="h1"
          className="mx-auto mt-9 grid w-fit grid-cols-[auto_auto] items-end gap-x-3 font-bold text-[length:min(var(--text-2xl)*1.7,10.4vw)] leading-none sm:mt-0 sm:block sm:text-[length:min(var(--text-2xl)*2.4,6vw)]"
        >
          <span className="col-start-2">Welcome to</span>{' '}
          <span className="relative inline-block">
            <img
              src="/landing/calico.webp"
              alt=""
              width={426}
              height={410}
              className="pointer-events-none absolute bottom-3/4 left-1/2 w-2/3 -translate-x-1/2 select-none"
            />
            <span className="contrast-200">YOUR</span>
          </span>{' '}
          <span>workspace</span>
        </Text>
        <Text
          as="p"
          variant="body"
          tone="muted"
          className="mx-auto mt-6 max-w-xl text-balance sm:w-3/5 sm:text-lg sm:leading-relaxed"
        >
          An open-source home for notes, tasks, files and calendars.{' '}
          <span className="lg:block">Work solo, with your team or with an AI companion.</span>
        </Text>
        <div className="mt-7 flex flex-wrap items-center justify-center gap-3 sm:gap-4">
          {demo ? (
            <a className={primary} href="/demo">
              Try the demo
              <Icon icon={ArrowRight} size="sm" />
            </a>
          ) : null}
          <a className={demo ? secondary : primary} href={`${REPOSITORY}#install`} {...OUTSIDE}>
            <Icon icon={Download} size="sm" />
            Install Nix
          </a>
        </div>
        {demo ? (
          <Text as="p" variant="bodySmall" tone="muted" className="mt-3">
            No account needed. Refresh to start over.
          </Text>
        ) : null}
      </div>
    </section>
  );
}

const tasks = [
  { title: 'Write the launch brief', complete: true, prompt: 'Start with the brief.' },
  { title: 'Review the designs', complete: true, prompt: 'Time to review the designs.' },
  { title: 'Prepare the press kit', complete: false, prompt: 'The press kit is next.' },
  { title: 'Send the launch email', complete: false, prompt: 'Ready to send the news?' },
];

/** A local example. Each check updates Pip's suggestion without starting a chat or a session. */
function LaunchChecklist(): ReactNode {
  const undo = useUndo();
  const [done, setDone] = useState(() => tasks.map((task) => task.complete));
  const completed = done.filter(Boolean).length;
  const next = tasks.find((_, index) => !done[index]);

  function toggle(index: number): void {
    setDone((previous) => previous.map((checked, i) => (i === index ? !checked : checked)));
  }

  return (
    <section
      id="companion"
      aria-labelledby="companion-heading"
      className={cn(
        interior,
        'grid items-center gap-7 border-t border-divider pt-14 pb-22 md:grid-cols-2 md:gap-14 md:py-20',
      )}
    >
      <div>
        <Text as="h2" variant="h1" id="companion-heading" className={sectionTitle}>
          Plan a launch with Pip.
        </Text>
        <Text as="p" variant="body" tone="muted" className={sectionCopy}>
          Your AI companion can read a project brief, suggest next steps and update tasks with your
          approval. Check off a task here to see what Pip suggests next.
        </Text>
        <div className="mt-5 flex items-center gap-3" role="status" aria-label="Pip’s suggestion">
          <img
            src="/pets/gallery.webp"
            width={88}
            height={88}
            loading="lazy"
            className="size-25 shrink-0 object-cover object-left"
            alt="Pip, the owl"
          />
          <Text
            as="p"
            variant="body"
            className="rounded-lg rounded-bl-sm border border-accent/25 bg-accent/8 px-4 py-3 font-semibold text-balance"
          >
            <span className="sr-only">Pip says </span>
            {next?.prompt ?? 'All done. Happy launch day!'}
          </Text>
        </div>
      </div>
      <div className="relative">
        <fieldset className="min-w-0 rounded-lg border border-divider bg-background bg-linear-to-b from-accent/8 to-transparent to-50% p-4 shadow-sm sm:p-7">
          <legend className="sr-only">Try the launch checklist</legend>
          <div className="flex items-center gap-3">
            <Icon icon={ListChecks} size="lg" className="text-accent-text" />
            <Text as="span" variant="h3" className="font-bold">
              Product launch
            </Text>
            <Text
              as="span"
              variant="bodySmall"
              tone="muted"
              className="ml-auto shrink-0 tabular-nums"
            >
              {completed} of {tasks.length}
            </Text>
          </div>
          <div aria-hidden="true" className="mt-4 mb-3 flex gap-1">
            {tasks.map(({ title }, index) => (
              <span
                key={title}
                className={cn(
                  'h-1.5 flex-1 rounded-full transition-colors',
                  index < completed ? 'bg-accent-fill' : 'bg-divider',
                )}
              />
            ))}
          </div>
          {tasks.map(({ title }, index) => (
            <label
              key={title}
              className="flex min-h-(--control-lg) cursor-pointer items-center gap-2 border-b border-divider transition-colors last:border-none hover:bg-accent/6 active:bg-accent/12"
            >
              <Checkbox
                checked={done[index]}
                onChange={() => {
                  toggle(index);
                  undo.push(`${done[index] ? 'Reopened' : 'Completed'} “${title}”`, () => {
                    toggle(index);
                  });
                }}
              />
              <Text
                as="span"
                variant="body"
                tone={done[index] ? 'muted' : 'default'}
                className={done[index] ? 'line-through' : 'font-semibold'}
              >
                {title}
              </Text>
            </label>
          ))}
        </fieldset>
        <div className="absolute inset-x-0 top-full mt-2 flex justify-center">
          <StatusLine />
        </div>
      </div>
    </section>
  );
}

interface Preview {
  readonly id: string;
  readonly label: string;
  readonly icon?: LucideIcon;
  readonly caption: string;
  readonly recording?: boolean;
}

const home: Preview = {
  id: 'homebase',
  label: 'Homebase',
  icon: House,
  caption: 'Pick up the launch board where you left off, or open today’s note.',
};
const featured: readonly Preview[] = [
  home,
  {
    id: 'note',
    label: 'Write',
    icon: FileText,
    recording: true,
    caption: 'Add a goal to the launch brief and keep the timeline beside it.',
  },
  {
    id: 'board',
    label: 'Board',
    icon: Columns3,
    caption: 'See what’s in progress and which tasks are ready for launch.',
  },
  {
    id: 'calendar',
    label: 'Calendar',
    icon: CalendarDays,
    caption: 'See the same tasks on a calendar, arranged by due date.',
  },
  {
    id: 'pet',
    label: 'Companion chat',
    icon: MessageCircle,
    recording: true,
    caption: 'Pip checks the brief, lays out launch week and updates a task after approval.',
  },
  {
    id: 'chart',
    label: 'Chart',
    icon: ChartColumn,
    recording: true,
    caption: 'Count the launch tasks by status and see the tasks behind each bar.',
  },
];
const more: readonly Preview[] = [
  {
    id: 'graph',
    label: 'Graph',
    recording: true,
    caption: 'Follow the links between the brief, the launch tasks and the chat with Pip.',
  },
  {
    id: 'artifact',
    label: 'Artifact',
    recording: true,
    caption: 'Change a budget figure and watch the totals and chart update.',
  },

  {
    id: 'search',
    label: 'Search',
    caption: 'Find the brief, a task or a conversation by searching for “launch”.',
  },
  {
    id: 'list',
    label: 'List',
    caption: 'Review the launch tasks and their priorities in one list.',
  },
  {
    id: 'timeline',
    label: 'Timeline',
    caption: 'See how the work leading up to launch fits together.',
  },
  {
    id: 'sheet',
    label: 'Spreadsheet',
    caption: 'Compare task details side by side and edit them in the grid.',
  },
  { id: 'gallery', label: 'Gallery', caption: 'Browse the launch tasks as a gallery of cards.' },
  { id: 'checklist', label: 'Checklist', caption: 'Check off tasks as you finish them.' },
  { id: 'outline', label: 'Outline', caption: 'Expand a task to see the work underneath it.' },
  { id: 'form', label: 'Form', caption: 'Add tasks to the project with a quick form.' },
  { id: 'drive', label: 'Drive', caption: 'Browse project files from the workspace.' },
  { id: 'guided', label: 'Interactive form', caption: 'Collect a response one page at a time.' },
  {
    id: 'custom',
    label: 'Custom view',
    caption: 'Combine task totals and a chart in a custom view.',
  },
  { id: 'matrix', label: 'Matrix', caption: 'Sort personal tasks by urgency and importance.' },
  {
    id: 'habits',
    label: 'Habit tracker',
    caption: 'Track daily habits and see the week at a glance.',
  },
];

const views = [...featured, ...more];
const previewControl = cn(
  'inline-flex min-h-(--control-lg) min-w-(--control-lg) cursor-pointer items-center justify-center gap-2 rounded-md font-semibold text-muted transition-colors aria-pressed:bg-accent/14 aria-pressed:text-accent-text',
  inkWashStates,
  focusRing,
);

function WorkspacePreview({ dark }: { readonly dark: boolean }): ReactNode {
  const [current, setCurrent] = useState(home);
  const [play, setPlay] = useState<boolean | null>(null);
  const [mobile, setMobile] = useState<boolean | null>(null);
  const narrow = !useMediaQuery('(min-width: 640px)');
  const showFeatured = useMediaQuery('(min-width: 1024px)');
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)');
  const phone = mobile ?? narrow;
  const choices = showFeatured ? more : views;
  const playing = play ?? !reduced;
  const suffix = `${phone ? '-phone' : ''}${dark ? '-dark' : ''}`;
  const source = current.recording
    ? `/landing/${current.id}${suffix}${playing ? '.gif' : '-still.webp'}`
    : `/landing/view-${current.id}${suffix}.avif`;

  return (
    <section
      id="workspace"
      aria-label="Workspace preview"
      className="scroll-mt-4 bg-linear-to-b from-accent/10 to-background to-65%"
    >
      <figure className={cn(interior, 'pb-12 sm:pb-20')}>
        <div className="rounded-lg border border-divider bg-surface p-2 shadow-lg sm:p-3">
          <div className="mb-2 flex items-center justify-between gap-2 sm:mb-3">
            {showFeatured ? (
              <div className="flex items-center gap-1" role="group" aria-label="Featured views">
                {featured.map((view) => (
                  <button
                    key={view.id}
                    type="button"
                    aria-pressed={view.id === current.id}
                    aria-controls="work-screen"
                    className={cn(previewControl, 'px-2 xl:px-4')}
                    onClick={() => {
                      setCurrent(view);
                    }}
                  >
                    {view.icon ? <Icon icon={view.icon} size="sm" /> : null}
                    {view.label}
                  </button>
                ))}
              </div>
            ) : null}
            <Select
              aria-label="Workspace view"
              aria-controls="work-screen"
              className="w-auto lg:mr-auto"
              controlClassName="min-h-(--control-lg) border-divider font-semibold lg:border-transparent lg:bg-transparent lg:text-muted"
              value={choices.includes(current) ? current.id : ''}
              onChange={(event) => {
                setCurrent(views.find((view) => view.id === event.target.value) ?? home);
              }}
            >
              {showFeatured ? (
                <option value="" disabled>
                  More views
                </option>
              ) : null}
              {choices.map(({ id, label }) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </Select>
            <div
              className="flex shrink-0 items-center gap-1"
              role="group"
              aria-label="Preview controls"
            >
              {current.recording ? (
                <button
                  type="button"
                  className={previewControl}
                  aria-controls="work-screen"
                  aria-label={playing ? 'Stop animation' : 'Play animation'}
                  title={playing ? 'Stop animation' : 'Play animation'}
                  onClick={() => {
                    setPlay(!playing);
                  }}
                >
                  <Icon icon={playing ? Pause : Play} size="sm" />
                </button>
              ) : null}
              <button
                type="button"
                aria-label="Desktop"
                title="Desktop"
                aria-pressed={!phone}
                className={previewControl}
                onClick={() => {
                  setMobile(false);
                }}
              >
                <Icon icon={Monitor} />
              </button>
              <button
                type="button"
                aria-label="Mobile"
                title="Mobile"
                aria-pressed={phone}
                className={previewControl}
                onClick={() => {
                  setMobile(true);
                }}
              >
                <Icon icon={Smartphone} />
              </button>
            </div>
          </div>
          <div id="work-screen">
            <img
              src={source}
              alt={`${current.label} in the ${phone ? 'mobile' : 'desktop'} workspace`}
              width={phone ? 390 : 1200}
              height={phone ? 844 : 760}
              className={cn(
                'mx-auto w-full rounded-md border border-divider bg-background',
                phone && 'max-w-sm',
              )}
            />
          </div>
        </div>
        <Text
          as="figcaption"
          variant="body"
          tone="muted"
          aria-live="polite"
          className="mx-auto mt-7 max-w-2xl text-center text-balance"
        >
          {current.caption}
        </Text>
      </figure>
    </section>
  );
}

/** The public homepage is optional. Sign-in and the demo stay under the install's own controls. */
export function LandingPage({ onSignIn, demo }: LandingPageProps): ReactNode {
  const theme = useTheme();

  return (
    <div id="intro" className="min-h-dvh bg-background font-body text-md text-foreground">
      <Header onSignIn={onSignIn} theme={theme} />
      <main>
        <Introduction demo={demo} />
        <WorkspacePreview dark={theme.ground === 'dark'} />
        {/* Keep the sample tasks out of the signed-in workspace's undo history. */}
        <UndoProvider>
          <LaunchChecklist />
        </UndoProvider>
        <section
          id="portability"
          aria-labelledby="portability-heading"
          className="border-y border-divider bg-surface"
        >
          <div className={cn(interior, 'grid gap-8 py-14 md:grid-cols-3 md:gap-12 md:py-20')}>
            <Text as="h2" variant="h1" id="portability-heading" className={sectionTitle}>
              Take your work with you.
            </Text>
            <div>
              <Text as="h3" variant="h4" className="flex items-center gap-2 font-bold">
                <Icon icon={FileInput} className="text-accent-text" />
                Import
              </Text>
              <Text as="p" variant="body" tone="muted" className="mt-2">
                Bring in an Obsidian vault with its folders and attachments, or start with Markdown,
                Word, PDF or CSV files.
              </Text>
            </div>
            <div>
              <Text as="h3" variant="h4" className="flex items-center gap-2 font-bold">
                <Icon icon={FileOutput} className="text-accent-text" />
                Export
              </Text>
              <Text as="p" variant="body" tone="muted" className="mt-2">
                Save a page as Markdown, PDF or Word. Keep a whole project in a lossless{' '}
                <code>.nix</code> archive.
              </Text>
            </div>
          </div>
        </section>
        <section
          id="publishing"
          aria-labelledby="pub-heading"
          className={cn(
            interior,
            'grid items-center gap-8 py-14 md:grid-cols-2 md:gap-14 md:py-20',
          )}
        >
          <div>
            <Text as="h2" variant="h1" id="pub-heading" className={sectionTitle}>
              Publish your notes as a website.
            </Text>
            <Text as="p" variant="body" tone="muted" className={sectionCopy}>
              Choose a page and the subpages you want to share. Nix builds a searchable site with
              the same structure. Keep editing in your workspace and publish updates when you’re
              ready.
            </Text>
            <a className={cn(link, 'mt-3 text-accent-text')} href={PUBLISHING_GUIDE} {...OUTSIDE}>
              Read the publishing guide
              <Icon icon={ArrowUpRight} size="sm" />
            </a>
          </div>
          <a
            href={DOCS}
            className={cn(
              'group overflow-hidden rounded-lg border border-divider bg-surface shadow-sm transition-colors hover:border-accent-text active:bg-accent/12',
              focusRing,
            )}
            {...OUTSIDE}
          >
            <img
              src={
                theme.ground === 'dark'
                  ? '/landing/published-docs-dark.webp'
                  : '/landing/published-docs.webp'
              }
              className="w-full"
              width={1060}
              height={680}
              loading="lazy"
              alt=""
            />
            <span className="flex min-h-(--control-lg) items-center justify-between gap-2 border-t border-divider px-4 py-2">
              <Text as="span" variant="bodySmall" className="font-semibold group-hover:underline">
                Explore the live Nix docs
              </Text>
              <Icon icon={ArrowUpRight} size="sm" />
            </span>
          </a>
        </section>
      </main>
      <footer className="border-t border-divider">
        <div className={cn(interior, 'flex flex-wrap items-center justify-between gap-4 py-7')}>
          <Text as="span" variant="bodySmall" tone="muted">
            Nixsites · Open source under AGPL-3.0
          </Text>
          <nav className="flex flex-wrap items-center gap-x-4 sm:gap-x-6" aria-label="Resources">
            <a href={DOCS} className={link} {...OUTSIDE}>
              Docs
              <Icon icon={ArrowUpRight} size="sm" />
            </a>
            <a href={REPOSITORY} className={link} {...OUTSIDE}>
              Star on GitHub
              <Icon icon={ArrowUpRight} size="sm" />
            </a>
            <a href={SUPPORT} className={link} {...OUTSIDE}>
              Buy me a coffee
              <Icon icon={ArrowUpRight} size="sm" />
            </a>
          </nav>
        </div>
      </footer>
    </div>
  );
}
