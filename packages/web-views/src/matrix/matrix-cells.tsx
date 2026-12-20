import { Text } from '@nix/ui';
import type { ReactNode } from 'react';

import type { Item, PropertyDefinition } from '@nix/web-collections/core/container-model';
import type { AxisGroup } from '@nix/web-collections/core/view-axis';
import { sumOf } from './matrix-load';

/** A row's or column's load: its item count, the summed field when there is one, and its share. */
export function LoadLine({
  items,
  total,
  field,
}: {
  readonly items: readonly Item[];
  readonly total: number;
  readonly field: PropertyDefinition | null;
}): ReactNode {
  const share = total === 0 ? 0 : Math.round((100 * items.length) / total);
  return (
    <span className="mt-1 flex flex-col gap-1">
      <Text as="span" variant="caption" tone="muted">
        {`${String(items.length)} ${items.length === 1 ? 'item' : 'items'}${
          field === null ? '' : ` · ${String(sumOf(items, field))} ${field.label.toLowerCase()}`
        }`}
      </Text>
      <span aria-hidden="true" className="block h-1 rounded-full bg-divider">
        <span
          className="block h-1 rounded-full bg-accent"
          style={{ width: `${String(share)}%` }} // design-token-exempt: a progress bar's fill is a runtime ratio, not a design-scale value.
        />
      </span>
    </span>
  );
}

export function ColumnHeader({
  column,
  total,
  field,
}: {
  readonly column: AxisGroup;
  readonly total: number;
  readonly field: PropertyDefinition | null;
}): ReactNode {
  return (
    <th scope="col" className="border border-divider p-3 text-left align-bottom">
      <Text as="span" variant="h6">
        {column.label}
      </Text>
      <LoadLine items={column.items} total={total} field={field} />
    </th>
  );
}

export function CellCards({
  items,
  label,
  render,
}: {
  readonly items: readonly Item[];
  readonly label: string;
  readonly render: (item: Item) => ReactNode;
}): ReactNode {
  if (items.length === 0) {
    return (
      <Text as="p" variant="caption" tone="muted">
        Empty.
      </Text>
    );
  }
  return (
    <ul aria-label={`${label} cards`} className="flex flex-col gap-2">
      {items.map(render)}
    </ul>
  );
}
