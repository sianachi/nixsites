import { Dialog, StatusLine, cn } from '@nix/ui';
import type { ReactNode } from 'react';

import { useEdgeSwipeOpen } from '@nix/web-foundation/layout/use-edge-swipe';
import { useBackDismiss } from '@nix/web-foundation/layout/use-back-dismiss';
import { useLayoutKind, useNarrowViewport } from '@nix/web-foundation/layout/viewport';
import { DocumentHistory } from '../../history/document-history';
import { historyPanelWidth } from '@nix/web-foundation/layout/regions';
import { ItemPanel, type Pane } from '../../panel/item-panel';
import type { useItemProperties } from '@nix/web-collections/properties/use-item-properties';
import type { useContainer } from '@nix/web-collections/core/use-container';

interface ItemPanelsProps {
  readonly itemId: string;
  readonly container: ReturnType<typeof useContainer>;
  readonly details: ReturnType<typeof useItemProperties>;
  readonly panelOpen: boolean;
  readonly overlayDetails: boolean;
  readonly panelPane: Pane;
  readonly initialViewId?: string | undefined;
  readonly focusThreadId: string | null;
  readonly onPanelPaneChange: (pane: Pane) => void;
  readonly onTogglePanel: () => void;
  readonly historyOpen: boolean;
  readonly onCloseHistory: () => void;
}

/** Item settings and tools share one dialog. History can sit alongside a wide document. */
export function ItemPanels({
  itemId,
  container,
  details,
  panelOpen,
  overlayDetails,
  panelPane,
  initialViewId,
  focusThreadId,
  onPanelPaneChange: setPanelPane,
  onTogglePanel: togglePanel,
  historyOpen,
  onCloseHistory,
}: ItemPanelsProps): ReactNode {
  const overview = panelPane !== 'fields' && panelPane !== 'views';
  const slideOver = useLayoutKind() === 'tablet-landscape';
  const phone = useNarrowViewport() || slideOver;
  useEdgeSwipeOpen('right', phone && !panelOpen, togglePanel);
  useBackDismiss(panelOpen, togglePanel);
  return (
    <>
      {panelOpen ? (
        <Dialog
          open
          title="Item settings"
          titleHidden={overview}
          presentation="workspace"
          onClose={togglePanel}
          className={cn(
            // design-token-exempt: Dialog measures the keyboard-adjusted visual viewport.
            'overflow-hidden max-h-[var(--sheet-viewport-height,100dvh)]',
            overview &&
              'sm:max-w-3xl sm:rounded-lg bg-linear-to-br from-accent/10 via-transparent to-accent/5',
            // design-token-exempt: centre within the visible area above an on-screen keyboard.
            !slideOver && phone
              ? 'rounded-none sm:w-full sm:max-w-full sm:h-[var(--sheet-viewport-height,100dvh)] sm:mt-[var(--sheet-viewport-top,0%)]'
              : 'sm:h-[calc(var(--sheet-viewport-height,100dvh)*0.9)] sm:mt-[calc(var(--sheet-viewport-top,0%)+var(--sheet-viewport-height,100dvh)*0.05)]',
          )}
        >
          <ItemPanel
            key={itemId}
            container={container}
            details={details}
            onClose={togglePanel}
            pane={panelPane}
            initialViewId={initialViewId}
            focusThreadId={focusThreadId}
            onPaneChange={setPanelPane}
          />
          <StatusLine />
        </Dialog>
      ) : null}

      {/* Revisions remain alongside the document whenever there is room. */}
      {historyOpen ? (
        overlayDetails ? (
          <Dialog
            open
            title="History"
            onClose={() => {
              onCloseHistory();
            }}
            presentation="workspace"
            className="sm:max-w-2xl"
          >
            <DocumentHistory
              itemId={itemId}
              onClose={() => {
                onCloseHistory();
              }}
            />
          </Dialog>
        ) : (
          <div
            className={`flex shrink-0 flex-col overflow-hidden border-l border-divider ${historyPanelWidth}`}
          >
            <DocumentHistory
              itemId={itemId}
              onClose={() => {
                onCloseHistory();
              }}
            />
          </div>
        )
      ) : null}
    </>
  );
}
