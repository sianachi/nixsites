import type { ReactNode } from 'react';

import { useWorkspaceTree, type TreeItem } from '@nix/web-collections/items/use-workspace-tree';
import { Homebase } from './homebase';
import { HomebaseContinuation } from './homebase-continuation';
import { STORY_WORKSPACE, WorkspaceStory } from './workspace-story';

export default { title: 'Nix/Homebase', parameters: { layout: 'fullscreen' } };

const noop = (): void => undefined;

function Start(): ReactNode {
  const tree = useWorkspaceTree();
  return <Homebase tree={tree} onOpenStructured={noop} onImport={noop} />;
}

export const FirstVisit = {
  render: (): ReactNode => (
    <WorkspaceStory>
      <Start />
    </WorkspaceStory>
  ),
};

const note: TreeItem = {
  id: 'draft',
  title: 'Review the launch checklist with the editorial team',
  type: 'note',
  parentId: null,
  hasChildren: false,
  lifecycleState: 'active',
  seq: 1,
};

export const NarrowContinue = {
  render: (): ReactNode => (
    <WorkspaceStory>
      <div className="@container mx-auto max-w-sm p-4">
        <HomebaseContinuation
          tree={{ find: () => note, isLocked: () => false }}
          hidden={new Set()}
          recent={{ workspaceId: STORY_WORKSPACE, itemId: note.id, title: note.title }}
          onOpen={noop}
        />
      </div>
    </WorkspaceStory>
  ),
};
export const DarkFirstVisit = { ...FirstVisit, globals: { ground: 'dark' } };
