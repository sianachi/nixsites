import { createNixClient, type NixClient } from '@nix/api-client';
import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import { waitFor, within } from '@testing-library/dom';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { PHONE_WORKSPACE } from './pet-story-fixtures';
import type { CallLaunch } from './calls/media-host';
import MediaPanel from './calls/media-panel';
import { AfterCall } from './calls/call-history';
import { CallSettings } from './calls/call-settings';

export default { title: 'Nix/Companions/Calls', parameters: { layout: 'fullscreen' } };
function previewClient(instanceAvailable: boolean, keyHint: string | null): NixClient {
  return {
    ...createNixClient({
      baseUrl: 'http://nix.invalid',
      tokens: {
        getAccessToken: () => Promise.resolve(null),
        refreshAccessToken: () => Promise.resolve(null),
      },
    }),
    execute: (endpoint) =>
      endpoint.operation === 'pets.call'
        ? Promise.resolve(endpoint.schema.parse({ state: 'ready', instanceAvailable, keyHint }))
        : Promise.reject(new Error('This preview has no network access.')),
  };
}
const preview = previewClient(false, null);
const both = previewClient(true, '1234');
const personal = previewClient(false, '1234');
const previewCall: CallLaunch = {
  kind: 'call',
  pet: {
    name: 'Pip',
    id: '44444444-4444-4444-8444-444444444444',
    instructions: '',
    appearance: 'cat',
    provider: 'anthropic',
    model: '',
    applyWithoutAsking: false,
  },
  memoryMode: 'ask',
  workspaceAccess: true,
  applyWithoutAsking: false,
  held: false,
};
function panel(launch: CallLaunch, client: NixClient): ReactElement {
  return (
    <MemoryRouter initialEntries={['/w/' + PHONE_WORKSPACE]}>
      <ApiClientOverrideProvider client={client}>
        <MediaPanel
          launch={launch}
          workspaceId={PHONE_WORKSPACE}
          workspaceName="Northstar"
          subject="story"
          minimized={false}
          onMinimize={() => undefined}
          onClose={() => undefined}
        />
      </ApiClientOverrideProvider>
    </MemoryRouter>
  );
}
export const ChooseBilling = {
  render: (): ReactElement => panel(previewCall, both),
  play: async ({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> => {
    const canvas = within(canvasElement);
    await canvas.findByRole('combobox', { name: 'Bill this call to' });
    if (!canvas.getByRole('button', { name: 'Start call' }).hasAttribute('disabled'))
      throw new Error('A call needs an explicit payer.');
  },
};
export const PersonalKey = {
  render: (): ReactElement => panel(previewCall, personal),
  play: async ({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> => {
    const canvas = within(canvasElement);
    await waitFor(() => {
      if (canvas.queryByText('Checking call access…')) throw new Error('Waiting for call access.');
    });
    if (canvas.queryByText(/ending 1234/u)) throw new Error('Keep key details in settings.');
    if (canvas.queryByRole('combobox', { name: 'Bill this call to' }))
      throw new Error('The only available call key should be selected automatically.');
  },
};
export const KeepCall = {
  render: (): ReactElement => (
    <ApiClientOverrideProvider client={preview}>
      <div className="mx-auto flex max-w-md flex-col gap-3 p-4">
        <AfterCall
          workspaceId={PHONE_WORKSPACE}
          initial="summary"
          mode="ask"
          facts={['I prefer project updates on Friday.']}
          onClose={() => undefined}
          call={{
            id: '11111111-1111-4111-8111-111111111111',
            reason: '',
            confirmed: true,
            captions: [
              { speaker: 'You', text: 'I prefer project updates on Friday.' },
              { speaker: 'Companion', text: 'The update is on your task list.' },
              { speaker: 'Nix', text: 'Task added.' },
            ],
          }}
        />
      </div>
    </ApiClientOverrideProvider>
  ),
  play: async ({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> => {
    const canvas = within(canvasElement);
    await canvas.findByRole('button', { name: 'Save summary' });
    canvas.getByRole('button', { name: 'Discard call' });
    canvas.getByRole('checkbox', { name: 'I prefer project updates on Friday.' });
  },
};

export const CallPreferences = {
  render: (): ReactElement => (
    <ApiClientOverrideProvider client={preview}>
      <div className="mx-auto flex max-w-md flex-col gap-3 p-4">
        <CallSettings chatProvider="Claude" />
      </div>
    </ApiClientOverrideProvider>
  ),
  play: async ({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> => {
    const canvas = within(canvasElement);
    await canvas.findByLabelText('Personal OpenAI API key');
    if (canvas.queryByRole('combobox', { name: 'Bill this call to' }))
      throw new Error('A call without a key should open key setup.');
    canvas.getByRole('combobox', { name: 'After each call' });
    if (!canvas.getByRole('button', { name: 'Save OpenAI setup' }).hasAttribute('disabled'))
      throw new Error('An empty key cannot be submitted.');
  },
};
