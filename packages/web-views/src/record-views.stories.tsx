import type { ReactNode } from 'react';

import {
  recordStoryView,
  storyContainer,
  storyItem,
} from '@nix/web-collections/core/story-container';
import { RecordViewStory } from './list/record-view-story';
import { PropertiesView } from './properties-view/properties-view';
import { QueryView } from './query/query-view';

export default { title: 'Nix/Views/Records', parameters: { layout: 'padded' } };

export const Properties = {
  render: (): ReactNode => (
    <RecordViewStory>
      <PropertiesView
        container={storyContainer(
          [
            storyItem('a', 'Plan the week', 1, { owner: 'Ada' }),
            storyItem('b', 'Book the venue', 2),
          ],
          [{ key: 'owner', label: 'Owner', type: 'text', options: [], required: false }],
        )}
        view={recordStoryView('properties')}
        onOpen={() => undefined}
      />
    </RecordViewStory>
  ),
};

export const SmartList = {
  render: (): ReactNode => (
    <RecordViewStory>
      <QueryView
        container={storyContainer([], [], { itemId: '44444444-4444-4444-8444-444444444444' })}
        view={recordStoryView('query')}
        onOpen={() => undefined}
      />
    </RecordViewStory>
  ),
};
export const DarkProperties = { ...Properties, globals: { ground: 'dark' } };
export const DarkSmartList = { ...SmartList, globals: { ground: 'dark' } };
