import { Button, Field, Icon, Input, Select, Text } from '@nix/ui';
import type { PropertyDefinition, Item } from '@nix/web-collections/core/container-model';
import { ChevronDown, ChevronUp, Plus, Undo2, X } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import type { useStructureDraft } from './structure-draft';

type Migrations = ReturnType<typeof useStructureDraft>['migrations'];

interface Choice {
  readonly id: number;
  readonly from: string | null;
  readonly label: string;
  readonly removed?: boolean;
  /** An option's stable row id, null to clear, undefined until a destination is picked. */
  readonly target?: number | null | undefined;
}

/** Rebuild identities after reopening a draft. A merge has one destination and several sources. */
function choicesFor(
  field: PropertyDefinition,
  before: PropertyDefinition,
  migrations: Migrations,
): Choice[] {
  const edits = migrations.filter((m) => m.key === field.key);
  const remaining = new Set(before.options);
  const choices: Choice[] = field.options.map((label, id) => {
    const renamed = edits.find((m) => m.to === label && remaining.has(m.from) && m.from !== m.to);
    const from =
      remaining.has(label) && !edits.some((m) => m.from === label)
        ? label
        : (renamed?.from ?? null);
    if (from !== null) remaining.delete(from);
    return { id, from, label };
  });
  for (const from of remaining) {
    const to = edits.find((m) => m.from === from)?.to;
    const target =
      to === null ? null : to === from ? undefined : choices.find((c) => c.label === to)?.id;
    choices.push({ id: choices.length, from, label: from, removed: true, target });
  }
  return choices;
}

function countUses(items: readonly Item[], key: string): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const value = item.properties[key];
    for (const entry of Array.isArray(value) ? new Set<unknown>(value) : [value]) {
      if (typeof entry === 'string') counts.set(entry, (counts.get(entry) ?? 0) + 1);
    }
  }
  return counts;
}

export function SchemaChoices({
  field,
  before,
  migrations,
  childrenItems,
  truncated,
  onChange,
}: {
  readonly field: PropertyDefinition;
  readonly before: PropertyDefinition;
  readonly migrations: Migrations;
  readonly childrenItems: readonly Item[];
  readonly truncated: boolean;
  readonly onChange: (options: string[], edits: Migrations) => void;
}): ReactNode {
  // A temporary duplicate label while typing must not swap the identities of two choices.
  const [draft, setDraft] = useState(() => ({
    options: field.options,
    rows: choicesFor(field, before, migrations),
  }));
  if (draft.options !== field.options)
    setDraft({ options: field.options, rows: choicesFor(field, before, migrations) });
  const { rows } = draft;
  const live = rows.filter((row) => !row.removed);
  const counts = countUses(childrenItems, field.key);
  const region = useRef<HTMLDivElement>(null);
  function change(next: Choice[], focus?: number): void {
    const active = next.filter((c) => !c.removed);
    const options = active.map((c) => c.label);
    const edits = next.flatMap((c) => {
      if (c.from === null) return [];
      // A self-map for a missing choice is deliberately unresolved. Never infer a clear.
      const to = c.removed
        ? c.target === null
          ? null
          : (active.find((o) => o.id === c.target)?.label ?? c.from)
        : c.label;
      return c.from === to && !c.removed ? [] : [{ key: field.key, from: c.from, to }];
    });
    setDraft({ options, rows: next });
    onChange(options, edits);
    if (focus !== undefined)
      queueMicrotask(() =>
        region.current
          ?.querySelector<HTMLElement>('[data-choice="' + String(focus) + '"]')
          ?.focus(),
      );
  }
  function edit(row: Choice, patch: Partial<Choice>, focus = false): void {
    change(
      rows.map((c) => (c.id === row.id ? { ...c, ...patch } : c)),
      focus ? row.id : undefined,
    );
  }
  function move(row: Choice, other: Choice | undefined): void {
    if (other)
      change(
        rows.map((c) => (c === row ? other : c === other ? row : c)),
        row.id,
      );
  }
  return (
    <div ref={region} className="flex min-w-0 flex-col gap-2">
      <Text variant="bodySmall" as="h3">
        Choices
      </Text>
      <Text variant="note" tone="muted">
        {truncated ? 'Counts cover loaded items only.' : 'Counts cover direct items.'} Reordering
        choices keeps custom board column orders.
      </Text>
      {rows.map((row) => {
        const position = live.indexOf(row);
        const name = row.label || (row.from ?? 'choice');
        const count = row.from === null ? 0 : (counts.get(row.from) ?? 0);
        return row.removed ? (
          <div key={row.id} className="flex min-w-0 items-end gap-2">
            <Field
              className="min-w-0 flex-1"
              label={'Move items from “' + (row.from ?? name) + '”'}
            >
              {(control) => (
                <Select
                  {...control}
                  data-choice={row.id}
                  value={
                    row.target === null
                      ? 'clear'
                      : String(live.find((c) => c.id === row.target)?.id ?? '')
                  }
                  onChange={(event) => {
                    const selected = event.target.value;
                    edit(row, {
                      target:
                        selected === ''
                          ? undefined
                          : selected === 'clear'
                            ? null
                            : Number(selected),
                    });
                  }}
                >
                  <option value="">Choose a replacement</option>
                  {live.map((choice) => (
                    <option key={choice.id} value={String(choice.id)}>
                      {choice.label}
                    </option>
                  ))}
                  {!field.required ? <option value="clear">Clear this value</option> : null}
                </Select>
              )}
            </Field>
            <Button
              variant="icon"
              aria-label={'Restore choice ' + name}
              title="Restore choice"
              onClick={() => {
                edit(row, { removed: false, target: undefined }, true);
              }}
            >
              <Icon icon={Undo2} size="sm" />
            </Button>
          </div>
        ) : (
          <div key={row.id} className="flex min-w-0 items-center gap-1">
            <Input
              data-choice={row.id}
              className="min-w-0 flex-1"
              aria-label={'Choice ' + String(position + 1)}
              value={row.label}
              onChange={(event) => {
                edit(row, { label: event.target.value });
              }}
            />
            <Text variant="note" tone="muted" className="px-1">
              {count}
            </Text>
            <Button
              variant="subtle"
              aria-label={'Move ' + name + ' earlier'}
              title="Move choice earlier"
              disabled={position === 0}
              onClick={() => {
                move(row, live[position - 1]);
              }}
            >
              <Icon icon={ChevronUp} size="sm" />
            </Button>
            <Button
              variant="subtle"
              aria-label={'Move ' + name + ' later'}
              title="Move choice later"
              disabled={position === live.length - 1}
              onClick={() => {
                move(row, live[position + 1]);
              }}
            >
              <Icon icon={ChevronDown} size="sm" />
            </Button>
            <Button
              variant="subtle"
              aria-label={'Remove choice ' + name}
              title="Remove choice"
              onClick={() => {
                if (row.from !== null) edit(row, { removed: true }, true);
                else
                  change(
                    rows
                      .filter((c) => c !== row)
                      .map((c) => (c.target === row.id ? { ...c, target: undefined } : c)),
                    live[position + 1]?.id ?? live[position - 1]?.id ?? -1,
                  );
              }}
            >
              <Icon icon={X} size="sm" />
            </Button>
          </div>
        );
      })}
      <Button
        data-choice={-1}
        variant="ghost"
        className="self-start"
        onClick={() => {
          const id = rows.reduce((m, c) => Math.max(m, c.id + 1), 0);
          change([...rows, { id, from: null, label: '' }], id);
        }}
      >
        <Icon icon={Plus} size="sm" /> Add choice
      </Button>
    </div>
  );
}
