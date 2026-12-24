import { Button, Field, Icon, Segmented, Select, Text, cn } from '@nix/ui';
import { ArrowRight, ChevronDown, ChevronUp, Maximize2, Minimize2 } from 'lucide-react';
import { useId, useRef, useState, type ReactNode } from 'react';

import type { View } from '@nix/web-collections/core/container-model';
import {
  isComputedType,
  propertyTypeLabel,
  rollupAggregateLabel,
} from '@nix/web-collections/core/property-types';
import { useBackDismiss } from '@nix/web-foundation/layout/use-back-dismiss';
import {
  compareFields,
  display,
  fieldReferences,
  fieldSummary,
  type Comparison,
  type FieldImpactProps,
} from './field-impact-model';
import { canReplaceViewField, repairViewField, viewDependencies } from './view-dependencies';

function References({
  props,
  fieldKey,
  view,
}: {
  readonly props: FieldImpactProps;
  readonly fieldKey: string;
  readonly view: View;
}): ReactNode {
  const { structure, field, properties } = props;
  const uses = viewDependencies(view, fieldKey);
  if (!uses.length) return null;
  const incompatible = !field || !canReplaceViewField(view, fieldKey, field);
  const options = properties.filter(
    (p) => p.key && p.key !== fieldKey && canReplaceViewField(view, fieldKey, p),
  );
  const canRemove = canReplaceViewField(view, fieldKey, null);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Text variant="bodySmall">
        {view.name} · {uses.join(', ')}
      </Text>
      {incompatible && structure ? (
        options.length || canRemove ? (
          <Field label={'Replace field in ' + view.name}>
            {(control) => (
              <Select
                {...control}
                value=""
                disabled={structure.saving}
                onChange={(event) => {
                  const selected = event.target.value;
                  const replacement = options.find((p) => p.key === selected) ?? null;
                  if (!replacement && selected !== ':remove') return;
                  structure.setViews((current) =>
                    current.map((entry) =>
                      entry.id === view.id ? repairViewField(entry, fieldKey, replacement) : entry,
                    ),
                  );
                }}
              >
                <option value="">Choose a replacement</option>
                {options.map((p) => (
                  <option key={p.key} value={p.key}>
                    {p.label}
                  </option>
                ))}
                {canRemove ? (
                  <option value=":remove">Remove references from this view</option>
                ) : null}
              </Select>
            )}
          </Field>
        ) : (
          <Text variant="note">
            Keep this field or add a compatible replacement for {view.name}.
          </Text>
        )
      ) : null}
    </div>
  );
}

function Column({
  name,
  items,
  caption,
}: {
  readonly name: string;
  readonly items: readonly Comparison[];
  readonly caption: string;
}): ReactNode {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Text variant="note" tone="muted">
        {caption}
      </Text>
      <div className="flex flex-col gap-2 rounded-md border border-divider bg-background p-3">
        <div className="flex items-baseline justify-between gap-1">
          <Text variant="h5" as="span">
            {name}
          </Text>
          <Text variant="note" tone="muted">
            {items.length}
          </Text>
        </div>
        {items.slice(0, 3).map((r) => (
          <div className="border-t border-divider pt-1" key={r.id}>
            <Text variant="note">{r.title}</Text>
          </div>
        ))}
        {items.length > 3 ? (
          <Text variant="note" tone="muted">
            {items.length - 3} more
          </Text>
        ) : null}
      </div>
    </div>
  );
}

/** Show just a changed column, with all its direct cards on each side of a merge. */
function BoardChange({
  view,
  rows,
}: {
  readonly view: View;
  readonly rows: readonly Comparison[];
}): ReactNode {
  const direct = rows.filter((row) => row.depth === 1);
  const first = direct.find((row) => row.changed);
  if (!first) return null;
  return (
    <div>
      <Text variant="h5" as="h4">
        {view.name} · column preview
      </Text>
      <div className="mt-1 grid min-w-0 grid-cols-[1fr_auto_1fr] items-start gap-2">
        <Column
          caption="Before"
          name={first.before}
          items={direct.filter((r) => r.before === first.before)}
        />
        <div className="mt-7">
          <Icon icon={ArrowRight} size="sm" />
        </div>
        <Column
          caption="After"
          name={first.empty ? 'Unset' : first.after}
          items={direct.filter((r) => r.after === first.after)}
        />
      </div>
    </div>
  );
}

function Values({
  rows,
  showAll,
}: {
  readonly rows: readonly Comparison[];
  readonly showAll: boolean;
}): ReactNode {
  const nested = rows.filter((r) => r.depth > 1).length;
  return (
    <div>
      <div className="flex flex-wrap justify-between gap-1">
        <Text variant="h5" as="h4">
          {showAll ? 'Previewed items' : 'Affected items'}
        </Text>
        {nested ? (
          <Text variant="note" tone="muted">
            {nested} nested
          </Text>
        ) : null}
      </div>
      <ul className="divide-y divide-divider">
        {rows.map((r) => (
          <li key={r.id} className="grid min-w-0 grid-cols-2 items-start gap-2 py-2">
            <div>
              <Text variant="bodySmall">{r.title}</Text>
              {r.location ? (
                <Text variant="note" tone="muted">
                  {r.location}
                </Text>
              ) : null}
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              {r.changed ? (
                <>
                  <Text variant="note" tone="muted">
                    {r.before}
                  </Text>
                  <span className="sr-only">changes to</span>
                  <Icon icon={ArrowRight} size="sm" />
                </>
              ) : null}
              <Text variant="bodySmall" tone={r.changed ? 'accent' : 'default'}>
                {r.after}
              </Text>
            </div>
            {r.issues.map((issue) => (
              <Text key={issue} variant="note" className="col-span-full">
                {issue}
              </Text>
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Details({
  props,
  rows,
  summary,
}: {
  readonly props: FieldImpactProps;
  readonly rows: readonly Comparison[];
  readonly summary: string;
}): ReactNode {
  const { field, original, container, properties, structure, inherit } = props;
  const fieldKey = original?.key ?? field?.key ?? '';
  const [mode, setMode] = useState<'affected' | 'all'>('affected');
  const impact = structure?.impact;
  const refs = fieldReferences(properties, fieldKey);
  const views = (structure?.views ?? container.views?.views ?? []).filter(
    (v) => viewDependencies(v, fieldKey).length > 0,
  );
  const board = views.find((v) => v.kind === 'board' && v.groupBy === fieldKey);
  const affected = rows.filter(
    (r) => r.changed || r.issues.length || (field?.required && !original?.required && r.empty),
  );
  const showAll = mode === 'all' || !affected.length;
  const sample = impact
    ? impact.truncated
    : container.truncated ||
      container.status === 'partial' ||
      container.children.length > rows.length;
  const hidden = !field && original;
  const fill = structure?.fills?.[fieldKey];
  const migrations = structure?.migrations.filter((m) => m.key === fieldKey) ?? [];
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-1">
        <Text as="h3" variant="h5">
          Impact preview
        </Text>
        {affected.length && rows.length > affected.length ? (
          <Segmented
            label="Preview scope"
            options={[
              { label: 'Changes', value: 'affected' },
              { label: 'All ' + String(rows.length), value: 'all' },
            ]}
            value={mode}
            onChange={setMode}
          />
        ) : null}
      </div>
      <div className="flex flex-col gap-1">
        <Text variant="h4" as="p" role="status">
          {summary}
        </Text>
        {container.locked ||
        container.status === 'error' ||
        container.status === 'loading' ? null : (
          <Text variant="note" tone="muted">
            {sample ? 'Partial preview. ' : null}
            {impact ? 'Includes accessible items in scope.' : 'Showing loaded direct items only.'}
          </Text>
        )}
        {original && field && field.label !== original.label ? (
          <Text variant="bodySmall">
            “{original.label}” becomes “{field.label || 'Untitled'}”. The field key stays the same.
          </Text>
        ) : null}
        {original && field && field.type !== original.type ? (
          <Text variant="bodySmall">
            {propertyTypeLabel(original.type)} changes to {propertyTypeLabel(field.type)}.
          </Text>
        ) : null}
        {migrations.map(({ from, to }) => (
          <Text key={from} variant="bodySmall">
            {to === null
              ? 'Clear “' + from + '”.'
              : from === to
                ? 'Choose where to move “' + from + '”.'
                : 'Move “' + from + '” to “' + to + '”.'}
          </Text>
        ))}
        {hidden && isComputedType(hidden.type) ? (
          <Text variant="bodySmall">
            This calculation will disappear. Its source values stay in place.
          </Text>
        ) : hidden ? (
          <Text variant="bodySmall">
            Removing the definition keeps stored values. Restoring the same field key makes them
            visible again.
          </Text>
        ) : null}
        {inherit !== container.schema?.inherit && container.schema ? (
          <Text variant="bodySmall">
            {inherit
              ? 'Resume inheriting fields from above.'
              : 'Stop inheriting all fields from above.'}
          </Text>
        ) : null}
        {field?.required && fill != null ? (
          <Text variant="note">
            Fill missing values with “{display(fill)}”. Existing values stay in place.
          </Text>
        ) : field?.required && !original?.required ? (
          <Text variant="note">
            Existing blanks stay empty. Once set, this value cannot be cleared.
          </Text>
        ) : null}
        {field?.type === 'rollup' ? (
          <Text variant="note">
            {rollupAggregateLabel(field.aggregate ?? 'count')} ·{' '}
            {field.source
              ? (properties.find((p) => p.key === field.source)?.label ?? field.source)
              : 'Child items'}
            .{' '}
            {impact
              ? 'Estimates use only the children in this preview.'
              : 'Current totals come from the loaded items.'}
          </Text>
        ) : null}
        {field?.type === 'formula' ? (
          <Text variant="note">
            Calculated from previewed values.{' '}
            {impact ? 'Rollups use only children in the sample.' : null}
          </Text>
        ) : null}
        {impact?.issues
          .filter((issue) => !rows.some((r) => r.issues.includes(issue)))
          .map((issue) => (
            <Text key={issue} variant="bodySmall">
              {issue}
            </Text>
          ))}
      </div>
      {refs.length || views.length ? (
        <div className="flex flex-col gap-3 border-t border-divider pt-3">
          <Text variant="h5" as="h4">
            Used by
          </Text>
          {refs.map((ref) => (
            <Text variant="bodySmall" key={ref}>
              {ref}
            </Text>
          ))}
          {views.map((view) => (
            <References key={view.id} fieldKey={fieldKey} view={view} props={props} />
          ))}
        </div>
      ) : null}
      {board &&
      field?.type === 'select' &&
      original?.type === 'select' &&
      !board.filters.length &&
      !impact?.issues.length ? (
        <BoardChange rows={rows} view={board} />
      ) : null}
      {rows.length ? <Values rows={showAll ? rows : affected} showAll={showAll} /> : null}
    </>
  );
}

/** One scrollable preview. Narrow panes attach its disclosure to the bottom of the editor. */
export function FieldImpact(props: FieldImpactProps): ReactNode {
  const [sheet, setSheet] = useState<'peek' | 'half' | 'full'>('peek');
  const toggle = useRef<HTMLButtonElement>(null);
  const content = useId();
  const rows = compareFields(props);
  const summary = fieldSummary(props, rows);
  const open = sheet !== 'peek';
  function collapse(): void {
    setSheet('peek');
    toggle.current?.focus({ preventScroll: true });
  }
  useBackDismiss(open, collapse);
  return (
    <section
      aria-label="Field impact"
      className={cn(
        'flex min-h-0 min-w-0 flex-col border-t border-divider bg-surface @2xl/fields:col-start-2 @2xl/fields:row-start-1 @4xl/fields:col-start-3',
        open
          ? 'absolute inset-x-0 bottom-0 z-10 rounded-t-lg shadow-md'
          : 'col-start-1 row-start-2',
        sheet === 'full' ? 'h-full' : sheet === 'half' ? 'h-1/2' : '',
        '@2xl/fields:static @2xl/fields:z-auto @2xl/fields:h-auto @2xl/fields:rounded-none @2xl/fields:border-l @2xl/fields:border-t-0 @2xl/fields:shadow-none',
      )}
      onBlur={(event) => {
        if (open && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
          setSheet('peek');
      }}
      onKeyDownCapture={(event) => {
        if (open && event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault();
          event.stopPropagation();
          collapse();
        }
      }}
    >
      <div className="flex shrink-0 items-center gap-1 px-2 py-1 @2xl/fields:hidden">
        <Button
          variant="ghost"
          ref={toggle}
          aria-label={open ? 'Back to editing' : summary}
          aria-expanded={open}
          aria-controls={content}
          className="h-auto min-h-(--control-lg) min-w-0 flex-1 justify-between text-left any-pointer-coarse:h-auto"
          onClick={() => {
            if (open) collapse();
            else setSheet('half');
          }}
        >
          <Text variant="bodySmall" as="span" role="status">
            {open ? 'Back to editing' : summary}
          </Text>
          <Icon icon={open ? ChevronDown : ChevronUp} size="sm" />
        </Button>
        {open ? (
          <Button
            variant="icon"
            title={sheet === 'half' ? 'Expand impact preview' : 'Shrink impact preview'}
            aria-label={sheet === 'half' ? 'Expand impact preview' : 'Shrink impact preview'}
            onClick={() => {
              setSheet(sheet === 'full' ? 'half' : 'full');
            }}
          >
            <Icon icon={sheet === 'half' ? Maximize2 : Minimize2} size="sm" />
          </Button>
        ) : null}
      </div>
      <div
        id={content}
        className={cn(
          'min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-3 @2xl/fields:flex',
          open ? 'flex' : 'hidden',
        )}
      >
        <Details key={props.original?.key ?? 'new'} props={props} rows={rows} summary={summary} />
      </div>
    </section>
  );
}
