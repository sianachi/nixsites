import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import {
  recordStoryView,
  storyContainer,
  storyItem,
} from '@nix/web-collections/core/story-container';
import { StructureActions, StructureDraftProvider } from './structure-draft';
import { ViewEditor } from './view-editor';

export default { title: 'Nix/Views/Manage saved views', parameters: { layout: 'padded' } };

const container = storyContainer(
  [
    storyItem('one', 'Book the venue', 1, { status: 'Done', due: '2026-10-02' }),
    storyItem('two', 'Confirm speakers', 2, { status: 'In progress', due: '2026-10-08' }),
    storyItem('three', 'Send invitations', 3, { status: 'Planned', due: '2026-10-12' }),
  ],
  [
    {
      key: 'status',
      label: 'Status',
      type: 'select',
      options: ['Planned', 'In progress', 'Done'],
      required: false,
    },
    { key: 'due', label: 'Due date', type: 'date', options: [], required: false },
  ],
  {
    views: {
      default: 'board',
      hideDocument: false,
      unrenderable: [],
      views: [
        recordStoryView('board', { name: 'Event planning', groupBy: 'status', columns: ['due'] }),
        recordStoryView('list', { name: 'All tasks', columns: ['status', 'due'] }),
        recordStoryView('calendar', { name: 'Deadlines', dateProperty: 'due' }),
      ],
    },
  },
);
const noop = (): void => undefined;

function Settings({ width }: { readonly width: string }): ReactNode {
  return (
    <MemoryRouter>
      <div className={'flex h-dvh w-full flex-col gap-4 ' + width}>
        <StructureDraftProvider container={container}>
          <ViewEditor container={container} open inline onClose={noop} />
          <StructureActions onClose={noop} />
        </StructureDraftProvider>
      </div>
    </MemoryRouter>
  );
}

export const Desktop = { render: (): ReactNode => <Settings width="max-w-5xl" /> };
export const Tablet = { render: (): ReactNode => <Settings width="max-w-xl" /> };
export const Phone = { render: (): ReactNode => <Settings width="max-w-sm" /> };
