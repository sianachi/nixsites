import { createNixClient } from '@nix/api-client';
import { useEffect, useState, type ReactNode } from 'react';
import { MemoryRouter } from 'react-router';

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
import { DemoContext, DemoGuideContext } from './demo-context';
import { DemoGuide } from './demo-guide';
import { createDemoMilestones } from './demo-milestones';
import { createDemoFetch, DEMO_ENTRY, DEMO_NOTES, DEMO_PROFILE, LAUNCH_BRIEF } from './demo-core';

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
export function DemoPage(): ReactNode {
  const [column, setColumn] = useState('To do');
  const [deadline, setDeadline] = useState<string | null>(null);
  const [briefEdited, setBriefEdited] = useState(false);
  const [recordMilestone] = useState(createDemoMilestones);
  const [client] = useState(() => {
    installDemoCollab(DEMO_NOTES, {
      itemId: LAUNCH_BRIEF,
      onEdit: () => {
        setBriefEdited(true);
      },
    });
    useSessionStore.setState({ status: 'authenticated', profile: DEMO_PROFILE, error: null });
    return createNixClient({
      baseUrl: globalThis.location.origin,
      tokens: {
        getAccessToken: () => Promise.resolve('demo'),
        refreshAccessToken: () => Promise.resolve('demo'),
      },
      fetch: createDemoFetch({
        onTaskChanged: () => {
          recordMilestone('first-task-change');
        },
        onPressKitMoved: setColumn,
        onPressKitDeadlineChanged: setDeadline,
      }),
    });
  });

  useEffect(() => {
    recordMilestone('start');
  }, [recordMilestone]);

  return (
    <AppErrorBoundary>
      <AuthOverrideProvider value={DEMO_AUTH}>
        <ApiClientOverrideProvider client={client}>
          <MemoryRouter initialEntries={[DEMO_ENTRY]}>
            <DemoContext value={true}>
              <DemoGuideContext
                value={<DemoGuide column={column} deadline={deadline} briefEdited={briefEdited} />}
              >
                <AppRoutes />
              </DemoGuideContext>
            </DemoContext>
          </MemoryRouter>
        </ApiClientOverrideProvider>
      </AuthOverrideProvider>
    </AppErrorBoundary>
  );
}
