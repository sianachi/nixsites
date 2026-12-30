import { type ReactElement } from 'react';
import { createNixClient, type NixClient } from '@nix/api-client';
import { MemoryRouter, Route, Routes } from 'react-router';
import { WorkspaceProvider } from '@nix/web-workspaces/workspaces/workspace-context';
import { PHONE_WORKSPACE, phoneWorkspaceState } from '@nix/web-pets/pets/pet-story-fixtures';
import { MessageBookmarks } from '../bookmarks/message-bookmarks';
import { useMessageSaves } from '../chats/use-message-saves';
import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import { within } from '@testing-library/dom';
import { DirectThread } from '../chats/direct-thread';
import { useDirectDrafts } from '../chats/use-direct-drafts';

export default {
  title: 'Nix/Chats',
  parameters: { layout: 'fullscreen', a11y: { test: 'error' } },
};

const workspace = '11111111-1111-4111-8111-111111111111';
const conversation = '22222222-2222-4222-8222-222222222222';
const incoming = '33333333-3333-4333-8333-333333333333';
const outgoing = '44444444-4444-4444-8444-444444444444';
const file = '55555555-5555-4555-8555-555555555555';
const timestamp = '2026-12-04T10:42:00Z';
const noop = (): void => undefined;
const client = createNixClient({
  baseUrl: 'http://nix.invalid',
  tokens: {
    getAccessToken: () => Promise.resolve(null),
    refreshAccessToken: () => Promise.resolve(null),
  },
  fetch: () =>
    Promise.resolve(
      Response.json({
        conversation: {
          id: conversation,
          otherId: incoming,
          otherName: 'Maya Chen',
          updatedAt: timestamp,
          preview: 'Can you check the last section?',
          readPosition: 2,
          unread: 0,
        },
        items: [
          {
            id: outgoing,
            position: 1,
            mine: true,
            text: 'Here’s the draft for Friday’s handoff.',
            createdAt: '2026-12-04T10:37:00Z',
          },
          {
            id: incoming,
            position: 2,
            mine: false,
            text: 'Can you check the last section? I used https://www.w3.org/WAI/standards-guidelines/wcag/.',
            createdAt: timestamp,
          },
        ],
        attachments: [
          {
            id: file,
            messageId: outgoing,
            name: 'Launch checklist.pdf',
            bytes: 24576,
            mediaType: 'application/pdf',
            thumbnail: false,
          },
        ],
        before: null,
      }),
    ),
});

export const PrivateConversation = {
  render: function Conversation(): ReactElement {
    const drafts = useDirectDrafts();
    return (
      <ApiClientOverrideProvider client={client}>
        <main className="@container/chats flex h-dvh min-w-0 flex-col overflow-hidden">
          <DirectThread
            workspace={workspace}
            id={conversation}
            back={noop}
            onActivity={noop}
            composer={drafts.forThread(conversation)}
          />
        </main>
      </ApiClientOverrideProvider>
    );
  },
  play: async ({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> => {
    const canvas = within(canvasElement);
    await canvas.findByRole('button', { name: 'Download Launch checklist.pdf' });
    canvas.getByRole('link', { name: /www.w3.org/ });
    canvas.getByRole('textbox', { name: 'Message' });
  },
};

export const DarkPrivateConversation = { ...PrivateConversation, globals: { ground: 'dark' } };

const shelfClient: NixClient = {
  ...client,
  query(endpoint, options) {
    if (endpoint.operation !== 'chatFollowUps.list') return client.query(endpoint, options);
    const shared = {
      workspaceId: PHONE_WORKSPACE,
      conversationId: conversation,
      position: null,
      bookmarkedAt: timestamp,
      remindAt: null,
    };
    return Promise.resolve(
      endpoint.schema.parse({
        items: [
          {
            ...shared,
            id: file,
            kind: 'group',
            messageId: outgoing,
            preview: 'Can we check the mobile layout on Friday?',
            remindAt: '2027-01-15T10:30:00Z',
          },
          {
            ...shared,
            id: workspace,
            kind: 'direct',
            messageId: incoming,
            position: 5,
            preview: null,
          },
          { ...shared, id: outgoing, kind: 'pet', messageId: 'turn-3', preview: null },
        ],
        before: null,
      }),
    );
  },
};

function MessageShelf(): ReactElement {
  const saves = useMessageSaves();
  return (
    <main className="max-w-md p-4">
      <MessageBookmarks saves={saves} rows={saves.rows} />
    </main>
  );
}

export const SavedMessages = {
  render: (): ReactElement => (
    <MemoryRouter initialEntries={[`/w/${PHONE_WORKSPACE}/bookmarks`]}>
      <Routes>
        <Route
          path="/w/:workspaceId/bookmarks"
          element={
            <ApiClientOverrideProvider client={shelfClient}>
              <WorkspaceProvider state={phoneWorkspaceState}>
                <MessageShelf />
              </WorkspaceProvider>
            </ApiClientOverrideProvider>
          }
        />
      </Routes>
    </MemoryRouter>
  ),
  play: async ({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> => {
    const canvas = within(canvasElement);
    await canvas.findByRole('link', { name: /mobile layout/ });
    canvas.getByRole('link', { name: /Attachment/ });
    canvas.getByRole('link', { name: /Companion message/ });
  },
};

export const DarkSavedMessages = { ...SavedMessages, globals: { ground: 'dark' } };
