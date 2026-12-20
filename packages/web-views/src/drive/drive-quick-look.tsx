import { Button, Dialog, Text } from '@nix/ui';
import type { ReactNode } from 'react';

import type { Item } from '@nix/web-collections/core/container-model';
import { DriveFileThumbnail } from './drive-file-thumbnail';
import { rowFacts } from './drive-rows';
import type { DriveFileInfo } from './use-drive-file-info';

/** One file large, with its facts. Previous and Next step through `files` in the order shown. */
export function DriveQuickLook(props: {
  readonly files: readonly Item[];
  readonly itemId: string;
  readonly fileInfo: ReadonlyMap<string, DriveFileInfo>;
  readonly onStep: (itemId: string) => void;
  readonly onOpen: (itemId: string) => void;
  readonly onDownload: (item: Item) => void;
  readonly onClose: () => void;
}): ReactNode {
  const { files, itemId, fileInfo, onStep, onOpen, onDownload, onClose } = props;
  const index = files.findIndex((item) => item.id === itemId);
  const item = files[index];
  if (item === undefined) return null;
  const previous = files[index - 1];
  const next = files[index + 1];
  const info = fileInfo.get(item.id);

  return (
    <Dialog
      open
      title={item.title || 'Untitled'}
      onClose={onClose}
      actions={
        <>
          <Button
            variant="subtle"
            aria-label="Previous file"
            disabled={previous === undefined}
            onClick={() => {
              if (previous !== undefined) onStep(previous.id);
            }}
          >
            Previous
          </Button>
          <Button
            variant="subtle"
            aria-label="Next file"
            disabled={next === undefined}
            onClick={() => {
              if (next !== undefined) onStep(next.id);
            }}
          >
            Next
          </Button>
          <Button
            variant="secondary"
            onClick={() => {
              onDownload(item);
            }}
          >
            Download
          </Button>
          <Button
            onClick={() => {
              onClose();
              onOpen(item.id);
            }}
          >
            Open
          </Button>
        </>
      }
    >
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- only listens for arrows bubbling from the dialog's own controls */}
      <div
        className="flex flex-col gap-3"
        onKeyDown={(event) => {
          if (event.altKey || event.ctrlKey || event.metaKey) return;
          const target =
            event.key === 'ArrowLeft' ? previous : event.key === 'ArrowRight' ? next : undefined;
          if (target === undefined) return;
          event.preventDefault();
          onStep(target.id);
        }}
      >
        <DriveFileThumbnail
          key={item.id}
          item={item}
          info={info}
          className="aspect-video w-full"
          iconSize="lg"
        />
        <Text variant="body" as="p">
          {rowFacts(item, info, 0)}
        </Text>
        <Text
          variant="caption"
          tone="muted"
          as="p"
        >{`${String(index + 1)} of ${String(files.length)}`}</Text>
      </div>
    </Dialog>
  );
}
