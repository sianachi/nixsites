import { KNOWN_ITEM_TYPES } from '@nix/api-client';
import { Button, Checkbox, Select, Text } from '@nix/ui';
import type { ReactElement } from 'react';

import type { GraphOptions } from '@nix/web-collections/core/container-model';

import { kindLabel } from './graph-selection-bar';

const DEPTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

/**
 * What the graph draws, above the drawing so the effect is seen as it is chosen: how deep, whether
 * items linked from outside show, which kinds, and the pinned layout. Each change is the caller's
 * to save and take back.
 */
export function GraphScopeBar({
  options,
  shown,
  pinned,
  onChange,
  onReset,
}: {
  readonly options: GraphOptions;
  readonly shown: number;
  readonly pinned: number;
  readonly onChange: (patch: Partial<GraphOptions>) => void;
  readonly onReset: () => void;
}): ReactElement {
  const types = options.types ?? [];
  return (
    <div
      role="group"
      aria-label="What the graph shows"
      className="flex flex-wrap items-center gap-3"
    >
      <Select
        aria-label="Depth"
        className="min-w-0 max-w-full"
        value={options.depth == null ? '' : String(options.depth)}
        onChange={(event) => {
          onChange({ depth: event.target.value === '' ? null : Number(event.target.value) });
        }}
      >
        <option value="">Whole subtree</option>
        {DEPTHS.map((depth) => (
          <option key={depth} value={depth}>
            {`${String(depth)} ${depth === 1 ? 'level' : 'levels'}`}
          </option>
        ))}
      </Select>
      <Checkbox
        label="Linked from outside"
        checked={options.includeNeighbours === true}
        onChange={(event) => {
          onChange({ includeNeighbours: event.target.checked ? true : null });
        }}
      />
      <details className="relative">
        <summary className="cursor-default py-1 any-pointer-coarse:min-h-11">
          {types.length === 0 ? 'All kinds' : `${String(types.length)} kinds`}
        </summary>
        <div className="absolute z-10 flex flex-col gap-1 rounded-md border border-divider bg-background p-2">
          {KNOWN_ITEM_TYPES.map((type) => (
            <Checkbox
              key={type}
              label={kindLabel(type)}
              checked={types.includes(type)}
              onChange={(event) => {
                const next = event.target.checked
                  ? [...types, type]
                  : types.filter((entry) => entry !== type);
                onChange({ types: next.length === 0 ? null : next });
              }}
            />
          ))}
        </div>
      </details>
      <Text as="span" variant="caption" tone="muted" role="status">
        {`${String(shown)} ${shown === 1 ? 'item' : 'items'} shown`}
      </Text>
      {pinned > 0 && (
        <>
          <Text as="span" variant="caption" tone="muted">
            {`${String(pinned)} pinned`}
          </Text>
          <Button variant="subtle" onClick={onReset}>
            Reset layout
          </Button>
        </>
      )}
    </div>
  );
}
