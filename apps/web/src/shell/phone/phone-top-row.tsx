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

const round = cn(
  'flex size-(--control-lg) shrink-0 items-center justify-center rounded-md text-muted hover:bg-foreground/7 active:bg-foreground/10',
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
    // An opaque sticky edge keeps iOS from blurring the controls in a Home Screen app.
    // AppShell already reserves the safe area above this row.
    <header
      aria-label="Workspace controls"
      className="sticky top-0 flex min-w-0 items-center justify-between border-b border-divider bg-background p-1"
    >
      <div className="flex shrink-0 items-center">
        <button
          ref={sidebarToggleRef}
          type="button"
          aria-label={sidebarVisible ? 'Hide the Explorer' : 'Show the Explorer'}
          aria-expanded={sidebarVisible}
          onClick={onToggleSidebar}
          className={cn(
            round,
            'group-has-[[data-tour=explorer]]/workspace:ring-4 group-has-[[data-tour=explorer]]/workspace:ring-accent',
          )}
        >
          <Icon icon={PanelLeft} size="md" />
        </button>
        <WorkspaceHomeLink
          to={homePath}
          current={homeCurrent}
          onActivate={onHome}
          className={round}
        />
      </div>
      {/* Takes the space left over and gives it up first: a long name truncates, the buttons never do. */}
      <div className="flex min-w-0 flex-1 justify-center">{workspaceSwitch}</div>
      <div className="flex shrink-0 items-center">
        <button
          type="button"
          aria-label={navigationLabel}
          title={navigationLabel}
          aria-controls="phone-navigation"
          aria-expanded={!navigationHidden}
          onClick={onToggleNavigation}
          className={round}
        >
          <Icon icon={navigationHidden ? PanelBottomOpen : PanelBottomClose} size="sm" />
        </button>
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
