import { useState, type ReactNode } from 'react';
import { Text } from '@nix/ui';
import type { PropertyDefinition, View } from '@nix/web-collections/core/container-model';
import {
  storyContainer,
  storyItem,
  recordStoryView,
} from '@nix/web-collections/core/story-container';
import { FieldImpact } from './field-impact';

export default { title: 'Nix/Settings/Field impact' };

const status: PropertyDefinition = {
  key: 'status',
  label: 'Status',
  type: 'select',
  required: false,
  options: ['To do', 'Doing', 'Done'],
};
const priority: PropertyDefinition = {
  ...status,
  key: 'priority',
  label: 'Priority',
  options: ['High', 'Low'],
};
const board = recordStoryView('board', { name: 'Launch board', groupBy: 'status' });
const container = storyContainer(
  [
    storyItem('intro', 'Record demo', 1, { status: 'Doing' }),
    storyItem('publish', 'Publish guide', 2, { status: 'Doing' }),
    storyItem('review', 'Check edits', 3, { status: 'To do' }),
  ],
  [status, priority],
);

function Example({
  remove = false,
  phone = false,
}: {
  readonly remove?: boolean;
  readonly phone?: boolean;
}): ReactNode {
  const [views, setViews] = useState<readonly View[]>([board]);
  const field = remove ? null : { ...status, options: ['To do', 'In progress', 'Done'] };
  return (
    <main className={phone ? '@container/fields w-80 max-w-full' : '@container/fields max-w-3xl'}>
      <div className="relative grid h-128 grid-rows-[minmax(0,1fr)_auto] @2xl/fields:grid-cols-[1fr_2fr] @2xl/fields:grid-rows-1">
        <div className="flex flex-col gap-2 p-4">
          <Text variant="h4" as="h2">
            Status
          </Text>
          <Text variant="bodySmall">
            {remove ? 'Remove this field' : 'Rename Doing to In progress'}
          </Text>
        </div>
        <FieldImpact
          container={container}
          original={status}
          field={field}
          properties={field ? [field, priority] : [priority]}
          inherit
          structure={{
            views,
            setViews,
            migrations: remove ? [] : [{ key: 'status', from: 'Doing', to: 'In progress' }],
            impact: null,
            saving: false,
            checking: false,
          }}
        />
      </div>
    </main>
  );
}
export const Rename = { render: (): ReactNode => <Example /> };
export const Replace = { render: (): ReactNode => <Example remove /> };
export const Phone = {
  render: (): ReactNode => <Example phone />,
  play: ({ canvasElement }: { canvasElement: HTMLElement }): void => {
    const button = canvasElement.querySelector<HTMLButtonElement>('button[aria-expanded]');
    if (!button) throw new Error('The impact preview needs a disclosure.');
    button.click();
  },
};
export const DarkPhone = { ...Phone, globals: { ground: 'dark' } };
