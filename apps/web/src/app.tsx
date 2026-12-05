import { Text, UndoProvider } from '@nix/ui';
import { Suspense, lazy, type ReactElement } from 'react';
import { Navigate, Route, Routes } from 'react-router';

import { AuthProvider } from '@nix/web-platform/auth/auth-provider';
import { ApiClientProvider } from '@nix/web-platform/api/api-client-provider';
import { NativeSync } from '@nix/web-platform/offline/native-sync';
import { AppErrorBoundary } from '@nix/web-foundation/components/error-boundary';
import { DailyNotePage } from './daily-notes/daily-note-page';
import { NewChatNote } from '@nix/web-pets/pets/chat/new-chat-note';
import { BookmarksPage } from './pages/bookmarks-page';
import { CalendarPage } from './pages/calendar-page';
import { HabitsPage } from './pages/habits-page';
import { MyDayPage } from './pages/my-day-page';
import { EditorPage } from './pages/editor-page';
import { PetPage } from './pages/pet-page';
import { GroupChatPage } from './pages/group-chat-page';
import { PetPlanReviewPage } from './pages/pet-plan-review-page';
import { OAuthAuthorizePage } from './pages/oauth-authorize-page';
import { NotFoundPage } from './pages/not-found-page';
import { PublicFormPage } from './pages/public-form-page';
import { PublicLinkPage } from './pages/public-link-page';
import {
  AttachmentsPage,
  ChatsPage,
  CreationStudioPage,
  PetActivityPage,
  SettingsPage,
  TemplateImportPage,
  TemplateLibraryPage,
  TrashPage,
} from './shell/lazy-screens';
import { WorkspacesPage } from './pages/workspaces-page';
import { LocalSignInPage } from './pages/local-auth/local-sign-in-page';
import { LocalSetupPage } from './pages/local-auth/local-setup-page';
import { AccountLinkPage } from './pages/local-auth/account-link-page';
import { RequireSession } from './shell/require-session';
import { AppShell } from './shell/app-shell';
import { RouteDialogContext } from '@nix/web-foundation/layout/route-dialog-context';
import { useRouteDialogRouting } from './shell/route-dialog';
import {
  LegacyWorkspaceRedirect,
  WorkspaceGate,
} from '@nix/web-workspaces/workspaces/workspace-gate';
import {
  WorkspaceGroupPage,
  WorkspaceGroupsPage,
  LegacyWorkspaceGroupRedirect,
} from '@nix/web-workspaces/workspaces/workspace-group-page';
import { ArchivedWorkspacesPage } from '@nix/web-workspaces/workspaces/archived-workspaces-page';
import { JoinWorkspacePage } from '@nix/web-workspaces/workspaces/join-workspace-page';
import { AccessibleWorkspacesProvider } from '@nix/web-workspaces/workspaces/workspace-context';
import { LaunchPage } from '@nix/web-workspaces/launch/launch-page';
import { provideArtifactView } from '@nix/web-editor/editor/artifact-view-slot';
import { provideEmbeddedViews } from '@nix/web-editor/editor/embedded-views-slot';
import { EmbeddedNoteViews } from './pages/editor/embedded-note-views';
import { registerViews } from '@nix/web-pets/register-views';
import { registerGraphView } from './graph/register-graph-view';

// An embedded artifact brings the OpenUI renderer, loaded only when one is embedded.
provideArtifactView(lazy(() => import('@nix/web-pets/openui/artifact-view')));
provideEmbeddedViews(EmbeddedNoteViews);

// Every view kind, before the first render: the real app and the demo both mount from here.
registerViews();
registerGraphView();

// Loaded when somebody opens /tokens, not before: the specimens are about 35 kB of design-lane
// reference material - every ramp step, every type scale, every rhythm demo - and nobody working
// in the product opens them. The same treatment `editor-page.tsx` gives the canvas, for the same
// reason.
const TokensPage = lazy(async () => {
  const module = await import('./pages/tokens-page');
  return { default: module.TokensPage };
});

// Secondary routes loaded on first visit: the graph and the template studio each bring a large
// dependency tree that no launch to the editor needs. Every chunk is still precached with the
// other build assets (the service worker's ASSETS list), so they open offline once installed.
const GraphPage = lazy(async () => {
  const module = await import('./pages/graph-page');
  return { default: module.GraphPage };
});
const TemplateStudioPage = lazy(async () => {
  const module = await import('./pages/template-studio-page');
  return { default: module.TemplateStudioPage };
});

function RouteLoading({ what, children }: { what: string; children: ReactElement }): ReactElement {
  return (
    <Suspense
      fallback={
        <Text variant="note" as="div" tone="muted" className="p-8">
          {`Loading ${what}…`}
        </Text>
      }
    >
      {children}
    </Suspense>
  );
}

/**
 * The server-free demo (lib/web-config.ts), which main.tsx mounts as its own root outside <App />.
 * Exported from here so the entry keeps its one dynamic import and the demo stays out of every
 * install's startup cache.
 */
export const DemoRoot = lazy(async () => {
  const module = await import('./demo/demo-page');
  await module.prepareDemo();
  return { default: module.DemoPage };
});

/**
 * The route tree and the crash barrier that wraps it.
 *
 * react-router is used in declarative mode: routes are JSX, and there are no
 * loaders, because nothing in this app fetches yet. When the api-client lands,
 * the tree moves to data mode and this file is where that happens - callers
 * only ever see <App />.
 *
 * The error boundary sits inside the router on purpose. A crash in a page
 * leaves the router mounted, so recovery re-renders the current route instead
 * of reloading the document and losing the URL state.
 *
 * <App /> expects a router above it. main.tsx supplies BrowserRouter; tests
 * supply MemoryRouter, which is what makes the URL-state convention testable
 * without a browser.
 *
 * The outer element carries the token-backed page defaults - the ground, the ink
 * and the body face - so they survive even when a crash replaces the whole route
 * tree with the error fallback.
 *
 * `min-h-dvh` is part of that promise rather than layout left over from an older
 * shell. Nothing sets a background on html or body, so this element is the only
 * thing painting the page, and the error fallback has no height of its own:
 * without a minimum, an app-level crash paints a ground the height of its own
 * error message and leaves the rest of the window browser-white - which on the
 * dark ground is a dark card on a white sheet. It does not fight the shell's
 * `h-dvh` either, because a minimum on the parent still leaves the child's
 * height definite.
 */
export function App(): ReactElement {
  return (
    <div className="min-h-dvh bg-background font-body text-foreground">
      <AppErrorBoundary>
        <AuthProvider>
          <ApiClientProvider>
            <NativeSync />
            <AppRoutes />
          </ApiClientProvider>
        </AuthProvider>
      </AppErrorBoundary>
    </div>
  );
}

/**
 * Every route of the application. <App /> mounts it under the real session and API client; the
 * server-free demo mounts it under its own, in a memory router.
 */
export function AppRoutes(): ReactElement {
  // On desktop, workspaces, trash and settings open as dialogs over the work: the app
  // renders at the work's address and the dialog at its own (see `shell/route-dialog.tsx`).
  // Always passed, so the tree keeps one shape and nothing remounts when a dialog opens.
  const { mainLocation, dialog, closeSettings } = useRouteDialogRouting();
  const studio = (
    <RouteLoading what="the template studio">
      <TemplateStudioPage />
    </RouteLoading>
  );
  return (
    <UndoProvider>
      <RouteDialogContext.Provider value={dialog}>
        <Routes location={mainLocation}>
          <Route path="/forms/:token" element={<PublicFormPage />} />
          <Route path="/links/:token" element={<PublicLinkPage />} />
          <Route path="/sign-in" element={<LocalSignInPage />} />
          <Route path="/setup" element={<LocalSetupPage />} />
          <Route path="/account-link/:token" element={<AccountLinkPage />} />

          <Route element={<RequireSession />}>
            {/* Outside the workspace list on purpose: a join link shows nothing about a workspace
                before the password is accepted, so nothing here may load one. */}
            <Route path="/join/:workspaceId" element={<JoinWorkspacePage />} />
            {/* A connector's authorization request; the session gate returns here after sign-in. */}
            <Route path="/oauth/authorize" element={<OAuthAuthorizePage />} />
            <Route element={<AccessibleWorkspacesProvider />}>
              <Route path="/workspaces/groups" element={<WorkspaceGroupsPage />} />
              <Route
                path="/workspaces/groups/:groupId"
                element={<WorkspaceGroupPage NewChatNote={NewChatNote} />}
              />
              <Route path="/workspaces/archived" element={<ArchivedWorkspacesPage />} />
              <Route
                path="/w/:workspaceId"
                element={
                  <WorkspaceGate>
                    <AppShell closeSettings={closeSettings} />
                  </WorkspaceGate>
                }
              >
                {/* One workspace, one place to be. The board is a view of a container rather
            than a destination, and search opens over whatever is on screen, so neither
            has a route of its own. */}
                <Route index element={<EditorPage />} />
                <Route
                  path="new/:recipe"
                  element={
                    <RouteLoading what="the creation studio">
                      <CreationStudioPage />
                    </RouteLoading>
                  }
                />
                <Route
                  path="items/:itemId/views/new/:recipe"
                  element={
                    <RouteLoading what="the creation studio">
                      <CreationStudioPage />
                    </RouteLoading>
                  }
                />
                <Route
                  path="items/:itemId/views/:viewId/edit/:recipe"
                  element={
                    <RouteLoading what="the creation studio">
                      <CreationStudioPage />
                    </RouteLoading>
                  }
                />

                {/* The rail's workspace-view destinations. These *are* places, unlike a board
            or a search: each is a way of looking at the whole workspace rather than at
            one container, so none of them has an item to hang off and each needs an
            address of its own. Not lazy-loaded, unlike the token specimens: the screens
            are small, and a Suspense boundary around nothing is a fallback that can only
            ever flash. */}
                <Route path="calendar" element={<CalendarPage />} />
                <Route path="habits" element={<HabitsPage />} />
                <Route path="my-day" element={<MyDayPage />} />
                <Route path="daily" element={<DailyNotePage />} />
                <Route path="daily/:date" element={<DailyNotePage />} />
                <Route
                  path="graph"
                  element={
                    <RouteLoading what="the graph">
                      <GraphPage />
                    </RouteLoading>
                  }
                />
                <Route path="pet" element={<PetPage />} />
                <Route path="pet/group/new" element={<GroupChatPage />} />
                <Route path="pet/plans/:runId/review" element={<PetPlanReviewPage />} />
                <Route
                  path="pet/activity"
                  element={
                    <RouteLoading what="the activity">
                      <PetActivityPage />
                    </RouteLoading>
                  }
                />
                <Route
                  path="chats"
                  element={
                    <RouteLoading what="the chats">
                      <ChatsPage />
                    </RouteLoading>
                  }
                />
                <Route path="bookmarks" element={<BookmarksPage />} />
                <Route
                  path="trash"
                  element={
                    <RouteLoading what="the trash">
                      <TrashPage />
                    </RouteLoading>
                  }
                />
                <Route
                  path="attachments"
                  element={
                    <RouteLoading what="the attachments">
                      <AttachmentsPage />
                    </RouteLoading>
                  }
                />
                <Route path="workspaces" element={<WorkspacesPage />} />
                <Route
                  path="templates"
                  element={
                    <RouteLoading what="the templates">
                      <TemplateLibraryPage />
                    </RouteLoading>
                  }
                />
                <Route path="templates/new" element={studio} />
                <Route
                  path="templates/import"
                  element={
                    <RouteLoading what="the template import">
                      <TemplateImportPage />
                    </RouteLoading>
                  }
                />
                <Route path="templates/:templateId/create" element={studio} />
                <Route path="templates/:templateId/edit" element={studio} />
                <Route path="items/:itemId/templates/apply/:templateId" element={studio} />

                {/* Reached from both the persistent rail and the profile menu: the rail makes
            workspace administration findable, while the profile menu keeps personal
            access tokens where somebody already expects account-level controls. Not
            lazy-loaded, for the rail destinations' reason - the screen is small, and a
            Suspense boundary around nothing is a fallback that can only ever flash. */}
                <Route
                  path="settings"
                  element={
                    <RouteLoading what="the settings">
                      <SettingsPage />
                    </RouteLoading>
                  }
                />
                <Route
                  path="workspace-groups/:groupId"
                  element={<LegacyWorkspaceGroupRedirect />}
                />

                <Route
                  path="automations"
                  element={<Navigate to="../chats?tab=automations" replace />}
                />

                {/* Where the installed app lands from a shortcut, the share sheet or an opened
            file. `/launch/...` outside a workspace is routed here by
            `LegacyWorkspaceRedirect`, which picks the workspace exactly as for `/`. */}
                <Route path="launch/:action" element={<LaunchPage />} />

                {/* The boundary is per-route rather than around the whole tree: a fallback over
            `Routes` would blank the shell while a chunk arrives. The wording matches the
            canvas's - what is loading, named, rather than a spinner claiming nothing. */}
                <Route
                  path="tokens"
                  element={
                    <Suspense
                      fallback={
                        <Text variant="note" as="div" tone="muted" className="p-8">
                          Loading the token specimens…
                        </Text>
                      }
                    >
                      <TokensPage />
                    </Suspense>
                  }
                />
                <Route path="*" element={<NotFoundPage />} />
              </Route>
              <Route path="*" element={<LegacyWorkspaceRedirect />} />
            </Route>
          </Route>
        </Routes>
      </RouteDialogContext.Provider>
    </UndoProvider>
  );
}
