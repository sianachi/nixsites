import { Icon } from '@nix/ui';
import { GripVertical } from 'lucide-react';
import type { DragEvent, ReactNode } from 'react';

/** Pointer-only handle; the visible arrow buttons are the keyboard and touch path. */
export function Grip({
  label,
  onDragStart,
  onDragEnd,
}: {
  readonly label: string;
  readonly onDragStart: () => void;
  readonly onDragEnd: () => void;
}): ReactNode {
  return (
    <span
      role="img"
      aria-label={label}
      title="Drag to reorder"
      draggable
      className="inline-flex size-8 shrink-0 cursor-grab items-center justify-center rounded-md text-muted active:cursor-grabbing any-pointer-coarse:size-11"
      onDragStart={(event: DragEvent) => {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', label);
        onDragStart();
      }}
      onDragEnd={onDragEnd}
    >
      <Icon icon={GripVertical} size="sm" />
    </span>
  );
}
