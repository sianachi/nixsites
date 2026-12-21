import { Button, Icon } from '@nix/ui';
import { X } from 'lucide-react';
import { WorkspaceMenuButton } from './workspace-menu-button';
import { MobileWorkspaceBrowser } from '../items/mobile-workspace-browser';
import { focusPane } from '@nix/web-platform/panes/pane-params';
import type { OpenItemControl } from '../tabs/use-open-item';
import { SidebarDivider } from '@nix/web-foundation/layout/sidebar-divider';
import { SidebarDrawer } from '@nix/web-foundation/layout/sidebar-drawer';
import type { Sidebar } from '@nix/web-foundation/layout/use-sidebar';
import type { RenderNavigation } from '../items/explorer-search';
import { WorkspaceSidebar } from '../items/workspace-sidebar';
import type { TreeItem, WorkspaceTree } from '@nix/web-collections/items/use-workspace-tree';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { TITLE_ROW_LEAD_ID } from '../tabs/title-row-slot';

export interface ShellSidebarProps {
  readonly narrow: boolean;
  readonly phone: boolean;
  readonly renderNavigation?: RenderNavigation | undefined;
  readonly sidebar: Sidebar;
  readonly tree: WorkspaceTree;
  readonly selectedId: string | null;
  readonly openItem: Pick<
    OpenItemControl,
    'openPreview' | 'openPinned' | 'openBeside' | 'canOpenBeside' | 'besideRefusal'
  >;
  readonly onDeleteItem: (item: TreeItem) => void;
  readonly onAdd: () => void;
  readonly treeRegionRef: RefObject<HTMLDivElement | null>;
  readonly onDismiss: () => void;
  readonly searchRef: RefObject<HTMLInputElement | null>;
}

/**
 * Presents the workspace tree in its two shell-owned arrangements: fixed beside the pane or
 * temporarily in a narrow-screen drawer.
 */
export function ShellSidebar({
  narrow,
  phone,
  renderNavigation,
  sidebar,
  tree,
  selectedId,
  openItem,
  onDeleteItem,
  onAdd,
  treeRegionRef,
  onDismiss,
  searchRef,
}: ShellSidebarProps): ReactNode {
  const [browseParent, setBrowseParent] = useState<string | null>(null);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (narrow && sidebar.visible) closeRef.current?.focus({ preventScroll: true });
  }, [narrow, sidebar.visible]);

  function closeDrawerAfter(action: (id: string) => void): (id: string) => void {
    return (id: string) => {
      action(id);
      if (narrow) {
        sidebar.toggle();
        // `focusPane` defers until the pane has rendered and the drawer has removed `inert` from
        // `<main>`, so the focus call is not silently ignored.
        focusPane(0);
      }
    };
  }

  const drawerHeader = narrow ? (
    <div className="flex min-h-16 shrink-0 items-center justify-between gap-2 border-b border-divider px-3 py-2">
      <WorkspaceMenuButton onNavigate={onDismiss} />
      <Button ref={closeRef} variant="icon" aria-label="Close Explorer" onClick={onDismiss}>
        <Icon icon={X} size="md" />
      </Button>
    </div>
  ) : null;

  const workspaceTree = (
    <WorkspaceSidebar
      tree={tree}
      selectedId={selectedId}
      drawerHeader={drawerHeader}
      renderNavigation={renderNavigation}
      onSelect={closeDrawerAfter(openItem.openPreview)}
      onOpenBeside={closeDrawerAfter(openItem.openBeside)}
      onOpenPinned={closeDrawerAfter(openItem.openPinned)}
      canOpenBeside={openItem.canOpenBeside}
      besideRefusal={openItem.besideRefusal}
      onDeleteItem={onDeleteItem}
      onAdd={onAdd}
      treeRegionRef={treeRegionRef}
      searchRef={searchRef}
    />
  );

  return (
    <>
      {!sidebar.visible ? null : narrow ? (
        <SidebarDrawer fixed onClose={onDismiss}>
          {/* design-token-exempt: viewport safe areas keep the close and footer controls reachable. */}
          <div className="flex min-h-0 min-w-0 w-full flex-col bg-background pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
            {phone ? (
              <MobileWorkspaceBrowser
                drawerHeader={drawerHeader}
                tree={tree}
                parentId={browseParent}
                onParent={setBrowseParent}
                onOpen={closeDrawerAfter(openItem.openPreview)}
                onAdd={onAdd}
                renderNavigation={renderNavigation}
                searchRef={searchRef}
              />
            ) : (
              workspaceTree
            )}
          </div>
        </SidebarDrawer>
      ) : (
        <>
          <div
            ref={sidebarRef}
            style={{ width: `${String(sidebar.width)}px` }} // design-token-exempt: runtime drag width.
            className="flex shrink-0 overflow-hidden"
          >
            {workspaceTree}
          </div>

          <SidebarDivider
            width={sidebar.width}
            onPreview={(width) => {
              sidebarRef.current?.style.setProperty('width', `${String(width)}px`);
              // The title row's leading controls follow, so the tabs keep starting over the page.
              document
                .getElementById(TITLE_ROW_LEAD_ID)
                ?.style.setProperty('width', `${String(width)}px`);
            }}
            onCommit={sidebar.resize}
          />
        </>
      )}
    </>
  );
}
