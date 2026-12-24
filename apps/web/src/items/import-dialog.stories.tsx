import { Button } from '@nix/ui';
import { ImportDialog } from '@nix/web-workspaces/import/import-dialog';
import { within } from '@testing-library/dom';
import userEvent from '@testing-library/user-event';
import { useState, type ReactNode } from 'react';
import { WorkspaceStory } from '../pages/workspace-story';

export default { title: 'Nix/Items/Import', parameters: { layout: 'fullscreen' } };

function Example(): ReactNode {
  const [open, setOpen] = useState(true);
  return (
    <WorkspaceStory>
      <Button
        onClick={() => {
          setOpen(true);
        }}
      >
        Import
      </Button>
      <ImportDialog
        open={open}
        parentId={null}
        getAccessToken={() => Promise.resolve(null)}
        onClose={() => {
          setOpen(false);
        }}
        onImported={() => {
          setOpen(false);
        }}
      />
    </WorkspaceStory>
  );
}

export const ChooseSource = { render: (): ReactNode => <Example /> };
export const DarkChooseSource = { ...ChooseSource, globals: { ground: 'dark' } };
export const SupportedFiles = {
  ...ChooseSource,
  play: async ({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Supported files' }));
    await canvas.findByText(/Jupyter notebooks/i);
  },
};
