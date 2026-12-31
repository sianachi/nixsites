import { Dialog, Text } from '@nix/ui';
import { Paperclip, PanelsTopLeft, Settings2, Trash2, type LucideIcon } from 'lucide-react';
import {
  Suspense,
  useCallback,
  useMemo,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react';
import {
  matchPath,
  matchRoutes,
  Outlet,
  renderMatches,
  type RouteObject,
  NavigationType,
  UNSAFE_LocationContext,
  useLocation,
  useNavigate,
  useNavigationType,
  type Location,
} from 'react-router';

import { DialogCallControls } from '@nix/web-pets/pets/calls/media-host';
import { useLayoutKind } from '@nix/web-foundation/layout/viewport';
import { GroupChatPage } from '../pages/group-chat-page';
import { WorkspacesPage } from '../pages/workspaces-page';
import { AttachmentsPage, CreationStudioPage, SettingsPage, TrashPage } from './lazy-screens';
import type { ShellContext, StudioContext } from './shell-context';
import {
  InRouteDialogContext,
  useRouteDialog,
  type RouteDialogKind,
  type RouteDialogState,
} from '@nix/web-foundation/layout/route-dialog-context';

/**
 * Setup stays over the work at every width. Other workspace screens switch to a page on
 * phones and tablets.
 *
 * Each keeps its own address (`/w/:id/settings` and so on), so a link, a refresh and system back
 * behave exactly as they do for a page. On desktop `AppRoutes` renders the rest of the app at the
 * address of the work the person was on - the last address that was not one of these - and this
 * module shows the screen in a `<Dialog>` above it. A deep link has no such work, so the
 * workspace's own home stands in.
 *
 * The screen inside the dialog reads the real address through React Router's location context,
 * which is why that one `UNSAFE_` export is used: `<Routes location>` gives the work its address,
 * and the screen needs the other one for its own search params such as `?tab=`.
 */

// One route table for recognizing a setup URL and supplying the wizard's own route params.
// A layout comparison only changes the search, so the workspace and its selection stay mounted.
const groupChatPath = '/w/:workspaceId/pet/group/new';
const studios: RouteObject[] = [
  { path: groupChatPath, Component: GroupChatPage },
  { path: '/w/:workspaceId/new/:recipe', Component: CreationStudioPage },
  { path: '/w/:workspaceId/items/:itemId/views/new/:recipe', Component: CreationStudioPage },
  {
    path: '/w/:workspaceId/items/:itemId/views/:viewId/edit/:recipe',
    Component: CreationStudioPage,
  },
];

const KINDS: ReadonlySet<string> = new Set<RouteDialogKind>([
  'attachments',
  'settings',
  'trash',
  'workspaces',
]);

export function routeDialogOf(
  pathname: string,
): { readonly workspaceId: string; readonly kind: RouteDialogKind } | null {
  const studio = matchRoutes(studios, pathname);
  const studioWorkspace = studio?.[0]?.params.workspaceId;
  if (studioWorkspace !== undefined) return { workspaceId: studioWorkspace, kind: 'studio' };
  const match = matchPath('/w/:workspaceId/:screen', pathname);
  const workspaceId = match?.params.workspaceId;
  const screen = match?.params.screen;
  if (workspaceId === undefined || screen === undefined || !KINDS.has(screen)) return null;
  return { workspaceId, kind: screen as RouteDialogKind };
}

/**
 * The work the dialog opens over, and how many history entries were pushed on top of it since -
 * so closing can step back to it rather than push it again. `depth` is null when that count is
 * unknown: a deep link, a Back or Forward into the dialog, or a replace of the work's own entry.
 */
interface Trail {
  readonly key: string;
  readonly work: Location | null;
  readonly depth: number | null;
}

function follow(trail: Trail | null, location: Location, type: NavigationType): Trail {
  if (routeDialogOf(location.pathname) === null) {
    return { key: location.key, work: location, depth: 0 };
  }
  if (trail === null) return { key: location.key, work: null, depth: null };
  const depth =
    trail.depth === null
      ? null
      : type === NavigationType.Push
        ? trail.depth + 1
        : type === NavigationType.Replace && trail.depth > 0
          ? trail.depth
          : null;
  return { key: location.key, work: trail.work, depth };
}

function inWorkspace(location: Location, workspaceId: string): boolean {
  return (
    matchPath({ path: '/w/:workspaceId', end: false }, location.pathname)?.params.workspaceId ===
    workspaceId
  );
}

/**
 * For `AppRoutes`: the location to render the app at, and the dialog to show over it, if any.
 * Studio routes keep a single mounted draft across changes between touch and desktop layouts.
 */
export function useRouteDialogRouting(): {
  readonly mainLocation: Location;
  readonly dialog: RouteDialogState | null;
  readonly closeSettings: (() => void) | undefined;
} {
  const location = useLocation();
  const navigationType = useNavigationType();
  const navigate = useNavigate();
  const desktop = useLayoutKind() === 'desktop';

  const [trail, setTrail] = useState<Trail>(() => follow(null, location, navigationType));
  let current = trail;
  if (trail.key !== location.key) {
    // Adjusted during render, React's pattern for state that follows a changed input.
    current = follow(trail, location, navigationType);
    setTrail(current);
  }

  const match = routeDialogOf(location.pathname);
  const workspaceId = match?.workspaceId;
  const fromHistory =
    workspaceId !== undefined && current.work !== null && inWorkspace(current.work, workspaceId);
  const fromChats =
    matchPath(groupChatPath, location.pathname) !== null &&
    new URLSearchParams(location.search).get('from') === 'chats';
  const background = useMemo<Location | null>(() => {
    if (workspaceId === undefined) return null;
    if (fromHistory && current.work !== null) return current.work;
    return {
      pathname: `/w/${encodeURIComponent(workspaceId)}${fromChats ? '/chats' : ''}`,
      search: '',
      hash: '',
      state: null,
      key: 'route-dialog-home',
    };
  }, [workspaceId, fromHistory, current.work, fromChats]);

  const depth = fromHistory ? current.depth : null;
  const kind = desktop || match?.kind === 'studio' ? match?.kind : undefined;
  const close = useCallback(() => {
    if (background === null) return;
    if (depth !== null && depth > 0) {
      void navigate(-depth);
    } else {
      void navigate(`${background.pathname}${background.search}${background.hash}`, {
        replace: !desktop || kind === 'studio',
      });
    }
  }, [navigate, background, depth, desktop, kind]);

  const dialog = useMemo<RouteDialogState | null>(
    () => (kind === undefined ? null : { kind, location, navigationType, close }),
    [kind, location, navigationType, close],
  );

  return {
    mainLocation: dialog === null ? location : (background ?? location),
    dialog,
    closeSettings: match?.kind === 'settings' ? close : undefined,
  };
}

const SCREENS: Record<
  Exclude<RouteDialogKind, 'studio'>,
  {
    readonly title: string;
    readonly icon: LucideIcon;
    readonly width: string;
    readonly Screen: ComponentType;
  }
> = {
  attachments: {
    title: 'Attachments',
    icon: Paperclip,
    width: 'sm:max-w-4xl',
    Screen: AttachmentsPage,
  },
  settings: { title: 'Settings', icon: Settings2, width: 'sm:max-w-5xl', Screen: SettingsPage },
  trash: { title: 'Trash', icon: Trash2, width: 'sm:max-w-3xl', Screen: TrashPage },
  workspaces: {
    title: 'Workspaces',
    icon: PanelsTopLeft,
    width: 'sm:max-w-6xl',
    Screen: WorkspacesPage,
  },
};

/** The open screen, as a dialog. Rendered inside the shell, so it has the shell's providers. */
export function RouteDialog({
  tree,
  statusHost,
}: Pick<ShellContext, 'tree'> & {
  /** Where the shell shows its status line meanwhile: behind the dialog nobody would see it. */
  readonly statusHost: (host: HTMLDivElement | null) => void;
}): ReactNode {
  const dialog = useRouteDialog();
  const realLocation = useMemo(
    () =>
      dialog === null ? null : { location: dialog.location, navigationType: dialog.navigationType },
    [dialog],
  );
  if (dialog === null || realLocation === null) return null;
  if (dialog.kind === 'studio') {
    // The wizard owns dismissal while a preview, save or discard prompt is active.
    const matches = matchRoutes(
      [
        {
          element: <Outlet context={{ tree, close: dialog.close } satisfies StudioContext} />,
          children: studios,
        },
      ],
      dialog.location,
    );
    return (
      <UNSAFE_LocationContext.Provider value={realLocation}>
        <Suspense
          fallback={
            <Dialog open title="Opening setup" onClose={dialog.close}>
              <Text role="status" tone="muted">
                Loading setup…
              </Text>
            </Dialog>
          }
        >
          {renderMatches(matches)}
        </Suspense>
      </UNSAFE_LocationContext.Provider>
    );
  }
  const { title, icon, width, Screen } = SCREENS[dialog.kind];
  return (
    <UNSAFE_LocationContext.Provider value={realLocation}>
      <InRouteDialogContext.Provider value>
        <Dialog
          key={dialog.kind}
          open
          title={title}
          titleIcon={icon}
          presentation="workspace"
          onClose={dialog.close}
          className={width}
        >
          <DialogCallControls />
          <Suspense fallback={null}>
            <Screen />
          </Suspense>
          <div ref={statusHost} className="flex shrink-0 justify-center" />
        </Dialog>
      </InRouteDialogContext.Provider>
    </UNSAFE_LocationContext.Provider>
  );
}
