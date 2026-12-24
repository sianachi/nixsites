import { createNixClient } from '@nix/api-client';
import { Button, UndoProvider } from '@nix/ui';
import { useState, type ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import {
  storyContainer,
  storyItem,
  recordStoryView,
} from '@nix/web-collections/core/story-container';
import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import { ItemPanels } from '../pages/editor/item-panels';
import type { Pane } from './item-panel';

export default { title: 'Nix/Items/Item settings', parameters: { layout: 'fullscreen' } };

const options = ['Planned', 'In progress', 'Shipped'];
const initial = storyItem('story-container', 'Autumn launch', 1, { status: 'In progress' });
const container = storyContainer(
  [
    storyItem('draft', 'Update the release notes', 1, { status: 'Planned' }),
    storyItem('review', 'Gather feedback', 2, { status: 'In progress', priority: 'High' }),
    storyItem('publish', 'Publish the landing page', 3, { status: 'Shipped', priority: 'Normal' }),
  ],
  [
    { key: 'status', label: 'Status', type: 'select', options, required: false },
    {
      key: 'priority',
      label: 'Priority',
      type: 'select',
      options: ['High', 'Normal', 'Low'],
      required: false,
    },
    { key: 'starts', label: 'Start date', type: 'timestamp', options: [], required: false },
  ],
  {
    views: {
      default: 'board',
      hideDocument: false,
      unrenderable: [],
      views: [
        recordStoryView('board', { name: 'Launch board', groupBy: 'status', groupOrder: options }),
        recordStoryView('list', { name: 'All tasks' }),
        recordStoryView('calendar', { name: 'Schedule', dateProperty: 'starts' }),
      ],
    },
  },
);

function Example({ start }: { readonly start: Pane }): ReactNode {
  const [pane, setPane] = useState(start);
  const [open, setOpen] = useState(true);
  const [item, setItem] = useState(initial);
  const [client] = useState(() =>
    createNixClient({
      baseUrl: 'https://nix.example.test',
      tokens: {
        getAccessToken: () => Promise.resolve('story'),
        refreshAccessToken: () => Promise.resolve('story'),
      },
      fetch: () =>
        Promise.resolve(
          Response.json(
            { code: 'unavailable', detail: 'Connect to Core to check changes.' },
            { status: 503 },
          ),
        ),
    }),
  );
  return (
    <MemoryRouter>
      <ApiClientOverrideProvider client={client}>
        <UndoProvider>
          <Button
            onClick={() => {
              setOpen(true);
            }}
          >
            Item settings
          </Button>
          <ItemPanels
            itemId={item.id}
            container={container}
            details={{
              item,
              schema: container.schema,
              loading: false,
              error: null,
              retry: () => undefined,
              write: (changes) => {
                setItem({ ...item, properties: { ...item.properties, ...changes } });
                return Promise.resolve(null);
              },
              setSettings: (changes) => {
                setItem({
                  ...item,
                  settings: {
                    comments: false,
                    suggesting: false,
                    reviewStates: false,
                    fullWidth: false,
                    withholdFromPets: false,
                    ...item.settings,
                    ...changes,
                  },
                });
                return Promise.resolve(null);
              },
            }}
            panelOpen={open}
            panelPane={pane}
            overlayDetails={false}
            onPanelPaneChange={setPane}
            onTogglePanel={() => {
              setOpen(!open);
            }}
            focusThreadId={null}
            historyOpen={false}
            onCloseHistory={() => undefined}
          />
        </UndoProvider>
      </ApiClientOverrideProvider>
    </MemoryRouter>
  );
}

export const ThisItem = (): ReactNode => <Example start="details" />;
export const Fields = (): ReactNode => <Example start="fields" />;
export const Views = (): ReactNode => <Example start="views" />;

export const DarkOverview = { render: ThisItem, globals: { ground: 'dark' } };
