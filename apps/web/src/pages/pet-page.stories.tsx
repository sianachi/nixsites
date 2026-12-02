import type { ReactElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { within } from '@testing-library/dom';
import { petConnectionSchema } from '@nix/api-client';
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
import { GroupChatPage } from './group-chat-page';

// The phone stories that open the pet page. They share the 'Nix/Companions' title with the
// package's pets.stories.tsx, so their story ids are unchanged.
export default { title: 'Nix/Companions', parameters: { layout: 'padded' } };

export const NewGroupChatPhone = {
  render: (): ReactElement => (
    <MemoryRouter initialEntries={[`/w/${PHONE_WORKSPACE}/pet/group/new`]}>
      <Routes>
        <Route
          path="/w/:workspaceId"
          element={
            <ApiClientOverrideProvider
              client={companionStoryClient(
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
              )}
            >
              <WorkspaceProvider state={phoneWorkspaceState}>
                <div className="mx-auto max-w-sm">
                  <Outlet context={{ tree: { items: [] } }} />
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
    await canvas.findByRole('checkbox', { name: 'Pip' });
    canvas.getByRole('checkbox', { name: 'Moss' });
    canvas.getByRole('textbox', { name: 'Chat name' });
    canvas.getByRole('button', { name: 'Start group chat' });
  },
};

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
