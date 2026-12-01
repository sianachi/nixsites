import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ItemBody } from '../../pages/editor/item-body';

vi.mock('../../messages/message-view', () => ({
  MessageView: ({ itemId }: { itemId: string }) => <p>{`chat view of ${itemId}`}</p>,
}));

const ITEM = '11111111-1111-4111-8111-111111111111';

function body(bodyKind: string): void {
  render(
    <ItemBody
      itemId={ITEM}
      title="Planning"
      bodyKind={bodyKind}
      lockNoun="note"
      lock={{ open: true } as never}
      lockHolderTitle={null}
      onUnlock={() => Promise.resolve(null)}
      loadingView={false}
      showingDocument
      showChildren={false}
      active={null}
      views={[]}
      container={{} as never}
      paneIndex={0}
      proseEditor={<p>prose editor</p>}
      editorHostsControls={false}
      mobileItemControls={null}
      toolsInRow={false}
      onOpen={() => undefined}
    />,
  );
}

describe('the item body switch', () => {
  it('draws a group chat item as the chat view', () => {
    body('chat');
    expect(screen.getByText(`chat view of ${ITEM}`)).toBeTruthy();
    expect(screen.queryByText('prose editor')).toBeNull();
  });

  it('still draws a note as the editor', () => {
    body('note');
    expect(screen.getByText('prose editor')).toBeTruthy();
  });
});
