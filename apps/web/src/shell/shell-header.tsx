import { voiceControl } from '@nix/web-foundation/lib/voice-control';
import { Icon, Text, cn, chromeSurface, focusRing } from '@nix/ui';
import { ChevronLeft, ChevronRight, PanelLeftClose, PanelLeftOpen, Search } from 'lucide-react';
import { type ReactNode, type RefObject } from 'react';
import { useNavigate } from 'react-router';

import { TITLE_ROW_LEAD_ID, TITLE_ROW_TABS_ID } from '../tabs/title-row-slot';
import { shortcutFor } from '@nix/web-foundation/keyboard/shortcut-registry';
import { formatShortcut } from '@nix/web-foundation/lib/shortcuts';
import type { CurrentPrincipalState } from '@nix/web-platform/session/use-current-principal';
import { WorkspaceMenuButton } from './workspace-menu-button';
import { NotificationBell } from './notifications/notification-bell';
import { ProfileMenu } from './profile-menu';
import { WorkspaceHomeLink, type WorkspaceHomeLinkProps } from './workspace-home-link';
import type { PreferencesPreview } from './zen-layout-preview';

export interface ShellHeaderProps {
  readonly sidebarVisible: boolean;
  readonly homeCurrent?: boolean;
  readonly preferences: PreferencesPreview;
  readonly compactDestinations?: ReactNode;
  readonly companion?: ReactNode;
  readonly home?: Omit<WorkspaceHomeLinkProps, 'className'> | undefined;
  readonly sidebarToggleRef: RefObject<HTMLButtonElement | null>;
  readonly onToggleSidebar: () => void;
  /** The pinned Explorer's width, so the tabs start where the page does; null when it is not pinned. */
  readonly explorerWidth: number | null;
  /** Search, the bell and the profile, at the right end of the row. */
  readonly account: HeaderAccount;
}

export interface HeaderAccount {
  readonly principal: CurrentPrincipalState;
  readonly unreadNotifications: number;
  readonly onOpenSearch: () => void;
  readonly onOpenInbox: () => void;
}

const SEARCH_KEYS = shortcutFor('search').keys;

/**
 * The header as a desktop title bar, when the installed app draws its own.
 *
 * With `display_override: window-controls-overlay` in the manifest, an installed desktop app can
 * hand its title bar to the page: the system's window buttons float over the top-left or top-right
 * corner and the rest of the strip is ours. The header already is that strip, so in that mode it
 * takes the title bar's height, keeps clear of the window buttons on whichever side the platform
 * puts them, and becomes the handle the window is dragged by - everything interactive inside it
 * opting back out, or a click on Search would move the window instead.
 *
 * Only in that display mode: in a browser tab, or an installed window with an ordinary title bar,
 * none of these apply and the header is laid out exactly as before.
 */
// design-token-exempt: the title-bar geometry is the platform's, read from its environment values.
const TITLE_BAR_OVERLAY = [
  '[@media(display-mode:window-controls-overlay)]:[app-region:drag]',
  // Chromium has long read only the prefixed spelling; both, until it is certain it reads either.
  '[@media(display-mode:window-controls-overlay)]:[-webkit-app-region:drag]',
  '[@media(display-mode:window-controls-overlay)]:min-h-[env(titlebar-area-height,0px)]',
  '[@media(display-mode:window-controls-overlay)]:py-0!',
  '[@media(display-mode:window-controls-overlay)]:pr-[max(1rem,calc(100vw-env(titlebar-area-x,0px)-env(titlebar-area-width,100vw)))]!', // design-token-exempt: the window buttons' width on the right, floored at the header's own sm:px-4
  '[@media(display-mode:window-controls-overlay)]:[&_:is(a,button,input,select,[role=button],[role=combobox],[tabindex])]:[app-region:no-drag]',
  '[@media(display-mode:window-controls-overlay)]:[&_:is(a,button,input,select,[role=button],[role=combobox],[tabindex])]:[-webkit-app-region:no-drag]',
].join(' ');

const TITLE_BUTTON = `mb-0.5 flex size-(--control-sm) shrink-0 items-center justify-center rounded-md text-muted max-lg:mb-0 pointer-coarse:mb-0 any-pointer-coarse:min-h-(--control-lg) any-pointer-coarse:min-w-(--control-lg) hover:bg-foreground/7 hover:text-foreground ${focusRing}`;

/** Keep the workspace control aligned with the resizable sidebar and history beside the document. */
export function ShellHeader({
  sidebarVisible,
  homeCurrent = false,
  sidebarToggleRef,
  onToggleSidebar,
  explorerWidth,
  account,
  preferences,
  compactDestinations,
  companion,
  home,
}: ShellHeaderProps): ReactNode {
  const navigate = useNavigate();
  const docked = explorerWidth !== null;
  return (
    <header
      aria-label="Workspace controls"
      className={cn(
        'flex min-h-16 min-w-0 shrink-0 items-center border-b border-divider bg-background pr-3',
        chromeSurface,
        TITLE_BAR_OVERLAY,
      )}
    >
      <div
        id={TITLE_ROW_LEAD_ID}
        className={cn(
          'flex min-w-0 items-center gap-1',
          '[@media(display-mode:window-controls-overlay)]:pl-[max(1rem,env(titlebar-area-x,0px))]!', // design-token-exempt: keep the platform's window buttons inside the sidebar column, with the same minimum inset as the right side.
          docked
            ? 'shrink-0 self-stretch border-r border-divider bg-surface bg-linear-to-b from-accent/18 to-accent/12 pr-4 pl-2.5 any-pointer-coarse:pr-3'
            : 'max-w-xs px-2',
        )}
        style={explorerWidth === null ? undefined : { width: `${String(explorerWidth)}px` }} // design-token-exempt: the Explorer's runtime width.
      >
        {docked ? <WorkspaceMenuButton /> : null}
        <button
          ref={voiceControl(
            sidebarVisible ? 'Hide the Explorer' : 'Show the Explorer',
            sidebarToggleRef,
          )}
          type="button"
          aria-label={sidebarVisible ? 'Hide the Explorer' : 'Show the Explorer'}
          aria-expanded={sidebarVisible}
          onClick={onToggleSidebar}
          className={cn(
            TITLE_BUTTON,
            docked && 'ml-auto',
            'group-has-[[data-tour=explorer]]/workspace:ring-4 group-has-[[data-tour=explorer]]/workspace:ring-accent',
          )}
        >
          <Icon icon={sidebarVisible ? PanelLeftClose : PanelLeftOpen} size="md" />
        </button>
        {home ? <WorkspaceHomeLink {...home} className={TITLE_BUTTON} /> : null}
        {docked ? null : <WorkspaceMenuButton />}
      </div>

      <div className="mx-2 flex shrink-0 items-center gap-1">
        <button
          type="button"
          aria-label="Back"
          onClick={() => {
            void navigate(-1);
          }}
          className={TITLE_BUTTON}
        >
          <Icon icon={ChevronLeft} size="sm" />
        </button>
        <button
          type="button"
          aria-label="Forward"
          onClick={() => {
            void navigate(1);
          }}
          className={TITLE_BUTTON}
        >
          <Icon icon={ChevronRight} size="sm" />
        </button>

        {homeCurrent && !home ? (
          <Text
            as="span"
            variant="bodySmall"
            className="ml-2 hidden border-l border-divider pl-4 font-semibold lg:block"
          >
            Homebase
          </Text>
        ) : null}
      </div>
      <div id={TITLE_ROW_TABS_ID} className="flex min-w-0 flex-1" />
      <div className="ml-2 flex shrink-0 items-center gap-2 self-center">
        <button
          type="button"
          ref={voiceControl('Search all workspaces')}
          onClick={account.onOpenSearch}
          aria-label="Search all workspaces"
          className={`group-has-[[data-tour=search]]/workspace:ring-4 group-has-[[data-tour=search]]/workspace:ring-accent flex min-h-(--control-md) w-64 items-center gap-2 rounded-md border border-divider bg-background px-3 py-1.5 text-base text-muted hover:bg-foreground/7 max-lg:w-auto pointer-coarse:min-h-(--control-lg) ${focusRing}`}
        >
          <Icon icon={Search} size="sm" />
          <span className="flex-1 text-left max-md:sr-only">Search all workspaces</span>
          {/* Shown rather than hidden in a tooltip: a shortcut nobody can discover goes unused. */}
          <kbd className="font-mono text-xs text-muted max-lg:hidden">
            {SEARCH_KEYS.map((keys) => formatShortcut(keys)).join(' ')}
          </kbd>
        </button>
        {compactDestinations}
        {companion}
        <NotificationBell
          ref={voiceControl('Notifications')}
          unread={account.unreadNotifications}
          onClick={account.onOpenInbox}
        />
        <ProfileMenu
          principal={account.principal}
          preferences={preferences}
          showWorkspaceMenu={!preferences.active}
        />
      </div>
    </header>
  );
}
