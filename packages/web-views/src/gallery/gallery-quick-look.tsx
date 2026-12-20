import { Button, Dialog, Text, cn } from '@nix/ui';
import { useState, type ReactNode } from 'react';

import {
  readPropertyText,
  type Item,
  type PropertyDefinition,
} from '@nix/web-collections/core/container-model';
import { FileThumbnail } from '@nix/web-collections/thumbnails/index';
import { CardPropertySummary } from '../core/card-property-summary';
import { CARD_SIZE_COVER } from './card-size';
import { CoverPane } from './cover-pane';
import type { Cover } from './gallery-cover';

/** One card large, with its fields. Previous and Next step through `items` in the order shown. */
export function GalleryQuickLook(props: {
  readonly items: readonly Item[];
  readonly itemId: string;
  readonly cover: Cover;
  readonly fields: readonly PropertyDefinition[];
  readonly onStep: (itemId: string) => void;
  readonly onOpen: (itemId: string) => void;
  readonly onClose: () => void;
}): ReactNode {
  const { items, itemId, cover, fields, onStep, onOpen, onClose } = props;
  const index = items.findIndex((item) => item.id === itemId);
  const item = items[index];
  if (item === undefined) return null;
  const previous = items[index - 1];
  const next = items[index + 1];
  const coverValue = cover.kind === 'ready' ? readPropertyText(item, cover.property.key) : '';

  return (
    <Dialog
      open
      title={item.title || 'Untitled'}
      onClose={onClose}
      actions={
        <>
          <Button
            variant="subtle"
            aria-label="Previous card"
            disabled={previous === undefined}
            onClick={() => {
              if (previous !== undefined) onStep(previous.id);
            }}
          >
            Previous
          </Button>
          <Button
            variant="subtle"
            aria-label="Next card"
            disabled={next === undefined}
            onClick={() => {
              if (next !== undefined) onStep(next.id);
            }}
          >
            Next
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
          if (event.target instanceof HTMLElement && event.target.closest('input,select,textarea'))
            return;
          const target =
            event.key === 'ArrowLeft' ? previous : event.key === 'ArrowRight' ? next : undefined;
          if (target === undefined) return;
          event.preventDefault();
          onStep(target.id);
        }}
      >
        <Picture key={item.id} item={item} cover={cover} coverValue={coverValue} />
        <Text
          variant="caption"
          tone="muted"
          as="p"
        >{`${String(index + 1)} of ${String(items.length)}`}</Text>
        <CardPropertySummary item={item} fields={fields} />
      </div>
    </Dialog>
  );
}

function Picture(props: {
  readonly item: Item;
  readonly cover: Cover;
  readonly coverValue: string;
}): ReactNode {
  const { item, cover, coverValue } = props;
  const [failed, setFailed] = useState(false);
  if (item.type === 'file' && !item.hasChildren && coverValue.length === 0)
    return (
      <FileThumbnail
        itemId={item.id}
        fileName={item.title}
        mediaType=""
        version={null}
        hasServerThumbnail={undefined}
        className={cn('w-full', CARD_SIZE_COVER.large)}
        iconSize="lg"
      />
    );
  if (cover.kind !== 'ready') return null;
  return (
    <CoverPane
      src={coverValue}
      label={cover.property.label}
      size="large"
      failed={failed}
      onFailure={() => {
        setFailed(true);
      }}
    />
  );
}
