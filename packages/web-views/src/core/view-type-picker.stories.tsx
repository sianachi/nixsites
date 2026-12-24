import { Button, Text } from '@nix/ui';
import { useState, type ReactNode } from 'react';
import { ViewTypePicker } from './view-type-picker';

export default { title: 'Nix/Creation/Layout picker' };

function Picker(): ReactNode {
  const [choice, setChoice] = useState('');
  return (
    <>
      <ViewTypePicker
        trigger={(trigger) => (
          <Button {...trigger} variant="secondary">
            Add view
          </Button>
        )}
        onChoose={(recipe) => {
          setChoice(recipe.label);
        }}
      />
      <Text role="status">{choice}</Text>
    </>
  );
}

export const Layouts = {
  render: (): ReactNode => <Picker />,
  play: ({ canvasElement }: { canvasElement: HTMLElement }): void => {
    canvasElement.querySelector('button')?.click();
  },
};
export const DarkLayouts = { ...Layouts, globals: { ground: 'dark' } };
