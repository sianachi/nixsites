import { Button, Icon, Menu, Text } from '@nix/ui';
import { accentPanel } from '@nix/web-views/core/view-colour';
import { ArrowDown, ArrowUp, GripVertical, MoveDiagonal2, Scaling, X } from 'lucide-react';
import {
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { WIDGET_NAMES, type DayWidget, type DayWidgetSize } from './use-my-day-widgets';

interface Resize {
  pointerId: number;
  x: number;
  y: number;
  width: number;
  height: number;
  gridWidth: number;
  unit: number;
  twoColumns: boolean;
  original: DayWidgetSize;
}
export interface WidgetDrop {
  widget: DayWidget;
  edge: 'before' | 'after';
}

export function tallerSize(size: DayWidgetSize, height: number, direction: -1 | 1): DayWidgetSize {
  if (direction === -1 && height <= 64) return size;
  return {
    ...size,
    height: Math.max(64, Math.min(240, Math.round(height / 8) * 8 + direction * 8)),
  };
}

export function DayWidgetFrame({
  widget,
  size,
  first,
  last,
  saving,
  dragging,
  target,
  headingRef,
  onMove,
  onRemove,
  onResize,
  onDrag,
  onTarget,
  onDrop,
  children,
}: {
  readonly widget: DayWidget;
  readonly size: DayWidgetSize;
  readonly first: boolean;
  readonly last: boolean;
  readonly saving: boolean;
  readonly dragging: DayWidget | null;
  readonly target: WidgetDrop | null;
  readonly headingRef: (node: HTMLElement | null) => void;
  readonly onMove: (direction: 'up' | 'down') => void;
  readonly onRemove: () => void;
  readonly onResize: (size: DayWidgetSize) => void;
  readonly onDrag: (widget: DayWidget | null) => void;
  readonly onTarget: (target: WidgetDrop | null) => void;
  readonly onDrop: (target: WidgetDrop) => void;
  readonly children: ReactNode;
}): ReactNode {
  const frame = useRef<HTMLElement>(null);
  const resize = useRef<Resize | null>(null);
  const [preview, setPreview] = useState<DayWidgetSize | null>(null);
  const name = WIDGET_NAMES[widget];
  const displayed = preview ?? size;
  const isTarget = target?.widget === widget;
  const geometry: CSSProperties = {
    viewTransitionName: `my-day-${widget}`,
    height:
      displayed.height === 0 ? undefined : `calc(var(--spacing) * ${String(displayed.height)})`,
  };

  function heightUnits(): number {
    const grid = frame.current?.parentElement;
    const unit = grid ? Number.parseFloat(getComputedStyle(grid).columnGap) / 6 : 0;
    return unit > 0 ? (frame.current?.getBoundingClientRect().height ?? 0) / unit : 64;
  }
  function endResize(): void {
    resize.current = null;
    setPreview(null);
  }
  function atPointer(event: PointerEvent<HTMLButtonElement>, gesture: Resize): DayWidgetSize {
    return {
      columns: gesture.twoColumns
        ? gesture.width + event.clientX - gesture.x > gesture.gridWidth * 0.75
          ? 2
          : 1
        : gesture.original.columns,
      height: Math.max(
        64,
        Math.min(
          240,
          Math.round((gesture.height + event.clientY - gesture.y) / gesture.unit / 8) * 8,
        ),
      ),
    };
  }
  function dragOver(event: DragEvent<HTMLElement>): void {
    if (dragging === null || dragging === widget || saving || resize.current !== null) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const bounds = event.currentTarget.getBoundingClientRect();
    onTarget({ widget, edge: event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after' });
  }

  return (
    <section
      ref={frame}
      aria-labelledby={`day-${widget}`}
      draggable={!saving && preview === null}
      className={`relative flex min-w-0 flex-col ${accentPanel} ${displayed.columns === 2 ? 'xl:col-span-2' : ''} ${dragging === widget ? 'cursor-grabbing opacity-50' : 'cursor-grab'} ${isTarget ? 'ring-1 ring-accent' : ''}`}
      style={geometry} // design-token-exempt: stable transition identity and user-selected dimensions in spacing-token units.
      onDragStart={(event) => {
        if (
          saving ||
          resize.current !== null ||
          (event.target instanceof Element &&
            event.target.closest('button, a, input, select, textarea, [contenteditable]') &&
            !event.target.closest('[data-widget-drag-handle]'))
        ) {
          event.preventDefault();
          return;
        }
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('application/x-nix-day-widget', widget);
        onDrag(widget);
      }}
      onDragOver={dragOver}
      onDrop={(event) => {
        event.preventDefault();
        if (dragging !== null && target?.widget === widget && dragging !== widget) onDrop(target);
        onDrag(null);
        onTarget(null);
      }}
      onDragEnd={() => {
        onDrag(null);
        onTarget(null);
      }}
    >
      {isTarget ? (
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-x-0 h-px bg-accent ${target.edge === 'before' ? '-top-3' : '-bottom-3'}`}
        />
      ) : null}
      <header
        className="mb-4 flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-divider pb-3"
        tabIndex={-1}
        ref={headingRef}
      >
        <div className="flex min-w-0 items-center gap-1">
          <Button
            variant="subtle"
            draggable={!saving}
            data-widget-drag-handle
            aria-label={`Drag ${name} widget`}
            title="Drag to rearrange; use the move buttons with a keyboard"
            disabled={saving}
            className={dragging === widget ? 'cursor-grabbing' : 'cursor-grab'}
          >
            <Icon icon={GripVertical} size="sm" />
          </Button>
          <Text as="h2" variant="h4" id={`day-${widget}`}>
            {name}
          </Text>
        </div>
        <div className="flex items-center gap-1">
          <Button
            variant="subtle"
            aria-label={`Move ${name} up`}
            title="Move up"
            disabled={saving || first}
            onClick={() => {
              onMove('up');
            }}
          >
            <Icon icon={ArrowUp} size="sm" />
          </Button>
          <Button
            variant="subtle"
            aria-label={`Move ${name} down`}
            title="Move down"
            disabled={saving || last}
            onClick={() => {
              onMove('down');
            }}
          >
            <Icon icon={ArrowDown} size="sm" />
          </Button>
          <Menu
            label={`Size of ${name}`}
            items={[
              {
                kind: 'action',
                label: 'Standard width',
                onSelect: () => {
                  onResize({ ...size, columns: 1 });
                },
              },
              {
                kind: 'action',
                label: 'Full width',
                onSelect: () => {
                  onResize({ ...size, columns: 2 });
                },
              },
              {
                kind: 'action',
                label: 'Taller',
                onSelect: () => {
                  onResize(tallerSize(size, heightUnits(), 1));
                },
              },
              {
                kind: 'action',
                label: 'Shorter',
                onSelect: () => {
                  onResize(tallerSize(size, heightUnits(), -1));
                },
              },
              {
                kind: 'action',
                label: 'Natural height',
                onSelect: () => {
                  onResize({ ...size, height: 0 });
                },
              },
            ]}
          >
            {(trigger) => (
              <Button
                {...trigger}
                variant="subtle"
                aria-label={`Resize ${name} widget`}
                title="Widget size"
                disabled={saving}
              >
                <Icon icon={Scaling} size="sm" />
              </Button>
            )}
          </Menu>
          <Button
            variant="subtle"
            aria-label={`Remove ${name} widget`}
            title="Remove widget"
            disabled={saving}
            onClick={onRemove}
          >
            <Icon icon={X} size="sm" />
          </Button>
        </div>
      </header>
      <div
        className={`min-h-0 min-w-0 flex-1 ${displayed.height === 0 ? '' : 'overflow-auto overscroll-contain'}`}
      >
        {children}
      </div>
      <div className="mt-2 flex shrink-0 justify-end">
        <Button
          variant="subtle"
          aria-label={`Drag to resize ${name}`}
          title="Drag to resize; arrow keys adjust size; Home restores the default"
          disabled={saving}
          className="touch-none! cursor-nwse-resize"
          onPointerDown={(event) => {
            if (event.button !== 0 || !event.isPrimary || saving) return;
            const element = frame.current;
            const grid = element?.parentElement;
            if (!element || !grid) return;
            const bounds = element.getBoundingClientRect();
            const unit = Number.parseFloat(getComputedStyle(grid).columnGap) / 6;
            if (!(unit > 0)) return;
            event.preventDefault();
            event.currentTarget.focus();
            event.currentTarget.setPointerCapture(event.pointerId);
            resize.current = {
              pointerId: event.pointerId,
              x: event.clientX,
              y: event.clientY,
              width: bounds.width,
              height: bounds.height,
              gridWidth: grid.getBoundingClientRect().width,
              unit,
              twoColumns: getComputedStyle(grid).gridTemplateColumns.split(' ').length > 1,
              original: size,
            };
            setPreview(size);
          }}
          onPointerMove={(event) => {
            const gesture = resize.current;
            if (gesture?.pointerId !== event.pointerId) return;
            if (event.buttons === 0) {
              endResize();
              return;
            }
            setPreview(atPointer(event, gesture));
          }}
          onPointerUp={(event) => {
            const gesture = resize.current;
            if (gesture?.pointerId !== event.pointerId) return;
            const moved =
              Math.abs(event.clientX - gesture.x) + Math.abs(event.clientY - gesture.y) > 4;
            const next = atPointer(event, gesture);
            endResize();
            if (event.currentTarget.hasPointerCapture(event.pointerId))
              event.currentTarget.releasePointerCapture(event.pointerId);
            if (moved) onResize(next);
          }}
          onPointerCancel={endResize}
          onLostPointerCapture={endResize}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              endResize();
              return;
            }
            let next: DayWidgetSize;
            if (event.key === 'ArrowLeft') next = { ...size, columns: 1 };
            else if (event.key === 'ArrowRight') next = { ...size, columns: 2 };
            else if (event.key === 'ArrowUp') next = tallerSize(size, heightUnits(), -1);
            else if (event.key === 'ArrowDown') next = tallerSize(size, heightUnits(), 1);
            else if (event.key === 'Home') next = { columns: 1, height: 0 };
            else return;
            event.preventDefault();
            onResize(next);
          }}
        >
          <Icon icon={MoveDiagonal2} size="sm" />
        </Button>
      </div>
    </section>
  );
}
