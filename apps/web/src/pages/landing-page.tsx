import {
  Blocks,
  ChartColumn,
  FileText,
  MessageCircle,
  Monitor,
  Moon,
  Network,
  Smartphone,
  Sun,
  type LucideIcon,
} from 'lucide-react';
import { useState, useSyncExternalStore, type ReactNode } from 'react';

import { selectIsBusy, useSessionStore } from '@nix/web-foundation/lib/session-store';
import { useTheme, type Theme } from '@nix/web-foundation/theme/use-theme';

import './landing-page.css';

export interface LandingPageProps {
  /** Starts the redirect to the identity provider. */
  readonly onSignIn: () => void;
  /** Whether this install offers `/demo`. */
  readonly demo: boolean;
}

const REPOSITORY = 'https://github.com/sianachi/nixsites';
const DOCS = 'https://nix.nixsites.com/';
const PUBLISHING_GUIDE = `${DOCS}sites/publishing/`;
const OUTSIDE = { target: '_blank', rel: 'noopener noreferrer' } as const;

const Out = (): ReactNode => (
  <span aria-hidden="true" className="out">
    ↗
  </span>
);

/**
 * The recordings of one workspace; each is a short looping GIF with a still beside it, in the light
 * and the dark theme. Retaken from the demo by `pnpm --filter @nix/web capture:landing-gifs`.
 */
const STAGE: readonly {
  readonly id: string;
  readonly label: string;
  readonly icon: LucideIcon;
  readonly caption: string;
  readonly alt: string;
  /** What the phone recording shows when it differs from the desktop one. */
  readonly phoneAlt?: string;
}[] = [
  {
    id: 'note',
    label: 'Write',
    icon: FileText,
    caption: 'Add a launch-day goal to the brief.',
    alt: 'A new goal is typed into the launch brief: Send the launch email on Friday.',
  },
  {
    id: 'pet',
    label: 'Pet chat',
    icon: MessageCircle,
    caption:
      'Ask your pet: it answers from your notes, draws a table and asks before it changes anything.',
    alt: 'The pet Pip answers what could slip before launch with links to three notes, lays out launch week as a table, then sets a task to In progress after approval.',
  },
  {
    id: 'artifact',
    label: 'Artifact',
    icon: Blocks,
    caption: 'Keep a working tool your pet made: change a figure and the rest follows.',
    alt: 'In the launch budget artifact, the amounts for the launch video and events are changed; the planned spend, what is left and the chart update.',
  },
  {
    id: 'graph',
    label: 'Graph',
    icon: Network,
    caption: 'See how your notes link to each other.',
    alt: 'The workspace graph zooms in; pointing at Launch brief, then Beta tester outreach, picks out each note and its links.',
    phoneAlt: 'The workspace graph zooms in on the notes around the launch brief.',
  },
  {
    id: 'chart',
    label: 'Chart',
    icon: ChartColumn,
    caption: 'Count the launch tasks by status.',
    alt: 'The chart of launch tasks by status switches from bars to columns to a pie; choosing In progress lists its four tasks.',
  },
];

/**
 * The other views, one still each: /landing/view-<id>.avif and view-<id>-phone.avif, with a
 * -dark twin of both for the dark theme.
 */
const MORE: readonly (readonly [id: string, label: string])[] = [
  ['homebase', 'Homebase'],
  ['search', 'Search'],
  ['graph', 'Graph'],
  ['list', 'List'],
  ['timeline', 'Timeline'],
  ['sheet', 'Spreadsheet'],
  ['gallery', 'Gallery'],
  ['checklist', 'Checklist'],
  ['matrix', 'Matrix'],
  ['outline', 'Outline'],
  ['chart', 'Chart'],
  ['form', 'Form'],
  ['smart', 'Smart list'],
  ['drive', 'Drive'],
  ['guided', 'Interactive form'],
  ['custom', 'Custom view'],
  ['habits', 'Habit tracker'],
  ['artifact', 'Artifact'],
];

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

function usePrefersReducedMotion(): boolean {
  const media = typeof matchMedia === 'function' ? matchMedia(REDUCED_MOTION) : null;
  return useSyncExternalStore(
    (notify) => {
      media?.addEventListener('change', notify);
      return () => media?.removeEventListener('change', notify);
    },
    () => media?.matches ?? false,
    () => false,
  );
}

/** One workspace in five recordings, each on a desktop and a phone. A phone shows the phone one alone. */
function Workstage({ dark }: { readonly dark: boolean }): ReactNode {
  const [view, setView] = useState('pet');
  // null until the person chooses: the recordings play unless the device asks for less motion.
  const [chosen, setChosen] = useState<boolean | null>(null);
  const reduced = usePrefersReducedMotion();
  const playing = chosen ?? !reduced;
  const current = STAGE.find((entry) => entry.id === view) ?? STAGE[0];
  if (current === undefined) return null;
  const source = (suffix: string): string =>
    `/landing/${current.id}${suffix}${dark ? '-dark' : ''}${playing ? '.gif' : '-still.webp'}`;

  return (
    <section className="workstage" id="workspace" aria-labelledby="work-heading">
      <div className="stagecopy">
        <div>
          <h2 id="work-heading">Product launch</h2>
          <p aria-live="polite">{current.caption}</p>
        </div>
        <div className="stage-controls">
          <div className="switches" role="group" aria-label="Recording">
            {STAGE.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className="switch"
                aria-pressed={entry.id === current.id}
                aria-controls="work-screen"
                onClick={() => {
                  setView(entry.id);
                }}
              >
                <entry.icon aria-hidden="true" />
                {entry.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="motion-toggle"
            aria-controls="work-screen"
            onClick={() => {
              setChosen(!playing);
            }}
          >
            {playing ? 'Stop GIFs' : 'Play GIFs'}
          </button>
        </div>
      </div>
      <div className="recordings" id="work-screen">
        <figure className="device desktop-device">
          <figcaption className="device-label">
            <Monitor aria-hidden="true" />
            Desktop
          </figcaption>
          <div className="capture">
            <div className="capture-head">
              <img src="/landing/brand.webp" width={16} height={16} alt="" />
              Northwind Studio <span aria-hidden="true">/</span> <strong>Product launch</strong>
            </div>
            {/* Lazy, so a phone, where this capture is hidden, never downloads it. */}
            <img
              className="screen"
              src={source('')}
              width={760}
              height={570}
              loading="lazy"
              alt={current.alt}
            />
          </div>
        </figure>
        <figure className="device mobile-device">
          <figcaption className="device-label">
            <Smartphone aria-hidden="true" />
            Mobile
          </figcaption>
          <div className="capture handset">
            <img
              className="screen"
              src={source('-phone')}
              width={340}
              height={736}
              alt={current.phoneAlt ?? current.alt}
            />
          </div>
        </figure>
      </div>
    </section>
  );
}

function MoreViews({ dark }: { readonly dark: boolean }): ReactNode {
  const [id, setId] = useState('homebase');
  const label = MORE.find(([entry]) => entry === id)?.[1] ?? '';
  const twin = dark ? '-dark' : '';
  return (
    <details className="more">
      <summary>Explore more workspace views</summary>
      <div className="more-inner">
        <label>
          Workspace view
          <select
            value={id}
            onChange={(event) => {
              setId(event.target.value);
            }}
          >
            {MORE.map(([entry, name]) => (
              <option key={entry} value={entry}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <div className="recordings">
          <figure className="device desktop-device">
            <figcaption className="device-label">Desktop</figcaption>
            <img
              className="more-shot"
              src={`/landing/view-${id}${twin}.avif`}
              width={720}
              height={450}
              loading="lazy"
              alt={`${label} in the desktop workspace`}
            />
          </figure>
          <figure className="device mobile-device more-mobile">
            <figcaption className="device-label">Mobile</figcaption>
            <img
              className="more-shot"
              src={`/landing/view-${id}-phone${twin}.avif`}
              width={340}
              height={736}
              loading="lazy"
              alt={`${label} in the mobile workspace`}
            />
          </figure>
        </div>
      </div>
    </details>
  );
}

/**
 * Starts in the device's appearance; a press chooses the other one and the choice is kept. Sun and
 * moon sit side by side and the marker slides to the one in use.
 */
function ThemeSwitch({ ground, palette, setTheme }: Theme): ReactNode {
  const next = ground === 'dark' ? 'light' : 'dark';
  return (
    <button
      type="button"
      className="theme-switch"
      data-ground={ground}
      aria-label={`Switch to ${next} theme`}
      title={`Switch to ${next} theme`}
      onClick={() => {
        setTheme(next, palette);
      }}
    >
      <span className="thumb" aria-hidden="true" />
      <Sun aria-hidden="true" />
      <Moon aria-hidden="true" />
    </button>
  );
}

/**
 * The front door for an install that turns it on (`landing` in web-config.json), after the
 * homepage design. Shown only to an anonymous visitor at `/`; a deep link still gets sign-in.
 */
export function LandingPage({ onSignIn, demo }: LandingPageProps): ReactNode {
  const isBusy = useSessionStore(selectIsBusy);
  // One reading of the theme for the whole page: the switch and the recordings must agree.
  const theme = useTheme();
  const dark = theme.ground === 'dark';

  return (
    <div className="nx-home">
      <header className="mast">
        <div className="interior topbar">
          <a className="wordmark" href="#intro">
            <img src="/landing/brand.webp" width={28} height={28} alt="" />
            Nix
          </a>
          <nav className="topnav" aria-label="Site navigation">
            <a href="#workspace">Workspace</a>
            <a href="#portability">Import &amp; export</a>
            <a href="#publishing">Publishing</a>
            <a href={DOCS} {...OUTSIDE}>
              Docs
              <Out />
            </a>
            <ThemeSwitch {...theme} />
            <button type="button" className="action signin" onClick={onSignIn} disabled={isBusy}>
              {isBusy ? 'Redirecting…' : 'Sign in'}
            </button>
          </nav>
        </div>
      </header>
      <main>
        <div className="interior">
          <section className="hero" id="intro" aria-label="Nix workspace">
            <h1>
              Welcome to <span>Nixsites</span>
            </h1>
            <div>
              <p className="intro">
                A self-hosted workspace for your notes, tasks, and projects. Write the brief, track
                the work, and see what’s due.
              </p>
              <div className="actions">
                {demo ? (
                  <a className="action primary" href="/demo">
                    Try the demo
                  </a>
                ) : null}
                <a className="action" href={`${REPOSITORY}#install`} {...OUTSIDE}>
                  Install Nix
                </a>
              </div>
              {demo ? (
                <p className="fine">No account needed for the demo. Refresh to start over.</p>
              ) : null}
            </div>
          </section>
          <Workstage dark={dark} />
          <MoreViews dark={dark} />
          <section className="feature" id="portability" aria-labelledby="portability-heading">
            <h2 id="portability-heading" className="sh">
              Import and export your work.
            </h2>
            <dl className="formats">
              <div className="formats-row">
                <dt>Import</dt>
                <dd>
                  <strong>Obsidian or Markdown</strong>
                  Bring in your notes, folders, and attachments.
                </dd>
              </div>
              <div className="formats-row">
                <dt>Export</dt>
                <dd>
                  <strong>A single page or a whole project</strong>
                  Choose Markdown, PDF, Word, or a lossless <code>.nix</code> archive.
                </dd>
              </div>
            </dl>
          </section>
        </div>
        <section className="sourceband" id="publishing" aria-labelledby="pub-heading">
          <div className="interior pub">
            <div className="pub-head">
              <div>
                <p className="overline">Publishing</p>
                <h2 id="pub-heading" className="sh">
                  Publish your project docs.
                </h2>
                <p className="blurb">
                  A page and its children become a public site. We publish the Nix docs this way.
                </p>
              </div>
              <a className="textlink" href={PUBLISHING_GUIDE} {...OUTSIDE}>
                Read the published guide
                <Out />
              </a>
            </div>
            <div className="pair">
              <div>
                <p className="pane-label">In the workspace</p>
                <div className="tree" role="group" aria-label="Documentation tree">
                  <div className="treerow">
                    <span className="node" aria-hidden="true">
                      ▾
                    </span>
                    <b>Nix</b>
                  </div>
                  <ul>
                    <li>
                      <div className="treerow">
                        <span className="node" aria-hidden="true">
                          ▾
                        </span>
                        <b>Sites</b>
                      </div>
                      <ul>
                        <li className="treerow selected-doc">Publishing</li>
                        <li className="treerow">What a site contains</li>
                        <li className="treerow">Hostnames and DNS</li>
                      </ul>
                    </li>
                  </ul>
                </div>
              </div>
              <span className="direction" aria-hidden="true">
                →
              </span>
              <figure>
                <figcaption className="pane-label">On nix.nixsites.com</figcaption>
                <a className="public-shot" href={PUBLISHING_GUIDE} {...OUTSIDE}>
                  <img
                    src="/landing/published.webp"
                    width={1105}
                    height={575}
                    loading="lazy"
                    alt="Public Nix documentation with the Publishing article open under Sites"
                  />
                </a>
              </figure>
            </div>
          </div>
        </section>
      </main>
      <footer className="interior foot">
        <span>Nix · Open source under AGPL-3.0</span>
        <a href={REPOSITORY} {...OUTSIDE}>
          Star on GitHub <Out />
        </a>
      </footer>
    </div>
  );
}
