import { Button, Icon, Input, Nav, Text, cn, focusRingInset } from '@nix/ui';
import {
  Bell,
  Building2,
  Calendar,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Code,
  HardDrive,
  Info,
  KeyRound,
  LockKeyhole,
  PawPrint,
  PenLine,
  Plug,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useDocumentTitle } from '@nix/web-foundation/lib/use-document-title';
import { useContext, useEffect, useRef, useState, type ReactElement } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { z } from 'zod';

import { useNarrowViewport } from '@nix/web-foundation/layout/viewport';
import { paneScroller } from '@nix/web-foundation/layout/regions';
import { AccessTokensSection } from '@nix/web-settings/settings/access-tokens/access-tokens-section';
import { PeopleSection } from '@nix/web-settings/settings/people/people-section';
import { SecuritySection } from '@nix/web-settings/settings/security/security-section';
import { useAuthMode } from '@nix/web-platform/auth/use-auth-mode';
import { AdministratorsSection } from '@nix/web-settings/settings/administrators/administrators-section';
import { SiteApprovalsSection } from '@nix/web-settings/settings/site-approvals/site-approvals-section';
import { BackupsSection } from '@nix/web-settings/settings/backups/backups-section';
import { AboutSection } from '@nix/web-settings/settings/about/about-section';
import { ApiSection } from '@nix/web-settings/settings/api/api-section';
import { McpSection } from '@nix/web-settings/settings/mcp/mcp-section';
import { CalendarsSection } from '@nix/web-settings/settings/calendars/calendars-section';
import { DailyNotesSection } from '@nix/web-settings/settings/daily-notes/daily-notes-section';
import { WorkspaceDetails } from './workspace-details';
import { EditorPreferencesSection } from '@nix/web-settings/settings/editor/editor-preferences-section';
import { PreferencesSection } from '@nix/web-settings/settings/preferences/PreferencesSection';
import { NotificationsSection } from '@nix/web-settings/settings/notifications/notifications-section';
import { PetSettingsSection } from '@nix/web-pets/pets/pet-settings-section';
import { SkillLibrary } from '@nix/web-settings/settings/skills/skill-library';
import { useCapabilities, type Capabilities } from '@nix/web-platform/session/capabilities-context';
import {
  DEFAULT_SETTINGS_TAB,
  SETTINGS_TAB_PARAM,
  useSettingsTab,
  type SettingsTab,
} from './settings-tab';
import { useInRouteDialog } from '@nix/web-foundation/layout/route-dialog-context';
import { EmptyPanel } from '@nix/web-foundation/components/states/status-panels';
import { DemoContext } from '../demo/demo-context';
import { SettingsNavigationContext } from './settings-navigation-context';

const fromState = z.object({ from: z.string() });
const drilledState = z.object({ drilled: z.literal(true) });

type Gate = (capabilities: Capabilities) => boolean;

type Group = 'You' | 'Workspace' | 'Administration';

const GROUPS: readonly { name: Group; label: string }[] = [
  { name: 'You', label: 'Your settings' },
  { name: 'Workspace', label: 'Workspace settings' },
  { name: 'Administration', label: 'Administration settings' },
];

// What is yours, then the workspace's, then the operator's: each section keeps its id so every
// `?tab=` link still lands where it did. The retired `publishing` id resolves to General.
const settingsSections: readonly {
  id: SettingsTab;
  label: string;
  group: Group;
  gate?: Gate;
  /** Offered only when the install signs people in itself. */
  local?: true;
  keywords?: string;
}[] = [
  {
    id: 'preferences',
    label: 'General',
    group: 'You',
    keywords:
      'appearance theme light dark palette accent layout sidebar shortcuts tools status bar publishing',
  },
  { id: 'editor', label: 'Editor', group: 'You', keywords: 'writing keyboard formatting' },
  { id: 'daily-notes', label: 'Daily notes', group: 'You' },
  { id: 'notifications', label: 'Notifications', group: 'You', keywords: 'inbox reminders push' },
  { id: 'integrations', label: 'Calendars', group: 'You', keywords: 'sync google outlook' },
  {
    id: 'pets',
    label: 'AI',
    group: 'You',
    keywords:
      'pets ai chat companion provider model Claude OpenRouter OpenAI API key calls voice camera screen sharing memory usage budget',
  },
  {
    id: 'security',
    label: 'Security',
    group: 'You',
    local: true,
    keywords: 'password passkey authenticator two-step sign out',
  },
  { id: 'about', label: 'About', group: 'You' },
  { id: 'workspace', label: 'Workspace', group: 'Workspace' },
  { id: 'access-tokens', label: 'Access tokens', group: 'Workspace' },
  { id: 'mcp', label: 'MCP', group: 'Workspace' },
  { id: 'api', label: 'API', group: 'Workspace' },
  {
    id: 'site-approvals',
    label: 'Site approvals',
    group: 'Administration',
    gate: (c) => c.siteApprover,
  },
  {
    id: 'administrators',
    label: 'Administrators',
    group: 'Administration',
    gate: (c) => c.tenantAdministrator || c.siteApprover,
  },
  {
    id: 'people',
    label: 'People',
    group: 'Administration',
    local: true,
    gate: (c) => c.tenantAdministrator,
    keywords: 'accounts invite reset link disable',
  },
  { id: 'backups', label: 'Backups', group: 'Administration', gate: (c) => c.operator },
];

// Phone rows carry an icon, as the grouped settings list does.
const sectionIcons: Record<SettingsTab, LucideIcon> = {
  preferences: SlidersHorizontal,
  editor: PenLine,
  'daily-notes': CalendarDays,
  notifications: Bell,
  integrations: Calendar,
  pets: PawPrint,
  about: Info,
  workspace: Building2,
  'access-tokens': KeyRound,
  mcp: Plug,
  api: Code,
  'site-approvals': ShieldCheck,
  administrators: Users,
  people: Users,
  security: LockKeyhole,
  backups: HardDrive,
};

function SectionBody(props: { readonly id: SettingsTab }): ReactElement | null {
  const navigation = useContext(SettingsNavigationContext);
  const demo = useContext(DemoContext);
  switch (props.id) {
    case 'workspace':
      return <WorkspaceDetails />;
    case 'editor':
      return <EditorPreferencesSection />;
    case 'preferences':
      return <PreferencesSection onOpenPreferences={navigation?.openPreferences} />;
    case 'notifications':
      return <NotificationsSection />;
    case 'daily-notes':
      return <DailyNotesSection />;
    case 'pets':
      return (
        <>
          <PetSettingsSection scripted={demo} />
          <SkillLibrary scope="personal" />
        </>
      );
    case 'integrations':
      return <CalendarsSection />;
    case 'access-tokens':
      return <AccessTokensSection />;
    case 'mcp':
      return <McpSection />;
    case 'api':
      return <ApiSection />;
    case 'backups':
      return <BackupsSection />;
    case 'site-approvals':
      return <SiteApprovalsSection />;
    case 'administrators':
      return <AdministratorsSection />;
    case 'people':
      return <PeopleSection />;
    case 'security':
      return <SecuritySection />;
    case 'about':
      return <AboutSection />;
  }
}

/**
 * Settings grouped by the thing being managed, with workspace management first. Addressable by
 * `?tab=` so a link to a specific section survives a refresh or gets shared. Wide: a rail beside
 * the section. Phone: the list of sections, and a pushed page per section so system back returns.
 */
export function SettingsPage(): ReactElement {
  useDocumentTitle('Settings');
  const { requested } = useSettingsTab();
  const narrow = useNarrowViewport();
  const inDialog = useInRouteDialog();
  const settingsNavigation = useContext(SettingsNavigationContext);
  const { pathname, state } = useLocation() as { pathname: string; state: unknown };
  // Display hints: Core refuses the operator, approver and administrator routes to everyone else.
  const capabilities = useCapabilities();
  const mode = useAuthMode();
  const sections = settingsSections.filter(
    (section) =>
      section.gate?.(capabilities) !== false && (section.local !== true || mode === 'local'),
  );
  // Wide shows a default section only when the address asks for none.
  const activeTab = requested ?? (narrow ? null : DEFAULT_SETTINGS_TAB);
  const unavailable = activeTab !== null && !sections.some((section) => section.id === activeTab);

  const [query, setQuery] = useState('');
  const terms = query.trim().toLowerCase().split(/\s+/u);
  const matching = sections.filter((section) => {
    const searchable = `${section.label} ${section.keywords ?? ''}`.toLowerCase();
    return terms.every((term) => searchable.includes(term));
  });
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const nav = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  // Back to the list undoes the push that opened the section; only a deep link has nothing to undo.
  const drilledFromList = drilledState.safeParse(state).success;
  const lastOpened = useRef<string | undefined>(undefined);
  const cameFrom = fromState.safeParse(state).data?.from;

  // Phone: drilling in puts focus on the section; coming back puts it on the row that was opened.
  useEffect(() => {
    if (!narrow) {
      if (content.current) content.current.scrollTop = 0;
      return;
    }
    if (activeTab !== null) {
      if (scroller.current !== null) scroller.current.scrollTop = 0;
      content.current?.focus({ preventScroll: true });
      lastOpened.current = activeTab;
    } else {
      const row = cameFrom ?? lastOpened.current;
      if (row !== undefined) {
        nav.current?.querySelector<HTMLElement>(`a[href$="${SETTINGS_TAB_PARAM}=${row}"]`)?.focus();
      }
    }
  }, [narrow, activeTab, cameFrom]);

  const hrefFor = (id: SettingsTab): string => `${pathname}?${SETTINGS_TAB_PARAM}=${id}`;
  const navigation = (
    <div ref={nav} className={cn('flex flex-col gap-4', narrow ? 'px-3 pb-6' : 'px-2 pb-2')}>
      <div className="sticky top-0 z-10 flex items-center bg-surface py-2">
        <Icon icon={Search} size="sm" className="pointer-events-none absolute left-3 text-muted" />
        <Input
          type="search"
          aria-label="Search settings"
          placeholder="Search settings"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
          className="w-full rounded-card bg-surface-raised pl-9"
        />
      </div>
      {GROUPS.map((group) => {
        const items = matching.filter((section) => section.group === group.name);
        return items.length === 0 ? null : (
          <div key={group.name} className="flex flex-col gap-1">
            <Text
              as="span"
              variant="caption"
              tone="muted"
              aria-hidden="true"
              className="px-3 font-semibold"
            >
              {group.name}
            </Text>
            <Nav
              label={group.label}
              className={
                narrow ? 'overflow-hidden rounded-card border border-divider bg-surface-raised' : ''
              }
              items={items.map((section) => ({
                href: hrefFor(section.id),
                label: section.label,
                icon: sectionIcons[section.id],
              }))}
              {...(activeTab === null ? {} : { currentHref: hrefFor(activeTab) })}
              renderLink={({ href, children, className, ...rest }) => (
                <Link
                  to={href}
                  replace={!narrow}
                  state={narrow ? { drilled: true } : undefined}
                  {...rest}
                  className={cn(
                    className,
                    focusRingInset,
                    'gap-3 text-foreground',
                    narrow ? 'min-h-(--control-lg)' : 'min-h-10 rounded-r-md',
                    rest['aria-current'] && 'bg-accent/12 font-semibold text-accent-text',
                  )}
                >
                  {children}
                  {narrow ? (
                    <Icon icon={ChevronRight} size="sm" className="ml-auto text-muted" />
                  ) : null}
                </Link>
              )}
            />
          </div>
        );
      })}
      {matching.length === 0 ? (
        <Text as="p" tone="muted" role="status" className={narrow ? 'px-3' : ''}>
          No settings match “{query.trim()}”.
        </Text>
      ) : null}
    </div>
  );

  return (
    <div
      ref={scroller}
      className={cn(paneScroller, 'flex flex-col', narrow ? 'bg-surface' : 'overflow-hidden')}
    >
      {inDialog ? null : (
        <header
          className={
            narrow
              ? 'grid shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-2 bg-linear-to-b from-accent/10 to-transparent px-3 py-2'
              : 'flex shrink-0 items-center justify-between gap-2 bg-linear-to-b from-accent/10 to-transparent px-6 py-4'
          }
        >
          {narrow && activeTab !== null ? (
            <Link
              to={pathname}
              replace={!drilledFromList}
              state={{ from: activeTab }}
              onClick={(event) => {
                if (!drilledFromList) return;
                event.preventDefault();
                void navigate(-1);
              }}
              className={cn(
                'flex min-h-(--control-lg) items-center gap-1 justify-self-start rounded-md px-2 text-accent-text hover:bg-accent/10 active:bg-accent/15',
                focusRingInset,
              )}
            >
              <Icon icon={ChevronLeft} size="sm" />
              <Text as="span" variant="bodySmall">
                Settings
              </Text>
            </Link>
          ) : null}

          <Text
            variant="h2"
            as="h1"
            className={narrow ? (activeTab === null ? 'col-start-2' : 'sr-only') : ''}
          >
            Settings
          </Text>
          <Button
            variant="icon"
            aria-label="Close settings"
            className={narrow ? 'col-start-3 size-(--control-lg) justify-self-end' : ''}
            onClick={() => {
              if (settingsNavigation?.close) settingsNavigation.close();
              else void navigate('/', { replace: true });
            }}
          >
            <Icon icon={X} size="sm" />
          </Button>
        </header>
      )}

      <div
        className={
          narrow ? 'min-w-0' : `flex min-h-0 min-w-0 flex-1 gap-5 ${inDialog ? '' : 'px-5 pb-5'}`
        }
      >
        {narrow && activeTab !== null ? null : narrow ? (
          navigation
        ) : (
          <div className="w-56 shrink-0 overflow-y-auto overscroll-contain rounded-lg border border-divider bg-surface">
            {navigation}
          </div>
        )}
        {activeTab === null ? null : (
          <div
            ref={content}
            tabIndex={-1}
            className={cn(
              'flex min-w-0 flex-1 flex-col gap-6 break-words outline-none [&>*]:shrink-0',
              narrow ? 'p-3' : 'min-h-0 overflow-y-auto overscroll-contain px-1 pb-3',
            )}
          >
            {unavailable ? (
              <EmptyPanel
                title="This setting is unavailable"
                detail="Your account or this server does not offer this setting."
              />
            ) : (
              <SectionBody id={activeTab} />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
