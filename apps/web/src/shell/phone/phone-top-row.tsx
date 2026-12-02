import { Icon, cn, focusRing } from '@nix/ui';
import { PanelBottomClose, PanelBottomOpen, PanelLeft, PanelRight } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';

import { TOGGLE_ITEM_PANEL_EVENT } from '../../panel/panel-state';
import { WorkspaceHomeLink } from '../workspace-home-link';

export interface PhoneTopRowProps {
  readonly sidebarToggleRef: RefObject<HTMLButtonElement | null>;
  readonly sidebarVisible: boolean;
  readonly homePath: string;
  readonly homeCurrent: boolean;
  readonly onHome: () => void;
  readonly navigationHidden: boolean;
  readonly onToggleNavigation: () => void;
  /** Whether an item is open, so there are details to show. */
  readonly hasItem: boolean;
  readonly onToggleSidebar: () => void;
  /** The current workspace and the way to another; sits between the two button groups. */
  readonly workspaceSwitch?: ReactNode;
  readonly profile: ReactNode;
  readonly companion?: ReactNode;
}

const surface = 'border border-divider bg-background/75 shadow-md backdrop-blur-md';
const round = cn(
  'flex size-(--control-lg) items-center justify-center rounded-full text-foreground',
  focusRing,
);

/** Phone workspace controls: Explorer and Home on the left, the workspace in the middle, details and profile on the right. */
export function PhoneTopRow({
  sidebarToggleRef,
  sidebarVisible,
  homePath,
  homeCurrent,
  onHome,
  navigationHidden,
  onToggleNavigation,
  hasItem,
  onToggleSidebar,
  workspaceSwitch,
  profile,
  companion,
}: PhoneTopRowProps): ReactNode {
  const navigationLabel = navigationHidden ? 'Show navigation bar' : 'Hide navigation bar';
  return (
    // design-token-exempt: device safe-area inset keeps the row below the status bar.
    <header
      aria-label="Workspace controls"
      className="flex items-center justify-between gap-2 px-3 pb-1 pt-[max(env(safe-area-inset-top),var(--spacing)*2)]"
    >
      <div className="flex shrink-0 items-center gap-2">
        <button
          ref={sidebarToggleRef}
          type="button"
          aria-label={sidebarVisible ? 'Hide the Explorer' : 'Show the Explorer'}
          aria-expanded={sidebarVisible}
          onClick={onToggleSidebar}
          className={cn(round, surface)}
        >
          <Icon icon={PanelLeft} size="sm" />
        </button>
        <WorkspaceHomeLink
          to={homePath}
          current={homeCurrent}
          onActivate={onHome}
          className={cn(round, surface, 'hover:bg-surface active:bg-foreground/10')}
        />
        <button
          type="button"
          aria-label={navigationLabel}
          title={navigationLabel}
          aria-controls="phone-navigation"
          aria-expanded={!navigationHidden}
          onClick={onToggleNavigation}
          className={cn(round, surface, 'hover:bg-surface active:bg-foreground/10')}
        >
          <Icon icon={navigationHidden ? PanelBottomOpen : PanelBottomClose} size="sm" />
        </button>
      </div>
      {/* Takes the space left over and gives it up first: a long name truncates, the buttons never do. */}
      <div className="flex min-w-0 flex-1 justify-center">{workspaceSwitch}</div>
      <div className={cn('flex shrink-0 items-center rounded-full px-1', surface)}>
        {hasItem ? (
          <button
            type="button"
            aria-label="Open details"
            className={round}
            onClick={() => window.dispatchEvent(new Event(TOGGLE_ITEM_PANEL_EVENT))}
          >
            <Icon icon={PanelRight} size="sm" />
          </button>
        ) : null}
        {companion}
        {profile}
      </div>
    </header>
  );
}
