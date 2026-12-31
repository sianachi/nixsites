import { lazy, Suspense, type ReactNode } from 'react';

import { ExportDialog } from '@nix/web-platform/export/export-dialog';
import { MobileItemMove } from '../../items/mobile-item-move';
import { LockDialog } from '../../locks/lock-dialog';
import { MessageDialog } from '../../messages/message-dialog';
import type { useItemLock } from '../../locks/use-item-lock';
import type { ShellContext } from '../../shell/shell-context';

// Loaded when opened, as in the shell; defined here because features may not import the shell for a value.
const ImportDialog = lazy(async () => ({
  default: (await import('@nix/web-workspaces/import/import-dialog')).ImportDialog,
}));

export type ItemDialogName = 'move' | 'export' | 'lock' | 'import' | 'message';

interface ItemDialogsProps {
  readonly open: ItemDialogName | null;
  readonly onClose: () => void;
  readonly tree: ShellContext['tree'];
  readonly itemId: string;
  readonly workspaceId: string | null;
  readonly title: string;
  readonly lockNoun: string;
  readonly lock: ReturnType<typeof useItemLock>;
  readonly getAccessToken: () => Promise<string | null>;
}

/** The item's modal dialogs, mounted only while open so a closed one keeps no half-chosen state. */
export function ItemDialogs({
  open,
  onClose,
  tree,
  itemId,
  workspaceId,
  title,
  lockNoun,
  lock,
  getAccessToken,
}: ItemDialogsProps): ReactNode {
  return (
    <>
      {open === 'move' ? (
        <MobileItemMove
          itemId={itemId}
          tree={tree}
          onClose={() => {
            onClose();
          }}
        />
      ) : null}
      {open === 'export' ? (
        <ExportDialog
          open
          itemId={itemId}
          // Straight from the tree node, which already carries it - the scope picker is hidden for
          // an item with nothing inside rather than offering a question with one real answer.
          workspaceId={workspaceId}
          itemType={tree.find(itemId)?.type}
          hasChildren={tree.find(itemId)?.hasChildren ?? false}
          onClose={() => {
            onClose();
          }}
        />
      ) : null}

      {open === 'message' && workspaceId !== null ? (
        <MessageDialog workspaceId={workspaceId} itemId={itemId} title={title} onClose={onClose} />
      ) : null}

      {open === 'lock' && lock.open ? (
        <LockDialog
          title={title}
          noun={lockNoun}
          locked={lock.selfLocked}
          onClose={() => {
            onClose();
          }}
          onSetLock={lock.setLock}
          onRemoveLock={lock.removeLock}
          onRelock={lock.relock}
        />
      ) : null}

      {open === 'import' ? (
        <Suspense fallback={null}>
          <ImportDialog
            open
            parentId={itemId}
            getAccessToken={getAccessToken}
            onClose={() => {
              onClose();
            }}
            onImported={(rootItemId) => {
              // Revealed rather than navigated to: the person is mid-import in a dialog that still
              // has the report to show, so the tree opens to the result without yanking the page.
              void tree.reveal(rootItemId);
            }}
          />
        </Suspense>
      ) : null}
    </>
  );
}
