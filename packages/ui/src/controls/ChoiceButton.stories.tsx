import { FolderOpen, Files } from 'lucide-react';
import type { ReactNode } from 'react';

import { Icon } from '../primitives/Icon';
import { ChoiceButton } from './ChoiceButton';

export default { title: 'Controls/Choice button', component: ChoiceButton };

export const Choices = {
  render: (): ReactNode => (
    <div className="grid w-80 max-w-full gap-2">
      <ChoiceButton
        label="Choose files"
        detail="Create editable notes and keep the originals attached."
        illustration={<Icon icon={Files} size="lg" />}
      />
      <ChoiceButton
        label="Choose a folder"
        detail="Keep the folders and attachments together."
        illustration={<Icon icon={FolderOpen} size="lg" />}
      />
      <ChoiceButton
        disabled
        label="Reading files"
        detail="Checking your selection."
        illustration={<Icon icon={Files} size="lg" />}
      />
    </div>
  ),
};
export const Dark = { ...Choices, globals: { ground: 'dark' } };
