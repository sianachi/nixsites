import '../csp-boot';
import type { ReactElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { fireEvent, within } from '@testing-library/dom';
import { petConnectionSchema, type NixClient } from '@nix/api-client';
import { AuthOverrideProvider } from '@nix/web-platform/auth/auth-provider';
import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import { WorkspaceProvider } from '@nix/web-workspaces/workspaces/workspace-context';
import {
  AutoOpenCompanion,
  expectChatControls,
  PHONE_WORKSPACE,
  PhoneFrame,
  companionStoryClient,
  phoneSettings,
  phoneWorkspaceState,
} from '@nix/web-pets/pets/pet-story-fixtures';
import { PetPage } from './pet-page';
import { ChatsPage } from './chats-page';
import { GroupChatPage } from './group-chat-page';

// The phone stories that open the pet page. They share the 'Nix/Companions' title with the
// package's pets.stories.tsx, so their story ids are unchanged.
export default { title: 'Nix/Companions', parameters: { layout: 'padded' } };

const ada = { id: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'Ada Admin', kind: 'person' };
const eli = { id: 'aaaaaaaa-2222-4222-8222-222222222222', name: 'Eli Editor', kind: 'person' };
const scout = { id: '77777777-7777-4777-8777-777777777777', name: 'Scout', kind: 'pet' };
const review = {
  itemId: '33333333-3333-4333-8333-333333333333',
  kind: 'group_chat',
  title: 'Launch review',
  participants: { people: [ada, eli], pets: [scout] },
  updatedAt: '2026-12-04T10:42:00Z',
};

function groupPost(minute: number, author: typeof ada, text: string, to: (typeof ada)[]) {
  return {
    id: `aaaaaaaa-0000-4000-8000-${String(minute).padStart(12, '0')}`,
    createdAt: `2026-12-04T10:${String(minute)}:00Z`,
    message: JSON.stringify({ author, text, to }),
  };
}

const atlas = companionStoryClient(
  {
    ...phoneSettings,
    settings: {
      ...phoneSettings.settings,
      profiles: [
        {
          ...phoneSettings.settings.profiles[0],
          name: 'Atlas',
          appearance: 'owl',
          provider: 'anthropic',
        },
        {
          ...phoneSettings.settings.profiles[0],
          id: scout.id,
          name: scout.name,
          appearance: 'fox',
          provider: 'anthropic',
        },
      ],
    },
  },
  petConnectionSchema.parse({
    provider: 'anthropic',
    status: 'connected',
    reason: 'Connected',
    canConnect: false,
    state: 'success',
    title: 'Launch check-in',
    messages: [
      { id: 'question', role: 'user', text: 'Can we keep Friday’s launch check-in to 15 minutes?' },
      {
        id: 'agenda',
        role: 'assistant',
        text: 'Yes. I’d give each topic five minutes.\n\n- What’s ready to ship\n- Mobile QA and any blockers\n- Who owns each handoff',
      },
      { id: 'follow-up', role: 'user', text: 'What should Eli bring?' },
      {
        id: 'reply',
        role: 'assistant',
        text: 'Ask Eli for Thursday’s mobile test results and one screenshot of any checkout issue that still needs a decision.',
      },
    ],
  }),
);

const chatsClient: NixClient = {
  ...atlas,
  query(endpoint, options) {
    if (endpoint.operation === 'chatFollowUps.list')
      return Promise.resolve(endpoint.schema.parse({ items: [], before: null }));
    if (endpoint.operation === 'automations.list')
      return Promise.resolve(endpoint.schema.parse({ items: [] }));
    if (endpoint.operation === 'directMessages.list') {
      return Promise.resolve(
        endpoint.schema.parse({
          items: [
            {
              id: '11111111-1111-4111-8111-111111111111',
              otherId: eli.id,
              otherName: eli.name,
              updatedAt: '2026-12-04T10:37:00Z',
              preview: 'Here are the mobile QA notes for Thursday.',
              readPosition: 4,
              unread: 0,
            },
          ],
        }),
      );
    }
    if (endpoint.operation === 'conversations.chats') {
      return Promise.resolve(
        endpoint.schema.parse({
          items: [review],
          nextCursor: null,
        }),
      );
    }
    if (endpoint.operation === 'skills.enabled') return Promise.resolve(endpoint.schema.parse([]));
    if (endpoint.operation === 'notifications.list')
      return Promise.resolve(
        endpoint.schema.parse({ items: [], nextCursor: null, unread: 0, revision: 1 }),
      );
    if (endpoint.operation === 'navigation.messageThread') {
      return Promise.resolve(
        endpoint.schema.parse({
          selectedId: review.itemId,
          groupCreatorId: ada.id,
          root: {
            id: review.itemId,
            type: 'chat',
            title: review.title,
            workspaceId: PHONE_WORKSPACE,
            parentId: null,
            seq: 1000,
            hasChildren: true,
            lifecycleState: 'active',
            properties: { $chat: JSON.stringify(review.participants) },
            createdAt: '2026-12-04T10:34:00Z',
            updatedAt: review.updatedAt,
          },
          replies: [
            groupPost(
              36,
              eli,
              'The checkout fix passed on both phones. Should we keep the full demo on Friday?',
              [ada],
            ),
            groupPost(39, ada, 'Let’s keep it short. Scout, what should we show in five minutes?', [
              eli,
              scout,
            ]),
            groupPost(
              40,
              scout,
              'Show one purchase from cart to receipt. Save the last minute for questions about the fix.',
              [],
            ),
            groupPost(42, eli, 'I’ll bring the test results and run the demo.', [ada]),
          ],
          older: false,
          turns: [],
        }),
      );
    }
    return atlas.query(endpoint, options);
  },
};

function chatsPreview(search: string, client: NixClient = chatsClient): ReactElement {
  return (
    <MemoryRouter initialEntries={[`/w/${PHONE_WORKSPACE}/chats?${search}`]}>
      <Routes>
        <Route
          path="/w/:workspaceId/chats"
          element={
            <ApiClientOverrideProvider client={client}>
              <WorkspaceProvider state={phoneWorkspaceState}>
                <main className="@container/chats flex h-dvh min-w-0 flex-col overflow-hidden">
                  <ChatsPage />
                </main>
              </WorkspaceProvider>
            </ApiClientOverrideProvider>
          }
        />
      </Routes>
    </MemoryRouter>
  );
}

export const PetInChats = {
  parameters: { layout: 'fullscreen' },
  render: (): ReactElement => chatsPreview('pet=1'),
  play: async ({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> => {
    const canvas = within(canvasElement);
    await canvas.findByText(/Thursday’s mobile test results/, {}, { timeout: 10000 });
    canvas.getByRole('textbox', { name: 'Message Atlas' });
    canvas.getByRole('button', { name: 'Send' });
  },
};
export const DarkPetInChats = { ...PetInChats, globals: { ground: 'dark' } };

export const MixedGroupInChats = {
  parameters: { layout: 'fullscreen', a11y: { test: 'error' } },
  render: (): ReactElement =>
    chatsPreview(`group=${review.itemId}`, withGroupDirectory(chatsClient)),
  play: async ({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> => {
    const canvas = within(canvasElement);
    await canvas.findByText('You, Eli Editor, Scout');
    canvas.getByRole('article', { name: 'Message from Ada Admin' });
    canvas.getByRole('article', { name: 'Message from Scout' });
    await canvas.findByRole('button', { name: "Don't send to Scout" });
    canvas.getByRole('textbox', { name: 'Message' });
  },
};
export const DarkMixedGroupInChats = { ...MixedGroupInChats, globals: { ground: 'dark' } };

export const NewChatWithAi = {
  parameters: { layout: 'fullscreen', a11y: { test: 'error' } },
  render: (): ReactElement => chatsPreview(''),
  play: async ({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> => {
    const canvas = within(canvasElement);
    await canvas.findByText('Atlas');
    fireEvent.click(await canvas.findByRole('button', { name: 'New chat' }));
    const menu = within(
      await within(canvasElement.ownerDocument.body).findByRole('menu', { name: 'New chat' }),
    );
    menu.getByRole('menuitem', { name: 'New message' });
    menu.getByRole('menuitem', { name: 'Group chat' });
    await menu.findByRole('menuitem', { name: 'AI conversation' });
    menu.getByRole('menuitem', { name: 'Chat note' });
  },
};

const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString();
const morningId = '44444444-4444-4444-8444-444444444444';
const automationClient: NixClient = {
  ...chatsClient,
  query(endpoint, options) {
    if (endpoint.operation === 'automations.list') {
      const defaults = {
        workspaceId: PHONE_WORKSPACE,
        enabled: true,
        scopeItemId: null,
        conditions: [],
        revision: 1,
        consecutiveFailures: 0,
        disabledReason: null,
        createdAt: minutesAgo(14400),
        updatedAt: minutesAgo(3600),
      };
      return Promise.resolve(
        endpoint.schema.parse({
          items: [
            {
              ...defaults,
              id: morningId,
              name: 'Morning briefing',
              trigger: {
                type: 'schedule',
                freq: 'weekly',
                interval: 1,
                weekdays: ['mo', 'tu', 'we', 'th', 'fr'],
                time: '08:30',
              },
              actions: [{ type: 'notify', title: 'Review today’s priorities' }],
              lastRunAt: minutesAgo(12),
            },
            {
              ...defaults,
              id: '55555555-5555-4555-8555-555555555555',
              name: 'Review new files',
              trigger: { type: 'file_uploaded' },
              actions: [
                {
                  type: 'create_item',
                  itemType: 'note',
                  parent: 'triggering_item',
                  title: 'Attachment review',
                },
              ],
              lastRunAt: minutesAgo(128),
            },
            {
              ...defaults,
              id: '66666666-6666-4666-8666-666666666666',
              name: 'Deadline reminder',
              trigger: { type: 'date_arrives', key: 'due_date', offsetMinutes: -60 },
              actions: [{ type: 'notify', title: 'Your task is due in an hour' }],
              lastRunAt: null,
              enabled: false,
            },
            {
              ...defaults,
              id: '88888888-8888-4888-8888-888888888888',
              name: 'Archive completed tasks',
              trigger: { type: 'property_changed', key: 'status', to: { value: 'Done' } },
              actions: [
                { type: 'set_property', target: 'triggering_item', key: 'archived', value: true },
              ],
              enabled: false,
              disabledReason: 'repeated_failures',
              consecutiveFailures: 3,
              lastRunAt: minutesAgo(1445),
            },
          ],
        }),
      );
    }
    if (endpoint.operation === 'automations.runs') {
      const ruleId = endpoint.path.split('/').at(-2);
      const failed = ruleId?.startsWith('8888') === true;
      const run = {
        ruleId,
        itemId: null,
        depth: 0,
        status: failed ? 'failed' : 'succeeded',
        reason: failed ? 'set_property.target_locked' : null,
      };
      return Promise.resolve(
        endpoint.schema.parse({
          items:
            ruleId === morningId
              ? [
                  {
                    ...run,
                    id: '99999999-9999-4999-8999-999999999999',
                    origin: 'schedule',
                    createdAt: minutesAgo(12),
                  },
                  {
                    ...run,
                    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                    origin: 'manual',
                    createdAt: minutesAgo(1100),
                  },
                ]
              : ruleId?.startsWith('6666')
                ? []
                : [
                    {
                      ...run,
                      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
                      origin: 'property',
                      createdAt: minutesAgo(failed ? 1445 : 128),
                    },
                  ],
          nextCursor: null,
        }),
      );
    }
    return chatsClient.query(endpoint, options);
  },
};

export const AutomationsInChats = {
  parameters: { layout: 'fullscreen', a11y: { test: 'error' } },
  render: (): ReactElement => chatsPreview('tab=automations', automationClient),
  play: async ({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> => {
    const canvas = within(canvasElement);
    const runs = await canvas.findByRole('button', { name: /Show runs of Morning briefing/ });
    fireEvent.click(runs);
    await canvas.findByRole('list', { name: 'Recent runs' });
    canvas.getByRole('searchbox', { name: 'Search automations' });
  },
};
export const DarkAutomationsInChats = { ...AutomationsInChats, globals: { ground: 'dark' } };

const groupMembers = [
  { principalId: eli.id, displayName: eli.name, kind: 'user' },
  { principalId: 'aaaaaaaa-3333-4333-8333-333333333333', displayName: 'Maya Chen', kind: 'user' },
  { principalId: 'aaaaaaaa-4444-4444-8444-444444444444', displayName: 'Sam Rivera', kind: 'user' },
  {
    principalId: 'aaaaaaaa-5555-4555-8555-555555555555',
    displayName: 'Grace Okafor',
    kind: 'user',
  },
  { principalId: 'aaaaaaaa-6666-4666-8666-666666666666', displayName: 'Alex Kim', kind: 'user' },
];
function withGroupDirectory(client: NixClient): NixClient {
  return {
    ...client,
    query(endpoint, options) {
      if (endpoint.operation === 'principal.current') {
        return Promise.resolve(
          endpoint.schema.parse({
            id: ada.id,
            tenantId: PHONE_WORKSPACE,
            displayName: ada.name,
            email: null,
            isTenantAdministrator: false,
          }),
        );
      }
      if (endpoint.operation === 'workspaces.principals.list.page') {
        const query = String(endpoint.query?.query ?? '').toLowerCase();
        return Promise.resolve(
          endpoint.schema.parse({
            items: groupMembers.filter((member) =>
              member.displayName.toLowerCase().includes(query),
            ),
            nextCursor: null,
          }),
        );
      }
      return client.query(endpoint, options);
    },
  };
}

export const NewGroupChatPhone = {
  parameters: { a11y: { test: 'error' } },
  render: (): ReactElement => (
    <MemoryRouter initialEntries={[`/w/${PHONE_WORKSPACE}/pet/group/new`]}>
      <Routes>
        <Route
          path="/w/:workspaceId"
          element={
            <ApiClientOverrideProvider
              client={withGroupDirectory(
                companionStoryClient(
                  {
                    ...phoneSettings,
                    settings: {
                      ...phoneSettings.settings,
                      profiles: [
                        ...phoneSettings.settings.profiles,
                        {
                          ...phoneSettings.settings.profiles[0],
                          id: '22222222-2222-4222-8222-222222222222',
                          name: 'Moss',
                        },
                      ],
                    },
                  },
                  petConnectionSchema.parse({
                    provider: 'anthropic',
                    status: 'connected',
                    reason: 'Connected',
                    canConnect: false,
                  }),
                ),
              )}
            >
              <WorkspaceProvider state={phoneWorkspaceState}>
                <div className="mx-auto max-w-sm">
                  <Outlet context={{ tree: { items: [] }, close: () => undefined }} />
                </div>
              </WorkspaceProvider>
            </ApiClientOverrideProvider>
          }
        >
          <Route path="pet/group/new" element={<GroupChatPage />} />
        </Route>
      </Routes>
    </MemoryRouter>
  ),
  play: async ({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> => {
    const canvas = within(canvasElement);
    await canvas.findByRole('dialog', { name: 'New group chat' });
    for (const { displayName: name } of groupMembers) {
      fireEvent.click(await canvas.findByRole('checkbox', { name }));
      canvas.getByRole('checkbox', { name, checked: true });
    }
    await canvas.findByRole('checkbox', { name: 'Pip' });
    canvas.getByRole('checkbox', { name: 'Moss' });
    canvas.getByRole('textbox', { name: 'Chat name' });
    canvas.getByRole('button', { name: 'Start group chat' });
  },
};

export const DarkNewGroupChatPhone = { ...NewGroupChatPhone, globals: { ground: 'dark' } };

export const ConversationPhone = {
  render: (): ReactElement => (
    <PhoneFrame petPage={<PetPage />}>
      <AutoOpenCompanion />
    </PhoneFrame>
  ),
};
export const NoteConversationPhone280 = {
  render: (): ReactElement => (
    <PhoneFrame
      petPage={<PetPage />}
      width={280}
      initialEntry={`/w/${PHONE_WORKSPACE}/pet?root=66666666-6666-4666-8666-666666666666`}
    >
      <PetPage />
    </PhoneFrame>
  ),
};
export const DarkNoteConversationPhone280 = {
  ...NoteConversationPhone280,
  globals: { ground: 'dark' },
};

export const DarkConversationPhone = { ...ConversationPhone, globals: { ground: 'dark' } };

export const ConversationPhone320 = {
  render: (): ReactElement => (
    <PhoneFrame width={320} petPage={<PetPage />}>
      <AutoOpenCompanion />
    </PhoneFrame>
  ),
};
export const DarkConversationPhone320 = {
  ...ConversationPhone320,
  globals: { ground: 'dark' },
};

export const ConversationPhone280 = {
  render: (): ReactElement => (
    <PhoneFrame width={280} petPage={<PetPage />}>
      <AutoOpenCompanion />
    </PhoneFrame>
  ),
};
export const DarkConversationPhone280 = {
  ...ConversationPhone280,
  globals: { ground: 'dark' },
};

export const ConversationPhoneLandscape = {
  render: (): ReactElement => (
    <PhoneFrame width={568} height={320} petPage={<PetPage />}>
      <AutoOpenCompanion />
    </PhoneFrame>
  ),
};
export const DarkConversationPhoneLandscape = {
  ...ConversationPhoneLandscape,
  globals: { ground: 'dark' },
};

export const ConversationControlsPhone = {
  render: (): ReactElement => (
    <PhoneFrame width={320} petPage={<PetPage />}>
      <AutoOpenCompanion />
    </PhoneFrame>
  ),
  play: expectChatControls,
};

function chatActionStory(author: string, action: string) {
  return {
    parameters: { layout: 'fullscreen', a11y: { test: 'error' } },
    render: (): ReactElement => (
      <AuthOverrideProvider
        value={{
          signIn: () => Promise.resolve(),
          signOut: () => Promise.resolve(),
          getAccessToken: () => Promise.resolve(null),
          handleSessionRefusal: () => undefined,
          isConfigured: true,
          accountUrl: null,
          mode: 'local',
          setupRequired: false,
        }}
      >
        {chatsPreview(
          author === 'Atlas' ? 'pet=1' : `group=${review.itemId}`,
          withGroupDirectory(chatsClient),
        )}
      </AuthOverrideProvider>
    ),
    play: async ({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> => {
      const canvas = within(canvasElement);
      const overlay = within(canvasElement.ownerDocument.body);
      if (author === 'Atlas') {
        await canvas.findByText(/Thursday’s mobile test results/, {}, { timeout: 10000 });
        const replies = await canvas.findAllByRole('button', { name: 'Atlas reply actions' });
        const latest = replies.at(-1);
        if (!latest) throw new Error('Missing Pet actions.');
        fireEvent.click(latest);
      } else {
        const row = within(await canvas.findByRole('article', { name: `Message from ${author}` }));
        fireEvent.click(row.getByRole('button', { name: /Message actions/ }));
      }
      fireEvent.click(await overlay.findByRole('menuitem', { name: action }));
      const dialog = within(await overlay.findByRole('dialog', { name: action }));
      if (action === 'Remind me') {
        dialog.getByRole('button', { name: 'Set reminder' });
        return;
      }
      fireEvent.change(dialog.getByRole('combobox', { name: 'Save in' }), {
        target: { value: PHONE_WORKSPACE },
      });
      await dialog.findByText(/Anyone who can read the top level/);
      dialog.getByRole('checkbox', { name: /original message/ });
    },
  };
}

export const TaskFromGroup = chatActionStory('Ada Admin', 'Create task');
export const NoteFromAiReply = chatActionStory('Scout', 'Create note');
export const ReminderFromPet = chatActionStory('Atlas', 'Remind me');
export const DarkTaskFromGroup = { ...TaskFromGroup, globals: { ground: 'dark' } };
export const DarkNoteFromAiReply = { ...NoteFromAiReply, globals: { ground: 'dark' } };
export const DarkReminderFromPet = { ...ReminderFromPet, globals: { ground: 'dark' } };
