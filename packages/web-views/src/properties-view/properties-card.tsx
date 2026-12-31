import { checkUndo } from '../core/property-undo';
import { Button, Text, cn, focusRing, useUndo } from '@nix/ui';
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import type { Item, PropertyDefinition } from '@nix/web-collections/core/container-model';
import { PropertyPanel } from '@nix/web-collections/properties/property-panel';
import { SelectCheckbox } from '../core/select-checkbox';

const isComputed = (p: PropertyDefinition): boolean => p.type === 'formula' || p.type === 'rollup';

export function isEmptyValue(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (typeof value === 'string' && value.trim() === '') ||
    (Array.isArray(value) && value.length === 0)
  );
}

export interface PropertiesCardProps {
  readonly item: Item;
  /** Editable properties of the schema, the title excluded by the panel. */
  readonly properties: readonly PropertyDefinition[];
  readonly selected: boolean;
  readonly locked: boolean;
  readonly hideEmpty: boolean;
  readonly grid: boolean;
  readonly onOpen: (id: string) => void;
  readonly setProperties: (id: string, changes: Record<string, unknown>) => Promise<string | null>;
}

/** One item: title, how filled in it is, and its fields; each edit goes on the undo history. */
export function PropertiesCard(props: PropertiesCardProps): ReactNode {
  const { item, properties, selected, locked, hideEmpty, grid, onOpen, setProperties } = props;
  const titleId = useId();
  const undo = useUndo();
  const ref = useRef<HTMLLIElement>(null);
  const focusKey = useRef<string | null>(null);
  // Fields brought back by a chip or edited here stay, so clearing one does not pull it from under the cursor.
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());

  useLayoutEffect(() => {
    const key = focusKey.current;
    if (key === null) return;
    focusKey.current = null;
    const field = [
      ...(ref.current?.querySelectorAll<HTMLElement>('[data-property-key]') ?? []),
    ].find((element) => element.dataset.propertyKey === key);
    field
      ?.querySelector<HTMLElement>(
        'input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled])',
      )
      ?.focus();
  }, [kept]);

  const fillable = properties.filter((p) => p.key !== 'title' && !isComputed(p));
  const filled = fillable.filter((p) => !isEmptyValue(item.properties[p.key])).length;
  const hidden = hideEmpty
    ? fillable.filter((p) => isEmptyValue(item.properties[p.key]) && !kept.has(p.key))
    : [];
  const shown = properties.filter((p) => !hidden.includes(p));

  const keep = (key: string): void => {
    setKept((current) => new Set(current).add(key));
  };

  const change = async (changes: Record<string, unknown>): Promise<string | null> => {
    const reason = await setProperties(item.id, changes);
    if (reason !== null) return reason;
    const keys = Object.keys(changes);
    keys.forEach(keep);
    const before = Object.fromEntries(
      keys.map((key): [string, unknown] => [key, item.properties[key] ?? null]),
    );
    const names = keys.map((key) => properties.find((p) => p.key === key)?.label ?? key).join(', ');
    undo.push(`Changed ${names} on ${item.title === '' ? 'Untitled' : item.title}`, async () => {
      checkUndo(await setProperties(item.id, before));
    });
    return null;
  };

  return (
    <li
      ref={ref}
      className={cn(
        'group flex flex-col gap-3 rounded-md border border-divider bg-view-card p-3 shadow-sm',
        selected && 'bg-view-selected outline-2 -outline-offset-2 outline-accent',
      )}
    >
      <div className="flex items-start gap-2">
        <SelectCheckbox item={item} />
        <button
          type="button"
          onClick={() => {
            onOpen(item.id);
          }}
          className={`w-fit text-left hover:underline pointer-coarse:min-h-(--control-lg) ${focusRing}`}
        >
          <Text variant="h6" as="span" id={titleId}>
            {item.title === '' ? 'Untitled' : item.title}
          </Text>
        </button>
      </div>
      {fillable.length > 0 ? (
        <div className="flex items-center gap-2">
          <Text variant="note" tone="muted">
            {`${String(filled)} of ${String(fillable.length)} filled`}
          </Text>
          <span aria-hidden className="h-1 w-20 overflow-hidden rounded-full bg-divider">
            <span
              className="block h-full bg-accent"
              style={{ width: `${String((filled / fillable.length) * 100)}%` }} // design-token-exempt: a progress bar's fill is a runtime ratio, not a design-scale value.
            />
          </span>
        </div>
      ) : null}
      {shown.length > 0 ? (
        <PropertyPanel
          itemTitleId={titleId}
          item={item}
          properties={shown}
          onChange={change}
          disabled={locked}
          reserveStatus
          className={grid ? 'sm:grid sm:grid-cols-2 sm:[&>h2]:col-span-full' : undefined}
        />
      ) : null}
      {hidden.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {hidden.map((p) => (
            <Button
              key={p.key}
              variant="subtle"
              disabled={locked}
              onClick={() => {
                focusKey.current = p.key;
                keep(p.key);
              }}
            >
              {`+ ${p.label}`}
            </Button>
          ))}
        </div>
      ) : null}
    </li>
  );
}
