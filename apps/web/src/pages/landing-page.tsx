import { Button, Icon, Select, Text, cn, focusRing, inkWashStates } from '@nix/ui';
import {
  ArrowRight,
  ArrowUpRight,
  CalendarDays,
  ChartColumn,
  Check,
  Columns3,
  Download,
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
import { useId, useState, type ReactNode } from 'react';

import { useMediaQuery } from '@nix/web-foundation/layout/viewport';
import { selectIsBusy, useSessionStore } from '@nix/web-foundation/lib/session-store';
import { useTheme, type Theme } from '@nix/web-foundation/theme/use-theme';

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
  'inline-flex min-h-(--control-lg) items-center gap-1 font-semibold hover:underline underline-offset-4',
  focusRing,
);
const action = cn(
  'inline-flex min-h-(--control-lg) items-center justify-center gap-2 rounded-md px-3 py-3 sm:gap-3 sm:px-6 font-bold',
  focusRing,
);
const primary = cn(
  action,
  'bg-accent-fill text-background hover:bg-accent-fill-hover active:bg-accent-fill-pressed',
);
const secondary = cn(action, 'border border-divider bg-background', inkWashStates);

function ThemeSwitch({ ground, palette, setTheme }: Theme): ReactNode {
  const next = ground === 'dark' ? 'light' : 'dark';
  return (
    <button
      type="button"
      className={cn(
        'inline-flex size-(--control-lg) cursor-pointer items-center justify-center rounded-full sm:w-auto',
        focusRing,
      )}
      aria-label={`Switch to ${next} theme`}
      title={`Switch to ${next} theme`}
      onClick={() => {
        setTheme(next, palette);
      }}
    >
      <Icon icon={next === 'light' ? Sun : Moon} className="sm:hidden" />
      <span className="hidden items-center rounded-full border border-divider bg-surface p-1 text-muted sm:flex">
        {[Sun, Moon].map((glyph, index) => (
          <span
            key={index}
            className={cn(
              'grid size-9 place-items-center rounded-full',
              (ground === 'dark' ? index === 1 : index === 0) &&
                'bg-background text-accent-text shadow-sm',
            )}
          >
            <Icon icon={glyph} size="sm" />
          </span>
        ))}
      </span>
    </button>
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
  const pattern = useId();
  const [done, setDone] = useState(() => tasks.map((task) => task.complete));
  const completed = done.filter(Boolean).length;
  const next = tasks.find((_, index) => !done[index]);

  return (
    <div className="relative isolate mx-auto flex w-full max-w-xl justify-center pt-12 pb-22 sm:pt-16 sm:pb-24">
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 size-full text-accent/35 mask-radial-from-50% mask-radial-to-75%"
      >
        <defs>
          <pattern id={pattern} width="15" height="15" patternUnits="userSpaceOnUse">
            <circle cx="3" cy="3" r="1" fill="currentColor" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill={`url(#${pattern})`} />
      </svg>
      <div className="relative w-9/10 max-w-sm sm:w-3/4">
        <div
          aria-hidden="true"
          className="absolute inset-0 -z-10 translate-x-3 -translate-y-2 -rotate-6 rounded-lg bg-accent"
        >
          <div className="absolute -top-7 left-0 h-12 w-2/5 rounded-t-lg bg-accent" />
        </div>
        <fieldset className="min-w-0 rotate-2 rounded-lg border border-accent/25 bg-background px-4 pt-5 pb-8 shadow-lg sm:px-8">
          <legend className="sr-only">Try the launch checklist</legend>
          <div className="flex items-center gap-3">
            <Icon icon={ListChecks} size="lg" className="hidden text-accent-text sm:block" />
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
                  'h-1.5 flex-1 rounded-full',
                  index < completed ? 'bg-accent-fill' : 'bg-divider',
                )}
              />
            ))}
          </div>
          {tasks.map(({ title }, index) => (
            <label
              key={title}
              className="group flex min-h-(--control-lg) cursor-pointer items-center gap-3 border-b border-divider last:border-none"
            >
              <input
                type="checkbox"
                className="peer sr-only"
                checked={done[index]}
                onChange={() => {
                  setDone((previous) =>
                    previous.map((checked, i) => (i === index ? !checked : checked)),
                  );
                }}
              />
              <span
                aria-hidden="true"
                className="grid size-5.5 shrink-0 place-items-center rounded-sm border border-muted text-background group-hover:border-accent peer-checked:border-accent-fill peer-checked:bg-accent-fill peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent"
              >
                {done[index] ? <Icon icon={Check} size="sm" /> : null}
              </span>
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
        <div className="pointer-events-none absolute -right-4 -bottom-18 flex items-center sm:-right-14">
          <Text
            as="p"
            role="status"
            variant="body"
            className="rounded-lg rounded-br-sm border border-accent/25 bg-background px-3 py-2 text-balance font-semibold shadow-md sm:px-4 sm:py-3"
          >
            <span className="sr-only">Pip says </span>
            {next?.prompt ?? 'All done. Happy launch day!'}
          </Text>
          {/* Pip is the first square portrait in the app's pet gallery. */}
          <img
            src="/pets/gallery.webp"
            width={112}
            height={112}
            className="size-24 shrink-0 object-cover object-left sm:size-32"
            alt="Pip, the owl"
          />
        </div>
      </div>
    </div>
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
  'inline-flex min-h-(--control-lg) min-w-(--control-lg) cursor-pointer items-center justify-center gap-2 rounded-md font-semibold text-muted aria-pressed:bg-accent/15 aria-pressed:text-accent-text',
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
      className={cn(interior, 'scroll-mt-4 pb-16 sm:pb-24')}
    >
      <div className="mb-4 flex items-center justify-between gap-2">
        {showFeatured ? (
          <div className="flex items-center gap-1" role="group" aria-label="Featured views">
            {featured.map((view) => (
              <button
                key={view.id}
                type="button"
                aria-pressed={view.id === current.id}
                aria-controls="work-screen"
                className={cn(previewControl, 'px-3')}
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
          controlClassName="min-h-(--control-lg) font-semibold"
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
        <div className="flex items-center gap-1" role="group" aria-label="Preview controls">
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
      <figure id="work-screen">
        <div className="rounded-lg border border-divider bg-surface p-2 sm:p-3">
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
        <Text
          as="figcaption"
          variant="body"
          tone="muted"
          aria-live="polite"
          className="mx-auto mt-4 max-w-2xl text-center text-balance"
        >
          {current.caption}
        </Text>
      </figure>
    </section>
  );
}

/** The public homepage is optional. Sign-in and the demo stay under the install's own controls. */
export function LandingPage({ onSignIn, demo }: LandingPageProps): ReactNode {
  const [menuOpen, setMenuOpen] = useState(false);
  const isBusy = useSessionStore(selectIsBusy);
  const theme = useTheme();
  return (
    <div id="intro" className="min-h-dvh bg-background font-body text-md text-foreground">
      <header className="border-b border-divider">
        <div
          className={cn(
            interior,
            'flex min-h-21 flex-wrap items-center justify-between px-3 py-4 sm:gap-3 sm:px-10',
          )}
        >
          <a
            className={cn('inline-flex min-h-(--control-lg) items-center gap-2', focusRing)}
            href="#intro"
          >
            <img
              src="/landing/brand.webp"
              className="size-8 sm:size-10"
              width={34}
              height={34}
              alt=""
            />
            <Text as="span" variant="h3" className="font-bold whitespace-nowrap">
              Nixsites
            </Text>
          </a>

          <div className="flex items-center sm:gap-5 lg:order-2">
            <ThemeSwitch {...theme} />
            <Button
              type="button"
              variant="secondary"
              className="cursor-pointer px-2 font-bold whitespace-nowrap sm:px-5"
              onClick={onSignIn}
              disabled={isBusy}
            >
              {isBusy ? 'Redirecting…' : 'Sign in'}
            </Button>
            <Button
              type="button"
              variant="subtle"
              className="size-(--control-lg) lg:hidden"
              aria-label="Site menu"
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
              'order-last w-full flex-wrap items-center justify-center gap-x-6 pb-3 lg:order-1 lg:flex lg:w-auto lg:gap-8 lg:pb-0',
              menuOpen ? 'flex' : 'hidden',
            )}
            aria-label="Site navigation"
          >
            <a href="#workspace" className={link}>
              Workspace
            </a>
            <a href="#portability" className={link}>
              Import &amp; export
            </a>
            <a href="#publishing" className={link}>
              Publishing
            </a>
            <a href={DOCS} className={link} {...OUTSIDE}>
              Docs
              <Icon icon={ArrowUpRight} size="sm" />
            </a>
          </nav>
        </div>
      </header>
      <main>
        <section
          className={cn(
            interior,
            'grid items-center gap-6 py-10 sm:py-14 lg:grid-cols-2 lg:py-12 xl:py-14',
          )}
          aria-labelledby="home-title"
        >
          <div className="mx-auto max-w-xl text-center lg:mx-0 lg:text-left">
            <Text
              as="h1"
              id="home-title"
              variant="h1"
              className="font-bold text-balance text-[length:min(var(--text-2xl)*1.4,11.5vw)] sm:text-[length:calc(var(--text-2xl)*2)] xl:text-[length:calc(var(--text-2xl)*2.5)] leading-none"
            >
              Your workspace,
              <br /> self-hosted.
            </Text>
            <Text
              as="p"
              variant="body"
              tone="muted"
              className="mx-auto mt-6 max-w-md text-pretty sm:text-lg sm:leading-relaxed lg:mx-0"
            >
              Nix brings your notes, tasks, and calendars together in one open-source app. Work
              solo, with your team, or with an AI companion.
            </Text>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-2 sm:gap-3 lg:justify-start">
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
          <LaunchChecklist />
        </section>
        <WorkspacePreview dark={theme.ground === 'dark'} />
        <section
          id="portability"
          aria-labelledby="portability-heading"
          className="border-y border-divider bg-surface"
        >
          <div className={cn(interior, 'grid items-center gap-8 py-14 md:grid-cols-2 md:py-24')}>
            <Text
              as="h2"
              variant="h1"
              id="portability-heading"
              className="max-w-sm font-bold text-balance"
            >
              Bring your notes. Take them with you.
            </Text>
            <dl className="divide-y divide-divider">
              <div className="pb-6">
                <Text as="dt" variant="h4" className="font-bold">
                  Import
                </Text>
                <Text as="dd" variant="body" tone="muted" className="mt-2">
                  Bring in an Obsidian vault with its folders and attachments, or start with
                  Markdown, Word, PDF, or CSV files.
                </Text>
              </div>
              <div className="pt-6">
                <Text as="dt" variant="h4" className="font-bold">
                  Export
                </Text>
                <Text as="dd" variant="body" tone="muted" className="mt-2">
                  Save a page as Markdown, PDF, or Word. Keep a whole project in a lossless{' '}
                  <code>.nix</code> archive.
                </Text>
              </div>
            </dl>
          </div>
        </section>
        <section
          id="publishing"
          aria-labelledby="pub-heading"
          className={cn(interior, 'grid items-center gap-8 py-14 md:grid-cols-2 md:py-24')}
        >
          <div>
            <Text as="h2" variant="h1" id="pub-heading" className="max-w-md font-bold text-balance">
              Publish your notes as a website.
            </Text>
            <Text as="p" variant="body" tone="muted" className="mt-5 max-w-md">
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
              'group overflow-hidden rounded-lg border border-divider bg-surface hover:border-accent-text',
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
            Nix · Open source under AGPL-3.0
          </Text>
          <nav className="flex flex-wrap items-center gap-x-6" aria-label="Resources">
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
