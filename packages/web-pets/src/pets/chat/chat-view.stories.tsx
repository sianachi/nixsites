import { createNixClient, NixApiError, type NixClient, type Workspace } from '@nix/api-client';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { ReactNode } from 'react';
import { within } from '@testing-library/dom';
import userEvent from '@testing-library/user-event';
import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import { AccessibleWorkspacesProvider } from '@nix/web-workspaces/workspaces/workspace-context';
import { chatBootstrap } from './chat-bootstrap-fixture';
import { ChatView } from './chat-view';

export default { title: 'Nix/Views/Chat', parameters: { layout: 'fullscreen' } };
const id = '11111111-1111-4111-8111-111111111111';
const workspace: Workspace = {
  id,
  name: 'Research',
  versionRetentionDays: 90,
  storageQuotaBytes: 0,
  storageUsedBytes: 0,
  createdAt: '2026-01-01T00:00:00Z',
  kind: 'shared',
  canRename: true,
  canManageMembers: true,
  canLeave: true,
  canUseDailyNotes: true,
  pendingInvitationId: null,
  lifecycleState: 'active',
  archivedAt: null,
  membershipLocked: false,
  collaboration: true,
};
const bootstrap = chatBootstrap({ workspaces: [workspace], activePetId: id });
function Example({
  reader = false,
  streaming = false,
  failed = false,
  missing = false,
  thread = false,
  message = 'Research and planning share a priority: test the next release with a small group before rollout.',
}: {
  readonly reader?: boolean;
  /** A reply still being written, beside the saved messages. */
  readonly streaming?: boolean;
  readonly failed?: boolean;
  /** The chat note has no conversation yet (404). */
  readonly missing?: boolean;
  /** A question and its reply on two different days. */
  readonly thread?: boolean;
  readonly message?: string;
}): ReactNode {
  const base = createNixClient({
    baseUrl: 'http://nix.invalid',
    tokens: {
      getAccessToken: () => Promise.resolve(null),
      refreshAccessToken: () => Promise.resolve(null),
    },
  });
  const client: NixClient = {
    ...base,
    query: (endpoint) =>
      missing && endpoint.operation === 'conversations.get'
        ? Promise.reject(
            new NixApiError({ kind: 'http', code: 'http.404', status: 404, message: 'Not found' }),
          )
        : Promise.resolve(
            endpoint.schema.parse(
              endpoint.operation === 'navigation.bootstrap'
                ? bootstrap
                : endpoint.operation.startsWith('skills.')
                  ? []
                  : endpoint.operation === 'pets.settings'
                    ? bootstrap.petSettings
                    : endpoint.operation === 'conversations.messages'
                      ? {
                          items: [
                            ...(thread
                              ? [
                                  {
                                    id: '22222222-2222-4222-8222-222222222222',
                                    role: 'user' as const,
                                    text: 'Draft the plan',
                                    seq: '0',
                                    createdAt: '2026-01-01T09:00:00Z',
                                    authorId: null,
                                    sourceWorkspaceIds: [id],
                                  },
                                ]
                              : []),
                            {
                              id,
                              role: 'assistant',
                              text: message,
                              seq: '1',
                              createdAt: thread ? '2026-01-02T09:00:00Z' : '2026-01-01T00:00:00Z',
                              authorId: null,
                              sourceWorkspaceIds: [id],
                            },
                          ],
                          nextCursor: null,
                        }
                      : {
                          itemId: id,
                          workspaceId: id,
                          title: 'Shared priorities',
                          sourceWorkspaceIds: [id],
                          petId: id,
                          revision: 1,
                          canSend: !reader,
                          canEdit: !reader,
                          turn: streaming
                            ? {
                                id,
                                requestId: id,
                                status: 'running',
                                error: null,
                                text: 'Drafting the plan',
                              }
                            : failed
                              ? {
                                  id,
                                  requestId: id,
                                  status: 'failed',
                                  error: 'The provider could not answer.',
                                }
                              : null,
                        },
            ),
          ),
    execute: (endpoint) =>
      Promise.resolve(
        endpoint.schema.parse({
          provider: 'anthropic',
          status: 'connected',
          reason: '',
          canConnect: false,
          models: [{ id: 'claude-fast', name: 'Claude Fast', default: true, supportsTools: true }],
        }),
      ),
  };
  return (
    <ApiClientOverrideProvider client={client}>
      <MemoryRouter>
        <Routes>
          <Route element={<AccessibleWorkspacesProvider />}>
            <Route
              path="*"
              element={
                <main className="flex h-dvh flex-col p-4">
                  <h1 className="sr-only">Shared priorities</h1>
                  <ChatView itemId={id} workspaceId={id} />
                </main>
              }
            />
          </Route>
        </Routes>
      </MemoryRouter>
    </ApiClientOverrideProvider>
  );
}
export const Editor = { render: (): ReactNode => <Example /> };
export const Reader = { render: (): ReactNode => <Example reader /> };
export const Streaming = { render: (): ReactNode => <Example streaming /> };
export const Thread = { render: (): ReactNode => <Example thread /> };
export const Missing = { render: (): ReactNode => <Example missing /> };
export const Dark = { ...Editor, globals: { ground: 'dark' } };

export const LongReply = {
  render: (): ReactNode => <Example message={'a'.repeat(6000) + ' Final conclusion.'} />,
};

export const Models = {
  render: (): ReactNode => <Example />,
  play: async ({ canvasElement }: { readonly canvasElement: HTMLElement }): Promise<void> => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Chat model' }));
    await within(canvasElement.ownerDocument.body).findByRole('option', { name: 'Claude Fast' });
  },
};

export const Diagnostics = {
  render: (): ReactNode => <Example failed />,
  play: async ({ canvasElement }: { readonly canvasElement: HTMLElement }): Promise<void> => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Review diagnostics' }));
    await within(canvasElement.ownerDocument.body).findByRole('dialog', {
      name: 'Share AI diagnostics',
    });
  },
};
