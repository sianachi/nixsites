import { useIsQueryLoading, useFormName, useTriggerAction } from '@openuidev/react-lang';
import { Button, Text, focusRing, Table, cn, type TableColumn } from '@nix/ui';
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';

import type { ContractProps } from './contracts';
import { OpenUiScope } from './scope';

/** The shape of an item id; anything else is never drawn as a source. */
export const ITEM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function array<T>(value: readonly T[] | null | undefined): readonly T[] {
  return Array.isArray(value) ? (value as readonly T[]) : [];
}

/** A link into the block's own workspace, or null: the same rule ItemList follows. A click goes
 * through the normal item route, so Core's access checks decide what opens. */
function useItemPath(id: unknown, workspaceId?: unknown): string | null {
  const scope = useContext(OpenUiScope);
  const workspace = typeof workspaceId === 'string' ? workspaceId : (scope[0] ?? '');
  return typeof id === 'string' && ITEM_ID.test(id) && scope.includes(workspace)
    ? `/w/${workspace}?item=${id}`
    : null;
}

const chip =
  'inline-flex min-h-8 max-w-full items-center rounded-full border border-divider bg-surface px-2.5 text-xs [@media(hover:none)]:min-h-11';

function SourceChip({ id, title }: { readonly id: string; readonly title: string }): ReactNode {
  const path = useItemPath(id);
  if (!ITEM_ID.test(id)) return null;
  // A valid id outside the block's workspaces is named but cannot be followed.
  const name = title.trim() || 'Untitled';
  return path === null ? (
    <span className={chip}>
      <span className="truncate">{name}</span>
    </span>
  ) : (
    <Link
      to={path}
      className={cn(chip, 'underline hover:bg-hover active:scale-[0.98]', focusRing)}
      title={`Open ${name}`}
    >
      <span className="truncate">{name}</span>
    </Link>
  );
}

export function Claim({ text, sources }: ContractProps<'Claim'>): ReactNode {
  const chips = array(sources);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Text as="p" className="whitespace-pre-wrap">
        {text}
      </Text>
      {chips.length > 0 ? (
        <ul aria-label="Sources" className="flex flex-wrap gap-1">
          {chips.map((source, index) => (
            <li key={index} className="min-w-0 empty:hidden">
              <SourceChip id={source.id} title={source.title} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

type Cell = string | number | boolean | null | undefined;

function cellText(value: Cell): string {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '–';
  return typeof value === 'string' ? value : '';
}

/** A rating, or Yes as 1: what a weight multiplies. Text scores nothing. */
const points = (value: Cell): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : value === true ? 1 : 0;

export function DecisionTable({
  caption,
  options,
  criteria,
  cells,
  recommendation,
}: ContractProps<'DecisionTable'>): ReactNode {
  const names = array(options);
  const rows = array(criteria).map((criterion, index) => ({
    label:
      typeof criterion.weight === 'number'
        ? `${criterion.label} (weight ${String(criterion.weight)})`
        : criterion.label,
    weight: criterion.weight,
    cells: array(array(cells)[index]),
    index,
  }));
  const weighted = rows.some((row) => typeof row.weight === 'number');
  const scores = names.map((_, column) =>
    rows.reduce((sum, row) => sum + (row.weight ?? 0) * points(row.cells[column]), 0),
  );
  const all = weighted
    ? [
        ...rows,
        {
          label: 'Weighted score',
          weight: undefined,
          index: rows.length,
          cells: scores.map((score) => Math.round(score * 100) / 100),
        },
      ]
    : rows;
  const columns: TableColumn<(typeof all)[number]>[] = [
    { key: 'criterion', header: 'Criterion', rowHeader: true, cell: (row) => row.label },
    ...names.map((name, column) => ({
      key: String(column),
      header: name === recommendation?.option ? `${name} (recommended)` : name,
      cell: (row: (typeof all)[number]) => cellText(row.cells[column]),
    })),
  ];
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Table
        caption={caption}
        columns={columns}
        rows={all}
        rowKey={(row) => String(row.index)}
        emptyMessage="No criteria."
      />
      {recommendation ? (
        <section
          aria-label="Recommendation"
          className="rounded-md border border-accent bg-surface p-3"
        >
          <Text as="p" variant="h5">
            Recommended: {recommendation.option}
          </Text>
          <Text as="p" className="whitespace-pre-wrap">
            {recommendation.reason}
          </Text>
        </section>
      ) : null}
    </div>
  );
}

function fieldOf(row: unknown, key: string): Cell | readonly Cell[] {
  if (typeof row !== 'object' || row === null) return undefined;
  const record = row as Record<string, unknown>;
  const properties = record.properties;
  const own = record[key];
  const value =
    own !== undefined
      ? own
      : typeof properties === 'object' && properties !== null
        ? (properties as Record<string, unknown>)[key]
        : undefined;
  return Array.isArray(value) ? (value as Cell[]) : (value as Cell);
}

const fieldText = (value: Cell | readonly Cell[]): string =>
  Array.isArray(value) ? value.map(cellText).join(', ') : cellText(value as Cell);

function TitleLink({ row }: { readonly row: Record<string, unknown> }): ReactNode {
  const path = useItemPath(row.id, row.workspaceId);
  const title = fieldText(row.title as Cell) || 'Untitled';
  return path === null ? (
    title
  ) : (
    <Link to={path} className={cn('underline', focusRing)}>
      {title}
    </Link>
  );
}

/** Re-reads happen in the Query this table shows (on open, and through `refresh`), always in the
 * viewer's own session; nothing here keeps rows. */
export function LiveTracker({
  caption,
  columns,
  rows,
  refresh,
}: ContractProps<'LiveTracker'>): ReactNode {
  const trigger = useTriggerAction();
  const formName = useFormName();
  const loading = useIsQueryLoading();
  const [updated, setUpdated] = useState<Date | null>(null);
  const loaded = useRef(false);
  useEffect(() => {
    if (loading) loaded.current = true;
    else if (loaded.current) setUpdated(new Date());
  }, [loading]);
  const data = array<unknown>(rows).map((row, index) => ({ row, index }));
  const cols: TableColumn<(typeof data)[number]>[] = array(columns).map((column, position) => ({
    key: String(position),
    header: column.label,
    rowHeader: position === 0,
    cell: ({ row }) =>
      column.key === 'title' && typeof row === 'object' && row !== null ? (
        <TitleLink row={row as Record<string, unknown>} />
      ) : (
        fieldText(fieldOf(row, column.key))
      ),
  }));
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Text variant="note" tone="muted" role="status">
          {loading
            ? 'Updating…'
            : updated
              ? `Updated ${updated.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
              : ''}
        </Text>
        <Button
          variant="secondary"
          disabled={loading}
          onClick={() => {
            void trigger('Refresh', formName, refresh as Parameters<typeof trigger>[2]);
          }}
        >
          Refresh
        </Button>
      </div>
      <Table
        caption={caption}
        columns={cols}
        rows={data}
        rowKey={(entry) => String(entry.index)}
        emptyMessage="Nothing matches right now."
      />
    </div>
  );
}
