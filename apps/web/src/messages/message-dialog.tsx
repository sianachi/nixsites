import { Dialog } from '@nix/ui';
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router';

import { announce } from '@nix/web-foundation/a11y/announcer';

import { MessageComposer } from './message-composer';

/** Starts a thread under an item. A thread addressed to a companion opens to show its reply. */
export function MessageDialog({
  workspaceId,
  itemId,
  title,
  onClose,
}: {
  readonly workspaceId: string;
  readonly itemId: string;
  readonly title: string;
  readonly onClose: () => void;
}): ReactNode {
  const navigate = useNavigate();
  return (
    <Dialog open title={`Message about ${title.length > 0 ? title : 'Untitled'}`} onClose={onClose}>
      <MessageComposer
        workspaceId={workspaceId}
        parentId={itemId}
        focusOnMount
        onPosted={(message, addressedPet) => {
          onClose();
          announce('Message sent');
          if (addressedPet) void navigate(`/w/${workspaceId}?item=${message.id}`);
        }}
      />
    </Dialog>
  );
}
