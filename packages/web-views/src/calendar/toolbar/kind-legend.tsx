import { Select, Text, cn, focusRing } from '@nix/ui';
import type { ReactNode } from 'react';

import { viewColour } from '../../core/view-colour';
import type { PropertyDefinition } from '@nix/web-collections/core/container-model';
import { NO_KIND } from '../model/kind-colors';

export interface LegendKind {
  readonly value: string;
  readonly count: number;
}

interface KindLegendProps {
  readonly properties: readonly PropertyDefinition[];
  readonly colourBy: string | null;
  readonly onColourBy: (key: string | null) => void;
  readonly kinds: readonly LegendKind[];
  readonly hidden: ReadonlySet<string>;
  readonly onToggle: (value: string) => void;
}

/** "Colour by" and, once a property is chosen, one chip per kind that counts and hides it. */
export function KindLegend(props: KindLegendProps): ReactNode {
  const { properties, colourBy, onColourBy, kinds, hidden, onToggle } = props;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <label className="flex items-center gap-1.5">
        <Text variant="caption" as="span" tone="muted">
          Colour by
        </Text>
        <Select
          className="w-auto"
          value={colourBy ?? ''}
          onChange={(event) => {
            onColourBy(event.target.value === '' ? null : event.target.value);
          }}
        >
          <option value="">Nothing</option>
          {properties.map((property) => (
            <option key={property.key} value={property.key}>
              {property.label}
            </option>
          ))}
        </Select>
      </label>

      {colourBy === null
        ? null
        : kinds.map((kind, index) => {
            const shown = !hidden.has(kind.value);
            const name = kind.value === NO_KIND ? 'No value' : kind.value;
            return (
              <button
                key={kind.value}
                type="button"
                aria-pressed={shown}
                aria-label={`${name}, ${String(kind.count)} ${kind.count === 1 ? 'item' : 'items'}`}
                title={`${shown ? 'Hide' : 'Show'} ${name}`}
                onClick={() => {
                  onToggle(kind.value);
                }}
                className={cn(
                  focusRing,
                  'flex items-center gap-1.5 rounded-full border border-divider px-2.5 py-0.5 text-sm',
                  'hover:bg-foreground/7 active:scale-95 pointer-coarse:min-h-(--control-lg)',
                  shown ? '' : 'line-through opacity-50',
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'size-2.5 rounded-full',
                    viewColour(kind.value === NO_KIND ? -1 : index).dot,
                  )}
                />
                {name}
                <span className="text-muted">{kind.count}</span>
              </button>
            );
          })}
    </div>
  );
}
