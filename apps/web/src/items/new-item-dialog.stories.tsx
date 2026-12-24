import { Button, Text } from '@nix/ui';
import { useState, type ReactNode } from 'react';
import { WorkspaceStory } from '../pages/workspace-story';
import { NewItemDialog } from './new-item-dialog';

export default { title: 'Nix/Items/More options', parameters: { layout: 'fullscreen' } };

function Options(): ReactNode {
  const [open, setOpen] = useState(true);
  const [selected, setSelected] = useState('');
  return (
    <WorkspaceStory>
      <Button
        onClick={() => {
          setOpen(true);
        }}
      >
        More options
      </Button>
      <Text role="status">{selected}</Text>
      {open ? (
        <NewItemDialog
          initialTitle=""
          childDestination={{ id: 'launch', name: 'Autumn launch' }}
          insideByDefault
          templates={[]}
          templateStatus="ready"
          onClose={() => {
            setOpen(false);
          }}
          onCreate={(_, title) => {
            setSelected(title);
          }}
          onCreateLink={() => {
            setSelected('Link');
          }}
          onSearchItems={() => Promise.resolve([])}
          onChat={() => {
            setSelected('Chat');
          }}
          onGroupChat={() => {
            setSelected('Group chat');
          }}
          onRequest={(_, prompt) => {
            setSelected(prompt);
          }}
          onUpload={() => {
            setSelected('Upload');
          }}
          onStartStructured={(_, recipe) => {
            setSelected(recipe);
          }}
          onStartTemplate={(_, template) => {
            setSelected(template);
          }}
          onBrowseTemplates={() => {
            setSelected('Templates');
          }}
        />
      ) : null}
    </WorkspaceStory>
  );
}

export const Layouts = { render: (): ReactNode => <Options /> };
export const DarkLayouts = { ...Layouts, globals: { ground: 'dark' } };
