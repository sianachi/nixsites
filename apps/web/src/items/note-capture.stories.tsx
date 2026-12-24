import { Button, Text } from '@nix/ui';
import { useWorkspaceTree } from '@nix/web-collections/items/use-workspace-tree';
import { within } from '@testing-library/dom';
import userEvent from '@testing-library/user-event';
import { useState, type ReactNode } from 'react';
import { WorkspaceStory } from '../pages/workspace-story';
import { NoteCapture } from './note-capture';

export default { title: 'Nix/Items/Quick note' };

function CaptureExample(): ReactNode {
  const tree = useWorkspaceTree();
  const [open, setOpen] = useState(true);
  const [result, setResult] = useState('');
  return (
    <>
      <Button
        onClick={() => {
          setOpen(true);
        }}
      >
        New note
      </Button>
      <Text as="p" variant="body" role="status">
        {result}
      </Text>
      <NoteCapture
        open={open}
        tree={{ ...tree, create: () => Promise.resolve({ id: 'example', refusal: null }) }}
        onClose={() => {
          setOpen(false);
        }}
        onCreated={(_, title) => {
          setResult(title);
        }}
        onOpenStructured={(title, _, recipe) => {
          setResult(title || (recipe ?? 'More options'));
          setOpen(false);
        }}
      />
    </>
  );
}

export const QuickNote = {
  render: (): ReactNode => (
    <WorkspaceStory>
      <CaptureExample />
    </WorkspaceStory>
  ),
};
export const Formats = {
  ...QuickNote,
  play: async ({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> => {
    await userEvent.click(
      await within(canvasElement).findByRole('button', { name: 'New note, choose format' }),
    );
  },
};
export const DarkQuickNote = { ...QuickNote, globals: { ground: 'dark' } };
export const DarkFormats = { ...Formats, globals: { ground: 'dark' } };
