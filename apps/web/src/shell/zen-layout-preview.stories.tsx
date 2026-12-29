import { createNixClient, type NixClient } from '@nix/api-client';
import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import { Button, UndoProvider } from '@nix/ui';
import { within } from '@testing-library/dom';
import userEvent from '@testing-library/user-event';
import { useContext, type ReactNode } from 'react';
import { DemoContext, DemoProjectContext } from '../demo/demo-context';

import {
  useZenLayoutPreview,
  ZenLayoutPreview,
  type PreferenceSection,
} from './zen-layout-preview';

export default { title: 'Nix/Shell/Preferences' };

const client: NixClient = {
  ...createNixClient({
    baseUrl: 'http://nix.invalid',
    tokens: {
      getAccessToken: () => Promise.resolve(null),
      refreshAccessToken: () => Promise.resolve(null),
    },
  }),
  execute: (endpoint) =>
    Promise.resolve(
      endpoint.schema.parse({
        models: endpoint.path.includes('/openai/')
          ? [
              { id: 'gpt-6-luna', name: 'GPT-6 Luna', default: true, supportsTools: true },
              { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', default: false, supportsTools: true },
            ]
          : [
              { id: 'sample/fast', name: 'Fast', default: true, supportsTools: true },
              { id: 'sample/strong', name: 'Strong', default: false, supportsTools: true },
            ],
      }),
    ),
  query: (endpoint) =>
    Promise.resolve(
      endpoint.schema.parse(
        endpoint.operation === 'pets.settings'
          ? { revision: 0, settings: { enabled: false, activePetId: null, profiles: [] } }
          : { keys: [] },
      ),
    ),
};

function Example({
  welcome = false,
  narrow = false,
  section = 'sidebar',
}: {
  readonly welcome?: boolean;
  readonly narrow?: boolean;
  readonly section?: PreferenceSection;
}): ReactNode {
  const preview = useZenLayoutPreview(null);
  const demo = useContext(DemoContext);
  return (
    <>
      <Button
        ref={(button) => {
          preview.setTrigger(button);
        }}
        variant="secondary"
        onClick={() => {
          if (demo) preview.replayTour();
          else preview.open(welcome ? 'theme' : section);
        }}
      >
        {demo ? 'Take a tour' : 'Open preferences'}
      </Button>
      <ZenLayoutPreview preview={{ ...preview, welcome }} narrow={narrow} />
    </>
  );
}

function sample(options: Parameters<typeof Example>[0]): ReactNode {
  return (
    <ApiClientOverrideProvider client={client}>
      <UndoProvider>
        <Example {...options} />
      </UndoProvider>
    </ApiClientOverrideProvider>
  );
}

async function openPreferences({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> {
  await userEvent.click(within(canvasElement).getByRole('button', { name: 'Open preferences' }));
}

export const DemoCustomization = {
  render: (): ReactNode => (
    <DemoContext value={true}>
      <DemoProjectContext
        value={{
          itemId: 'launch',
          noteId: 'picnic',
          organizer: { grouping: 'person', apply: () => null },
          pet: { name: 'Pip', appearance: 'owl' },
          mode: 'simple',
          setMode: () => undefined,
          startTour: () => undefined,
        }}
      >
        {sample({})}
      </DemoProjectContext>
    </DemoContext>
  ),
  play: async ({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Take a tour' }));
    await userEvent.click(await canvas.findByRole('button', { name: 'Customize Nix' }));
    await canvas.findByText('You’ll return to the tour.');
  },
};

export const FirstVisit = {
  render: (): ReactNode => sample({ welcome: true }),
  play: openPreferences,
};
export const ChooseShortcuts = {
  render: (): ReactNode => sample({ welcome: true }),
  play: async ({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> => {
    await openPreferences({ canvasElement });
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Continue' }));
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Calendar' }));
  },
};
export const OptionalAI = {
  render: (): ReactNode => sample({ welcome: true }),
  play: async ({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> => {
    await openPreferences({ canvasElement });
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Continue' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Set up AI' }));
    await userEvent.click(await canvas.findByRole('checkbox', { name: 'Use AI in my workspaces' }));
    await userEvent.click(canvas.getByText('Fox'));
    await userEvent.click(canvas.getByRole('radio', { name: 'OpenRouter' }));
    await userEvent.type(await canvas.findByLabelText('OpenRouter API key'), 'example-only');
    await userEvent.click(canvas.getByRole('button', { name: 'Load models' }));
    await canvas.findByRole('option', { name: 'Strong' });
    await userEvent.selectOptions(
      canvas.getByRole('combobox', { name: 'Chat model' }),
      'sample/strong',
    );
  },
};
export const AI = { render: (): ReactNode => sample({ section: 'ai' }), play: openPreferences };
export const OpenAiOnboarding = {
  render: (): ReactNode => sample({ section: 'ai', narrow: true }),
  play: async ({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> => {
    await openPreferences({ canvasElement });
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('checkbox', { name: 'Use AI in my workspaces' }));
    await userEvent.click(canvas.getByRole('radio', { name: 'OpenAI' }));
    await userEvent.type(await canvas.findByLabelText('OpenAI API key'), 'example-only');
    await userEvent.click(canvas.getByRole('button', { name: 'Load models' }));
    await canvas.findByRole('option', { name: 'Default (GPT-6 Luna)' });
    await canvas.findByText(/Think harder uses GPT-6.2 Sol/);
  },
};
export const Sidebar = { render: (): ReactNode => sample({}), play: openPreferences };
export const Tools = {
  render: (): ReactNode => sample({ section: 'tools' }),
  play: openPreferences,
};
export const PhoneTheme = {
  render: (): ReactNode => sample({ narrow: true, section: 'theme' }),
  play: openPreferences,
};

export const Theme = {
  render: (): ReactNode => sample({ section: 'theme' }),
  play: openPreferences,
};
export const DarkTheme = { ...Theme, globals: { ground: 'dark' } };

export const CompareAccents = {
  ...Theme,
  play: async ({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> => {
    await openPreferences({ canvasElement });
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('radio', { name: 'Pine' }));
    const group = canvas.getByRole('group', { name: 'Accent color' });
    const radios = within(group).getAllByRole('radio');
    const colors = Array.from(
      group.querySelectorAll('[data-theme-preview] > :first-child'),
      (mark) => getComputedStyle(mark).backgroundColor,
    );
    if (new Set(colors).size !== radios.length) {
      throw new Error('Each palette must keep its own accent when previewing another palette.');
    }
  },
};
