import { type ReactNode } from 'react';
import {
  recordStoryView,
  storyContainer,
  storyItem,
} from '@nix/web-collections/core/story-container';
import { SchemaEditor } from './schema-editor';
import { StructureDraftProvider, StructureActions } from './structure-draft';

export default { title: 'Nix/Views/Manage fields', parameters: { layout: 'fullscreen' } };

const status = {
  key: 'status',
  label: 'Status',
  type: 'select',
  options: ['To do', 'Doing', 'Done'],
  required: false,
};
const priority = {
  key: 'priority',
  label: 'Priority',
  type: 'select',
  options: ['High', 'Medium', 'Low'],
  required: false,
};
const owner = { key: 'owner', label: 'Owner', type: 'text', options: [], required: false };
const container = storyContainer(
  [
    storyItem('one', 'Draft launch email', 1, { status: 'To do', priority: 'High', owner: 'Jo' }),
    storyItem('two', 'Review mobile layout', 2, {
      status: 'Doing',
      priority: 'High',
      owner: 'Sam',
    }),
    storyItem('three', 'Publish guide', 3, { status: 'Doing', priority: 'Medium', owner: 'Ada' }),
    storyItem('four', 'Approve copy', 4, { status: 'Done', priority: 'Low', owner: 'Jo' }),
  ],
  [status, priority],
  {
    schema: { declared: [status, priority], properties: [status, priority, owner], inherit: true },
    views: {
      default: 'board',
      hideDocument: false,
      unrenderable: [],
      views: [
        recordStoryView('board', {
          name: 'Launch board',
          groupBy: 'status',
          groupOrder: status.options,
        }),
      ],
    },
  },
);
const close = (): void => undefined;
function Example({ width }: { readonly width: string }): ReactNode {
  return (
    <main
      aria-label="Launch plan fields"
      className={'flex h-dvh min-w-0 max-w-full flex-col bg-background ' + width}
    >
      <StructureDraftProvider container={container}>
        <SchemaEditor open inline container={container} onClose={close} />
        <StructureActions onClose={close} />
      </StructureDraftProvider>
    </main>
  );
}
function checkFit({ canvasElement }: { readonly canvasElement: HTMLElement }): void {
  const panel = canvasElement.querySelector('main');
  if (!panel || panel.scrollWidth > panel.clientWidth)
    throw new Error('The field manager must fit inside the item dialog.');
}
export const Desktop = { render: (): ReactNode => <Example width="w-full" />, play: checkFit };
export const Tablet = { render: (): ReactNode => <Example width="w-3xl" />, play: checkFit };
export const Phone = { render: (): ReactNode => <Example width="w-96" />, play: checkFit };
export const Compact = { render: (): ReactNode => <Example width="w-80" />, play: checkFit };
export const DarkPhone = { ...Phone, globals: { ground: 'dark' } };
