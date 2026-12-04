import { Duotone, Icon as UiIcon, Tabs as UiTabs, Tag, Text, cn, focusRing } from '@nix/ui';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Bell,
  BookOpen,
  Bookmark,
  Calendar,
  Camera,
  ChartColumn,
  Check,
  Clock,
  File,
  Flag,
  Folder,
  Globe,
  Heart,
  House,
  Info,
  Lightbulb,
  Link as LinkIcon,
  Lock,
  Mail,
  MapPin,
  Minus,
  Moon,
  Phone,
  Plus,
  Search,
  Settings,
  Star,
  Sun,
  Tag as TagIcon,
  Target,
  Trophy,
  User,
  Users,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { files as fileResources } from '@nix/api-client';
import { useContext, useEffect, useState, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router';

import { useOptionalApiClient } from '@nix/web-platform/api/api-client-provider';
import { useFileImagePreview } from '@nix/web-collections/properties/inputs/use-file-image-preview';
import { PetMessageText } from '../pets/pet-message-text';
import type { ContractProps } from './contracts';
import type { IconName } from './icon-names';
import { OpenUiScope } from './scope';

const ITEM_ID = /^[a-f0-9-]{36}$/;

const SPACE = { s: 'h-2', m: 'h-4', l: 'h-8' } as const;
const GAP = { s: 'gap-2', m: 'gap-3', l: 'gap-5' } as const;
const BACKGROUND = {
  none: '',
  surface: 'bg-surface',
  muted: 'bg-foreground/5',
  accent: 'bg-accent/10',
} as const;
const SPLIT = {
  equal: 'md:grid-cols-2',
  left: 'md:grid-cols-3 md:[&>:first-child]:col-span-2',
  right: 'md:grid-cols-3 md:[&>:last-child]:col-span-2',
} as const;
const ALIGN = { start: 'text-left', center: 'text-center', end: 'text-right' } as const;
const MEDIA_SIZE = { s: 'max-w-48', m: 'max-w-96', l: 'max-w-2xl', full: 'w-full' } as const;
const ICON_SIZE = { s: 'sm', m: 'md', l: 'lg' } as const;
const HEADING = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const;

/** The glyph for each name `Icon` accepts; a test keeps this and `ICON_NAMES` the same list. */
export const ICONS: Record<IconName, LucideIcon> = {
  check: Check,
  x: X,
  plus: Plus,
  minus: Minus,
  star: Star,
  heart: Heart,
  info: Info,
  alert: AlertTriangle,
  calendar: Calendar,
  clock: Clock,
  mail: Mail,
  phone: Phone,
  home: House,
  user: User,
  users: Users,
  file: File,
  folder: Folder,
  link: LinkIcon,
  search: Search,
  settings: Settings,
  tag: TagIcon,
  flag: Flag,
  bookmark: Bookmark,
  bell: Bell,
  lightbulb: Lightbulb,
  target: Target,
  trophy: Trophy,
  chart: ChartColumn,
  book: BookOpen,
  camera: Camera,
  'map-pin': MapPin,
  lock: Lock,
  globe: Globe,
  zap: Zap,
  sun: Sun,
  moon: Moon,
  'arrow-right': ArrowRight,
  'arrow-left': ArrowLeft,
  'arrow-up': ArrowUp,
  'arrow-down': ArrowDown,
};

/** The list prop as given, or empty (a query's value is null until it loads). */
function list<T>(value: readonly T[] | null | undefined): readonly T[] {
  return Array.isArray(value) ? (value as readonly T[]) : [];
}

export const Section = ({
  background,
  children,
}: {
  readonly background: ContractProps<'Section'>['background'];
  readonly children: ReactNode;
}): ReactNode => (
  <section
    className={cn('flex min-w-0 flex-col gap-3 rounded-md p-3', BACKGROUND[background ?? 'none'])}
  >
    {children}
  </section>
);

export const Columns = ({
  split,
  gap,
  children,
}: Pick<ContractProps<'Columns'>, 'split' | 'gap'> & {
  readonly children: ReactNode;
}): ReactNode => (
  <div className={cn('grid min-w-0 grid-cols-1', SPLIT[split ?? 'equal'], GAP[gap ?? 'm'])}>
    {children}
  </div>
);

export const Spacer = ({ size }: ContractProps<'Spacer'>): ReactNode => (
  <div aria-hidden="true" className={SPACE[size ?? 'm']} />
);

export const Divider = ({ spacing }: ContractProps<'Divider'>): ReactNode => (
  <hr className={cn('border-divider', { s: 'my-1', m: 'my-3', l: 'my-6' }[spacing ?? 'm'])} />
);

export const Heading = ({ text, level, align }: ContractProps<'Heading'>): ReactNode => {
  const variant = HEADING[Math.min(Math.max(Math.round(level), 1), 6) - 1] ?? 'h2';
  return (
    <Text as={variant} variant={variant} className={ALIGN[align ?? 'start']}>
      {text}
    </Text>
  );
};

export function RichText({ markdown }: ContractProps<'RichText'>): ReactNode {
  const workspaceIds = useContext(OpenUiScope);
  // generatedUi off: Markdown here is text, never a second program.
  return <PetMessageText text={markdown} workspaceId={workspaceIds[0] ?? ''} generatedUi={false} />;
}

/** A file item's id and nothing else: a URL or a path is never fetched. */
const isFileId = (value: unknown): value is string =>
  typeof value === 'string' && ITEM_ID.test(value);

const unavailable = (what: string): ReactNode => (
  <Text variant="note" tone="muted" role="alert">
    {`This ${what} is unavailable.`}
  </Text>
);

type Own = 'checking' | 'ok' | 'refused';
const MEDIA_LIMITS = { image: 20 << 20, video: 100 << 20 };

/**
 * A program names a file by id, and ids are guessable: draw it only when the file belongs to this block's own
 * workspace(s) and really is an image (or a video). The size ceiling is a shortcut of this renderer, since the whole
 * file is fetched before it shows: upgrade to streaming when videos get large.
 */
function useOwnMedia(file: unknown, kind: 'image' | 'video'): Own {
  const client = useOptionalApiClient();
  const workspaceIds = useContext(OpenUiScope);
  const [seen, setSeen] = useState<{ file: string; verdict: Own } | null>(null);
  const id = isFileId(file) ? file : null;
  useEffect(() => {
    if (id === null || client === null) return;
    const controller = new AbortController();
    client
      .query(fileResources.fileByItem(id), { signal: controller.signal })
      .then((record) => {
        const version = record.current;
        const fits =
          workspaceIds.includes(record.workspaceId) &&
          version.mediaType.toLowerCase().startsWith(`${kind}/`) &&
          version.byteLength <= MEDIA_LIMITS[kind];
        if (!controller.signal.aborted) setSeen({ file: id, verdict: fits ? 'ok' : 'refused' });
      })
      .catch(() => {
        if (!controller.signal.aborted) setSeen({ file: id, verdict: 'refused' });
      });
    return () => {
      controller.abort();
    };
  }, [client, id, kind, workspaceIds]);
  return id !== null && seen?.file === id ? seen.verdict : 'checking';
}

export function Image({ file, alt, size }: ContractProps<'Image'>): ReactNode {
  const client = useOptionalApiClient();
  const [failed, setFailed] = useState(false);
  const own = useOwnMedia(file, 'image');
  const preview = useFileImagePreview(client, isFileId(file) && own === 'ok' ? file : null);
  if (!isFileId(file) || own === 'refused' || failed) return unavailable('image');
  if (own === 'checking' || preview.status === 'loading')
    return <div aria-hidden="true" className="h-24" />;
  if (preview.status === 'error') return unavailable('image');
  return (
    <Duotone
      src={preview.url}
      alt={alt}
      className={cn('h-auto rounded-md', MEDIA_SIZE[size ?? 'm'])}
      onError={() => {
        setFailed(true);
      }}
    />
  );
}

export function Video({ file, label, size }: ContractProps<'Video'>): ReactNode {
  const client = useOptionalApiClient();
  const own = useOwnMedia(file, 'video');
  // shortcut: the whole file is fetched before it plays, as the file page's own player does;
  // stream through a capability address when videos get large.
  const preview = useFileImagePreview(client, isFileId(file) && own === 'ok' ? file : null);
  if (!isFileId(file) || own === 'refused') return unavailable('video');
  if (own === 'checking' || preview.status === 'loading')
    return <div aria-hidden="true" className="h-24" />;
  if (preview.status === 'error') return unavailable('video');
  return (
    // eslint-disable-next-line jsx-a11y/media-has-caption -- an uploaded video has no track to offer.
    <video
      controls
      src={preview.url}
      aria-label={label}
      className={cn('rounded-md', MEDIA_SIZE[size ?? 'm'])}
    />
  );
}

export const Icon = ({ name, size, label }: ContractProps<'Icon'>): ReactNode => {
  const glyph = Object.hasOwn(ICONS, name) ? ICONS[name as IconName] : undefined;
  if (glyph === undefined) return null;
  return (
    <UiIcon
      icon={glyph}
      size={ICON_SIZE[size ?? 'm']}
      {...(label === undefined || label === '' ? {} : { label })}
    />
  );
};

export const Quote = ({ text, by }: ContractProps<'Quote'>): ReactNode => (
  <figure className="flex min-w-0 flex-col gap-1 border-l-2 border-divider pl-3">
    <blockquote>
      <Text as="p" className="whitespace-pre-wrap">
        {text}
      </Text>
    </blockquote>
    {by ? (
      <Text as="figcaption" variant="note" tone="muted">
        {by}
      </Text>
    ) : null}
  </figure>
);

export const Badge = ({ text, tone }: ContractProps<'Badge'>): ReactNode => (
  <Tag tone={tone ?? 'neutral'}>{text}</Tag>
);

/** `https:` addresses only; anything else (javascript:, data:, http:, a relative path) is not one. */
export function httpsHref(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

export function Link({ label, to }: ContractProps<'Link'>): ReactNode {
  const workspaceIds = useContext(OpenUiScope);
  const workspaceId = workspaceIds[0] ?? '';
  const href = httpsHref(to);
  const className = cn('underline', focusRing);
  if (href !== null)
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className={className}>
        {label}
      </a>
    );
  if (isFileId(to) && workspaceId !== '')
    return (
      <RouterLink to={`/w/${workspaceId}?item=${to}`} className={className}>
        {label}
      </RouterLink>
    );
  return <Text as="span">{label}</Text>;
}

export function Tabs({
  labels,
  panels,
  renderNode,
}: ContractProps<'Tabs'> & { readonly renderNode: (value: unknown) => ReactNode }): ReactNode {
  const names = list(labels);
  const [active, setActive] = useState(0);
  const current = Math.min(active, Math.max(names.length - 1, 0));
  if (names.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <UiTabs
        label="Sections"
        items={names.map((label, index) => ({ id: String(index), label, closable: false }))}
        activeId={String(current)}
        onActivate={(id) => {
          setActive(Number(id));
        }}
      />
      <div role="tabpanel" aria-label={names[current]} className="min-w-0">
        {renderNode(list(panels)[current])}
      </div>
    </div>
  );
}

export function Accordion({
  titles,
  panels,
  open,
  renderNode,
}: ContractProps<'Accordion'> & { readonly renderNode: (value: unknown) => ReactNode }): ReactNode {
  return (
    <div className="flex min-w-0 flex-col divide-y divide-divider border-y border-divider">
      {list(titles).map((title, index) => (
        <details key={index} open={index === open} className="min-w-0 py-2">
          <summary className={cn('cursor-default', focusRing)}>
            <Text as="span">{title}</Text>
          </summary>
          <div className="pt-2">{renderNode(list(panels)[index])}</div>
        </details>
      ))}
    </div>
  );
}
