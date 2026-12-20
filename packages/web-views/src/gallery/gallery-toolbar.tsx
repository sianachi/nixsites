import { Segmented, Select, Text } from '@nix/ui';
import type { ReactNode } from 'react';

import type { PropertyDefinition } from '@nix/web-collections/core/container-model';
import { CARD_SIZES, type CardSize } from './card-size';

const SIZE_LABELS: Record<CardSize, string> = { small: 'Small', medium: 'Medium', large: 'Large' };

/** Card size, group by and the count line, in the view itself so the grid never needs the editor. */
export function GalleryToolbar(props: {
  readonly size: CardSize;
  /** Null when the view is not a saved one, so there is nowhere to keep a choice. */
  readonly onSize: ((size: CardSize) => void) | null;
  readonly groupable: readonly PropertyDefinition[];
  readonly groupBy: string;
  readonly onGroup: (key: string) => void;
  readonly shown: number;
  readonly selected: number;
}): ReactNode {
  const { size, onSize, groupable, groupBy, onGroup, shown, selected } = props;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      {onSize === null ? null : (
        <Segmented
          label="Card size"
          options={CARD_SIZES.map((value) => ({ value, label: SIZE_LABELS[value] }))}
          value={size}
          onChange={onSize}
        />
      )}
      {onSize === null || groupable.length === 0 ? null : (
        <Select
          aria-label="Group by"
          value={groupBy}
          onChange={(event) => {
            onGroup(event.target.value);
          }}
        >
          <option value="">Group: none</option>
          {groupable.map((property) => (
            <option key={property.key} value={property.key}>
              {property.label}
            </option>
          ))}
        </Select>
      )}
      <Text variant="caption" tone="muted" as="p" className="ml-auto">
        {`${String(shown)} ${shown === 1 ? 'card' : 'cards'}`}
        {selected > 0 ? ` · ${String(selected)} selected` : ''}
        {' · Arrow keys move, Space previews'}
      </Text>
    </div>
  );
}
