import { Button, ContextMenu, Icon, Text, blueprintFrame, cn, focusRing, useFlash } from '@nix/ui';
import { Eye, ImagePlus } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import {
  readPropertyText,
  type Item,
  type PropertyDefinition,
  type PropertyValue,
} from '@nix/web-collections/core/container-model';
import { useClickSelects } from '@nix/web-collections/core/item-open-click';
import { useOptionalItemSelection } from '@nix/web-collections/core/item-selection-context';
import { SelectCheckbox, quietAction } from '../core/select-checkbox';
import { isDone, listFields } from '../list/list-fields';
import { useCompactCollection } from '@nix/web-foundation/layout/zen-presentation';
import { CardFields } from '../core/card-property-summary';
import { useItemContextActions } from '@nix/web-collections/core/use-item-context-actions';
import { rowGestures } from '@nix/web-collections/core/use-item-selection';
import { FileThumbnail } from '@nix/web-collections/thumbnails/index';
import { CARD_SIZE_COVER, type CardSize } from './card-size';
import { CoverPane } from './cover-pane';
import type { Cover } from './gallery-cover';

interface GalleryCardProps {
  readonly item: Item;
  readonly cover: Cover;
  readonly size: CardSize;
  readonly secondary: readonly string[];
  readonly schema: readonly PropertyDefinition[];
  readonly onOpen: (itemId: string) => void;
  readonly onWrite: (
    itemId: string,
    propertyKey: string,
    value: PropertyValue,
  ) => Promise<string | null>;
  readonly coverFailed: boolean;
  readonly onCoverFailure: () => void;
  readonly onCoverRetry: () => void;
  readonly onPreview: () => void;
  readonly onRequestCover: () => void;
  readonly onDropCover: (file: File) => void;
  readonly position: number;
  readonly setSize: number;
  readonly virtualIndex?: number;
}

export function GalleryCard(props: GalleryCardProps): ReactNode {
  const {
    item,
    cover,
    size,
    secondary,
    schema,
    onOpen,
    onWrite,
    coverFailed,
    onCoverFailure,
    onCoverRetry,
    onPreview,
    onRequestCover,
    onDropCover,
    position,
    setSize,
    virtualIndex,
  } = props;
  const compact = useCompactCollection();
  const clickSelects = useClickSelects();
  const itemActions = useItemContextActions(onOpen, {
    includeSelect: !compact,
  });
  const flash = useFlash(item.updatedAt);
  const [dropping, setDropping] = useState(false);
  const selection = useOptionalItemSelection();
  const isSelected = selection?.selected.has(item.id) === true;
  const isFileCard = item.type === 'file' && !item.hasChildren;
  const done = item.properties.completion === true || isDone(item, listFields(schema));
  const coverValue = cover.kind === 'ready' ? readPropertyText(item, cover.property.key) : '';

  // Each field is a value; an empty one shows its name so it can be filled in from the card.
  // Editing is the cell's own editor in a popover, as in the phone list.
  const fields = secondary.flatMap((key) => {
    const definition = schema.find((entry) => entry.key === key);
    return definition === undefined ? [] : [definition];
  });

  return (
    // `blueprintFrame` composed directly rather than `<Blueprint className="bg-view-card">`: that
    // component's `className` is documented as layout only, with its border, corners and
    // *transparency* being its contract, so passing a fill through it is the restyle the doc
    // forbids. `Card` in packages/ui composes the frame the same way for the same reason.
    //
    // `relative` is load-bearing - it is what the title button's stretched hit area is measured
    // against - and `shadow-sm` is the resting elevation every other card in the product has.
    <ContextMenu
      label={`${item.title || 'Untitled'} actions`}
      // A touch long-press starts a selection; once one exists it opens the card menu as before.
      onLongPress={() => {
        if (selection === null || selection.selected.size > 0) return false;
        selection.toggle(item.id, selection.shown);
        return true;
      }}
      items={() =>
        itemActions(
          item.id,
          item.title,
          compact
            ? []
            : [
                {
                  kind: 'action',
                  label: coverValue.length > 0 ? 'Change cover' : 'Set cover',
                  icon: ImagePlus,
                  onSelect: onRequestCover,
                },
              ],
        )
      }
    >
      {(contextTarget) => (
        <li
          {...contextTarget}
          {...flash}
          // An image dropped on the card becomes its cover: the same result as the corner button.
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes('Files')) return;
            event.preventDefault();
            setDropping(true);
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null))
              setDropping(false);
          }}
          onDrop={(event) => {
            setDropping(false);
            const file = event.dataTransfer.files[0];
            if (file === undefined) return;
            event.preventDefault();
            onDropCover(file);
          }}
          {...(virtualIndex === undefined ? {} : { role: 'listitem' })}
          aria-posinset={position}
          aria-setsize={setSize}
          data-virtual-index={virtualIndex}
          data-item-id={item.id}
          className={cn(
            blueprintFrame,
            'group relative flex min-w-0 flex-col gap-2 bg-view-card p-3 shadow-sm',
            isSelected && 'bg-view-selected outline-2 -outline-offset-2 outline-accent',
            dropping && 'outline-2 -outline-offset-2 outline-dashed outline-accent',
          )}
        >
          {/* The selection box, in the card's corner: drawn on hover or focus until something is
              selected, then on every card. Touch starts a selection with a long press, so the box
              is not the only way in. `z-20` lifts it above the title's stretched hit area. */}
          <SelectCheckbox
            item={item}
            className={cn(
              'absolute left-2 top-2 z-20 rounded-md bg-view-card',
              compact && 'any-pointer-coarse:opacity-100',
            )}
          />
          {/* **The title comes first in the DOM and the picture is moved above it visually.** A screen
          reader reading in source order would otherwise meet "No cover" before it had been told
          which item that was about - the status arriving ahead of its subject. `order-first` puts
          the picture back on top for everyone reading with their eyes. */}
          {/* A real heading, so a card grid can be walked by heading rather than only by tabbing
          through every title in it. A gallery is the view where that matters most - it is a page of
          named things and nothing else - and a `span` styled to look like a heading gives a screen
          reader user no way through it. The control lives inside the heading so both the outline
          and the affordance survive. */}
          <h3 className="min-w-0 pr-[calc(var(--control-lg)*2)]">
            <button
              type="button"
              {...rowGestures(
                selection,
                item.id,
                selection?.shown ?? [],
                () => {
                  onOpen(item.id);
                },
                selection?.openBeside === undefined
                  ? undefined
                  : () => {
                      selection.openBeside?.(item.id);
                    },
                clickSelects,
              )}
              // The card is mostly picture, and in a gallery the picture *is* the affordance - it is
              // why somebody chose this view. A stretched pseudo-element makes the whole card clickable
              // while the accessible tree keeps exactly one control per card; a second click target on
              // the image would be two controls with one name.
              className={cn(
                'w-full text-left after:absolute after:inset-0 after:content-[""]',
                focusRing,
              )}
            >
              <Text variant="h5" as="span" lines={2} tone={done ? 'muted' : 'default'}>
                {item.title || 'Untitled'}
              </Text>
            </button>
          </h3>

          {/* **Always on screen on touch, where nothing hovers** - which was the whole of the
          complaint this answers: "no easy way to put images on grids". With a mouse it waits for
          hover or focus, so it does not compete with the picture and the title. `z-20` clears the title button's
          stretched hit area above it (see the `z-10` note on the fields below, which faces the
          same problem one layer down) and the `bg-view-card` wrapper is what keeps a transparent
          icon button legible sitting on top of an arbitrary photograph. */}
          <div
            className={cn('absolute right-2 top-2 z-20 flex rounded-md bg-view-card', quietAction)}
          >
            <Button
              variant="subtle"
              aria-label={`Preview ${item.title || 'Untitled'}`}
              title="Preview (Space)"
              aria-haspopup="dialog"
              onClick={onPreview}
            >
              <Icon icon={Eye} size="sm" />
            </Button>
            <Button
              variant="subtle"
              aria-label={
                cover.kind === 'ready' && readPropertyText(item, cover.property.key).length > 0
                  ? `Change cover for ${item.title || 'Untitled'}`
                  : `Set cover for ${item.title || 'Untitled'}`
              }
              onClick={onRequestCover}
              aria-haspopup="dialog"
            >
              <Icon icon={ImagePlus} size="sm" />
            </Button>
          </div>

          {/* Nothing at all when no cover was asked for. A grey rectangle here would be a placeholder
          for a picture that was never coming, which reads as a load that never finished. */}
          {/* A file with no cover of its own - none configured, or none set on this card - draws its
          thumbnail, or a glyph for its kind, in the same frame a cover would fill. A configured
          cover that has a value always wins, working or not: it is somebody's explicit choice, and
          a broken one must say so rather than quietly show something else. */}
          {isFileCard && coverValue.length === 0 ? (
            <div className="order-first">
              <FileThumbnail
                itemId={item.id}
                // The title is the file's name for a file item, and it is all a gallery has: it holds no
                // file records, so there is no media type, byte length or version to give. `undefined`
                // is what tells the hook to ask the server, and only for a type that can have one.
                fileName={item.title}
                mediaType=""
                version={null}
                hasServerThumbnail={undefined}
                className={cn('w-full', CARD_SIZE_COVER[size])}
                iconSize="lg"
              />
            </div>
          ) : cover.kind === 'ready' ? (
            <div className="order-first">
              <CoverPane
                src={coverValue}
                label={cover.property.label}
                size={size}
                failed={coverFailed}
                onFailure={onCoverFailure}
                onRetry={onCoverRetry}
              />
            </div>
          ) : null}

          {/* `relative z-10`: the title button's `after:absolute after:inset-0` stretched hit area
              sits on top of the card in DOM order, and without a stacking context of its own this
              layer would swallow every click a field control below it is meant to receive - a tap
              meant for a select or a checkbox opening the item instead. */}
          <CardFields
            item={item}
            fields={fields}
            compact={compact}
            done={done}
            className="relative z-10 -mx-2 flex flex-wrap gap-x-1"
            onWrite={onWrite}
          />
        </li>
      )}
    </ContextMenu>
  );
}
