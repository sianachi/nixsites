import { KNOWN_ITEM_TYPES } from '@nix/api-client';
import { Button, Checkbox, Field, Select, Text } from '@nix/ui';
import type { ReactNode } from 'react';

import type { GraphOptions } from '@nix/web-collections/core/container-model';
import type { ViewConfigurationEditorProps } from '@nix/web-views/core/view-kinds';

import { kindLabel } from './graph-selection-bar';

const DEPTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

const EMPTY: GraphOptions = {};

/** What a graph view draws: how deep, whether it shows its neighbours, which kinds, and its pins. */
export function GraphOptionsEditor({ view, onChange }: ViewConfigurationEditorProps): ReactNode {
  const options = view.graph ?? EMPTY;
  const types = options.types ?? [];
  const pinned = options.positions?.length ?? 0;
  const change = (patch: Partial<GraphOptions>): void => {
    onChange({ ...view, graph: { ...options, ...patch } });
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Field label="Depth">
        {(control) => (
          <Select
            {...control}
            value={options.depth === null ? '' : String(options.depth)}
            onChange={(event) => {
              change({ depth: event.target.value === '' ? null : Number(event.target.value) });
            }}
          >
            <option value="">Whole subtree</option>
            {DEPTHS.map((depth) => (
              <option key={depth} value={depth}>
                {`${String(depth)} ${depth === 1 ? 'level' : 'levels'}`}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Checkbox
        label="Show linked items from outside"
        checked={options.includeNeighbours === true}
        onChange={(event) => {
          change({ includeNeighbours: event.target.checked ? true : null });
        }}
      />
      <details className="flex flex-col gap-2">
        <summary className="cursor-default py-1">
          {types.length === 0 ? 'All kinds of item' : `${String(types.length)} kinds of item`}
        </summary>
        <div className="flex flex-col gap-1 pt-1">
          {KNOWN_ITEM_TYPES.map((type) => (
            <Checkbox
              key={type}
              label={kindLabel(type)}
              checked={types.includes(type)}
              onChange={(event) => {
                const next = event.target.checked
                  ? [...types, type]
                  : types.filter((entry) => entry !== type);
                change({ types: next.length === 0 ? null : next });
              }}
            />
          ))}
        </div>
      </details>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="subtle"
          disabled={pinned === 0}
          onClick={() => {
            change({ positions: null });
          }}
        >
          Reset layout
        </Button>
        <Text variant="note" tone="muted">
          {pinned === 0
            ? 'Drag an item to keep it where you put it.'
            : `${String(pinned)} ${pinned === 1 ? 'item is' : 'items are'} pinned.`}
        </Text>
      </div>
    </div>
  );
}
