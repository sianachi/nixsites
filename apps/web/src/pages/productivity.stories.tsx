import { createNixClient, type Workspace } from '@nix/api-client';
import { StatusLine, UndoProvider } from '@nix/ui';
import { useState, type ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import { WorkspaceProvider } from '@nix/web-workspaces/workspaces/workspace-context';
import { dateText } from '@nix/web-views/habit-tracker/habit-days';
import { WIDGET_CATALOG } from '../productivity/use-my-day-widgets';
import { MyDayPage } from './my-day-page';
import { HabitsPage } from './habits-page';

export default { title: 'Nix/Pages/Productivity', parameters: { layout: 'fullscreen' } };

const ID = 'd5555555-5555-4555-8555-555555555555';
const HABIT = 'a1111111-1111-4111-8111-111111111111';
const noop = (): void => undefined;
const workspace: Workspace = {
  id: ID,
  name: 'Personal',
  kind: 'personal',
  versionRetentionDays: 90,
  storageQuotaBytes: 1073741824,
  storageUsedBytes: 0,
  createdAt: '2026-01-01T00:00:00Z',
  canRename: true,
  canManageMembers: true,
  canLeave: false,
  canUseDailyNotes: true,
  pendingInvitationId: null,
  lifecycleState: 'active',
  archivedAt: null,
  membershipLocked: false,
  collaboration: true,
};

function Example({
  habits = false,
  empty = false,
  failed = false,
  expanded = false,
  resized = false,
}: {
  readonly habits?: boolean;
  readonly empty?: boolean;
  readonly failed?: boolean;
  readonly expanded?: boolean;
  readonly resized?: boolean;
}): ReactNode {
  const [client] = useState(() =>
    createNixClient({
      baseUrl: 'https://nix.example.test',
      tokens: {
        getAccessToken: () => Promise.resolve('story'),
        refreshAccessToken: () => Promise.resolve('story'),
      },
      fetch: async (input, init) => {
        const body = await new Response(init?.body ?? null).text();
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        );
        if (failed)
          return Response.json(
            { code: 'core.unavailable', detail: 'Core could not be reached. Try again.' },
            { status: 503 },
          );
        if (url.pathname.endsWith('/ui-settings'))
          return Response.json({
            settings: empty
              ? { 'myDay.widgets': [] }
              : expanded
                ? {
                    'myDay.widgets': WIDGET_CATALOG,
                    ...(resized
                      ? {
                          'myDay.widgetSizes': {
                            capture: { columns: 2, height: 96 },
                            focus: { columns: 1, height: 128 },
                          },
                        }
                      : {}),
                  }
                : {},
            revision: 1,
          });
        if (url.pathname.endsWith('/bookmarks')) return Response.json({ items: [], hidden: 0 });
        if (url.pathname.endsWith('/query')) {
          const isHabit = body.includes('$habit');
          return Response.json({
            workspaceId: ID,
            today: dateText(new Date()),
            limit: 500,
            truncated: false,
            groupBy: null,
            groups: [],
            results: empty
              ? []
              : [
                  {
                    id: HABIT,
                    workspaceId: ID,
                    title: isHabit ? 'Read' : 'Plan the week',
                    type: 'note',
                    containerId: null,
                    containerTitle: 'Personal',
                    properties: {},
                    group: null,
                  },
                ],
          });
        }
        if (url.pathname.endsWith('/habit'))
          return Response.json({
            habitId: HABIT,
            frequency: 'daily',
            weekdays: [],
            timezone: 'Etc/UTC',
            startDate: '2026-01-01',
            target: 1,
            unit: 'times',
            reminderTime: null,
            status: 'active',
            checkIns: [],
            weeks: [],
            occurrences: null,
            progress: null,
            months: null,
          });
        return Response.json({
          workspaceId: ID,
          from: dateText(new Date()),
          to: dateText(new Date()),
          entries: [],
          unplaceable: [],
          entryLimit: 2000,
          entriesTruncated: false,
          seriesTruncated: false,
        });
      },
    }),
  );

  return (
    <ApiClientOverrideProvider client={client}>
      <MemoryRouter initialEntries={[`/w/${ID}`]}>
        <Routes>
          <Route
            path="/w/:workspaceId/*"
            element={
              <WorkspaceProvider
                state={{
                  status: 'ready',
                  workspaces: [workspace],
                  error: null,
                  reload: noop,
                  workspaceCreated: noop,
                  workspaceUpdated: noop,
                  workspaceRemoved: noop,
                }}
              >
                <UndoProvider>
                  <div className="flex h-dvh flex-col">
                    {habits ? <HabitsPage /> : <MyDayPage />}
                    <StatusLine />
                  </div>
                </UndoProvider>
              </WorkspaceProvider>
            }
          />
        </Routes>
      </MemoryRouter>
    </ApiClientOverrideProvider>
  );
}

export const MyDay = { render: (): ReactNode => <Example /> };
export const Habits = { render: (): ReactNode => <Example habits /> };
export const EmptyMyDay = { render: (): ReactNode => <Example empty /> };
export const EmptyHabits = { render: (): ReactNode => <Example habits empty /> };
export const Unavailable = { render: (): ReactNode => <Example failed /> };

export const MoreWidgets = { render: (): ReactNode => <Example expanded /> };

export const ResizedWidgets = { render: (): ReactNode => <Example expanded resized /> };
