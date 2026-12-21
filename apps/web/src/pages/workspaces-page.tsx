import { Button, Icon, Text, cn } from '@nix/ui';
import { ArrowLeft } from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';

import { LoadingPanel } from '@nix/web-foundation/components/states/status-panels';
import {
  MINIMUM_DIRECTORY_CONTENT_WIDTH,
  WIDE_ENOUGH_FOR_WORKSPACE_DIRECTORY,
} from '@nix/web-foundation/layout/regions';
import { useInRouteDialog } from '@nix/web-foundation/layout/route-dialog-context';
import { useMediaQuery } from '@nix/web-foundation/layout/viewport';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { WorkspaceManagementGate } from '@nix/web-workspaces/workspaces/workspace-gate';
import { WorkspacesPanel } from '@nix/web-workspaces/workspaces/workspace-switcher';

const WorkspaceDetails = lazy(async () => ({
  default: (await import('./workspace-details')).WorkspaceDetails,
}));

/** The route workspace stays open while the directory selects a different settings scope. */
export function WorkspacesPage(): ReactNode {
  const inDialog = useInRouteDialog();
  const { workspaceId } = useWorkspace();
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const wide = useMediaQuery(WIDE_ENOUGH_FOR_WORKSPACE_DIRECTORY);
  const container = useRef<HTMLDivElement>(null);
  const [constrained, setConstrained] = useState(false);
  const split = wide && !constrained;
  useEffect(() => {
    const node = container.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0)
        setConstrained(entry.contentRect.width < MINIMUM_DIRECTORY_CONTENT_WIDTH);
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, []);
  const selected = params.get('manage');
  const target = selected ?? (split ? workspaceId : null);
  const back = useRef<HTMLButtonElement>(null);
  const lastLink = useRef<HTMLAnchorElement | null>(null);

  // Keep the directory mounted so Back restores both its query and its scroll position.
  useEffect(() => {
    if (split) return;
    if (selected !== null) {
      if (!back.current?.parentElement?.contains(document.activeElement)) back.current?.focus();
    } else if (lastLink.current?.isConnected) lastLink.current.focus({ preventScroll: true });
  }, [selected, split]);

  return (
    <div
      ref={container}
      className={cn('mx-auto flex min-h-0 w-full max-w-6xl flex-1', !inDialog && 'p-3 sm:p-5')}
    >
      <div
        hidden={!split && selected !== null}
        onClickCapture={(event) => {
          if (event.target instanceof Element) lastLink.current = event.target.closest('a');
        }}
        className={cn(
          'min-h-0 min-w-0 overflow-y-auto overscroll-contain',
          split ? 'w-2/5 max-w-sm shrink-0 border-r border-divider pr-3' : 'w-full',
        )}
      >
        {inDialog ? null : (
          <Text variant="h3" as="h1" className="px-2 pb-2">
            Workspaces
          </Text>
        )}
        <WorkspacesPanel managedId={target} />
        {split ? (
          <Text variant="note" tone="muted" className="px-3 pt-4">
            Select a name to open a workspace. Manage keeps your current workspace open.
          </Text>
        ) : null}
      </div>
      {target === null ? null : (
        <div
          key={target}
          className={cn(
            'min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain pb-5',
            split && 'pl-4 lg:pl-6',
          )}
        >
          {split ? null : (
            <Button
              ref={back}
              variant="ghost"
              className="mb-3"
              onClick={() => {
                if ((location.state as { fromDirectory?: boolean } | null)?.fromDirectory)
                  void navigate(-1);
                else void navigate(`/w/${workspaceId}/workspaces`, { replace: true });
              }}
            >
              <Icon icon={ArrowLeft} size="sm" /> Workspaces
            </Button>
          )}
          <WorkspaceManagementGate workspaceId={target}>
            <Suspense fallback={<LoadingPanel label="workspace settings" />}>
              <WorkspaceDetails />
            </Suspense>
          </WorkspaceManagementGate>
        </div>
      )}
    </div>
  );
}
