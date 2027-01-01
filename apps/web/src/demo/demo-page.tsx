import type { HomeProject } from './home-project';
import { createNixClient } from '@nix/api-client';
import { notifyItemChildrenChanged } from '@nix/web-foundation/lib/item-children-changed';
import { usePetSettings } from '@nix/web-platform/api/use-pet-settings';
import { DEMO_PET_NAME } from './demo-ai';
import { useEffect, useState, type ReactNode } from 'react';
import { MemoryRouter, useNavigate } from 'react-router';

import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import { AppRoutes } from '../app';
import { AuthOverrideProvider, type AuthContextValue } from '@nix/web-platform/auth/auth-provider';
import { useSessionStore } from '@nix/web-foundation/lib/session-store';
import { AppErrorBoundary } from '@nix/web-foundation/components/error-boundary';
import {
  bodyCacheAccountEpoch,
  clearBodyCache,
  openBodyCache,
} from '@nix/web-foundation/lib/body-cache';
import { installDemoCollab } from './demo-collab';
import { DemoContext, DemoProjectContext, type DemoMode } from './demo-context';
import { createDemoMilestones } from './demo-milestones';
import type { DemoOrganizer } from './demo-note-items';
import {
  createDemoWorkspace,
  DEMO_ENTRY,
  DEMO_PROFILE,
  DEMO_WORKSPACE,
  PICNIC,
  PRODUCT_LAUNCH,
} from './demo-core';

export { takeDemoProject } from './home-project';

const leave = (): Promise<void> => {
  globalThis.location.assign('/');
  return Promise.resolve();
};

const DEMO_AUTH: AuthContextValue = {
  signIn: leave,
  signOut: leave,
  getAccessToken: () => Promise.resolve('demo'),
  handleSessionRefusal: () => undefined,
  isConfigured: true,
  accountUrl: null,
  mode: 'oidc',
  setupRequired: false,
};

/**
 * Starts each visit clean: drops note bodies a previous visit left in this browser, then opens the
 * body cache for the demo visitor as signing in would, without which the editor refuses to sync.
 */
export async function prepareDemo(): Promise<void> {
  const { subject } = DEMO_PROFILE;
  await clearBodyCache(subject, bodyCacheAccountEpoch(subject)).catch(() => undefined);
  await openBodyCache(subject, { reauthorized: true });
}

/**
 * The real application over a sample workspace held in this tab, for an install that turns the
 * demo on (`demo` in web-config.json). main.tsx mounts it outside <App />: the session is fixed
 * and the API client's fetch is the in-memory Core in demo-core.ts. A reload starts over.
 */
// Prepare the socket and the client together before React renders. In Strict Mode a
// state initializer may run twice, which would give imported pages different IDs.
export function createDemoSession(project?: HomeProject): {
  recordMilestone: ReturnType<typeof createDemoMilestones>;
  client: ReturnType<typeof createNixClient>;
  organizer: DemoOrganizer;
  entry: string;
} {
  const recordMilestone = createDemoMilestones();
  useSessionStore.setState({ status: 'authenticated', profile: DEMO_PROFILE, error: null });
  const workspace = createDemoWorkspace(
    {
      onPlanChanged: () => {
        notifyItemChildrenChanged(DEMO_WORKSPACE, PICNIC);
      },
      onTaskChanged: () => {
        recordMilestone('first-task-change');
      },
    },
    project,
  );
  installDemoCollab(workspace.notes);
  const client = createNixClient({
    baseUrl: globalThis.location.origin,
    tokens: {
      getAccessToken: () => Promise.resolve('demo'),
      refreshAccessToken: () => Promise.resolve('demo'),
    },
    fetch: workspace.fetch,
  });
  return { recordMilestone, client, organizer: workspace.organizer, entry: workspace.entry };
}

export function DemoPage({
  session,
}: { session?: ReturnType<typeof createDemoSession> } = {}): ReactNode {
  const [{ client, organizer, entry, recordMilestone }] = useState(
    () => session ?? createDemoSession(),
  );

  useEffect(() => {
    recordMilestone('start');
  }, [recordMilestone]);

  return (
    <AppErrorBoundary>
      <AuthOverrideProvider value={DEMO_AUTH}>
        <ApiClientOverrideProvider client={client}>
          <MemoryRouter initialEntries={[entry]}>
            <DemoContext value={true}>
              <DemoWorkspace organizer={organizer} />
            </DemoContext>
          </MemoryRouter>
        </ApiClientOverrideProvider>
      </AuthOverrideProvider>
    </AppErrorBoundary>
  );
}

function DemoWorkspace({ organizer }: { readonly organizer: DemoOrganizer }): ReactNode {
  const [mode, setMode] = useState<DemoMode>('simple');
  const navigate = useNavigate();
  const { saved } = usePetSettings();
  const pet = saved?.settings.profiles.find(
    (profile) => profile.id === saved.settings.activePetId,
  ) ?? { name: DEMO_PET_NAME, appearance: 'owl' as const };
  function startTour(replay: boolean): void {
    // Reopen the original note on replay, keeping this visit’s edits and ticks.
    setMode('tour');
    if (replay) void navigate(DEMO_ENTRY);
  }
  return (
    <DemoProjectContext
      value={{ itemId: PRODUCT_LAUNCH, noteId: PICNIC, mode, setMode, startTour, organizer, pet }}
    >
      <AppRoutes />
    </DemoProjectContext>
  );
}
