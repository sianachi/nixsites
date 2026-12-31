import { Icon, Text, cn, focusRing } from '@nix/ui';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react';

import { CalendarEntryMenu } from '../calendar/calendar-entry-menu';
import { SelectCheckbox } from '../core/select-checkbox';
import { useVirtualWindow } from '@nix/web-collections/core/use-virtual-window';
import { virtualSpacers } from '@nix/web-collections/core/virtual-window';
import { Bar, Milestone } from './timeline-bars';
import type { AsideContext, Placed } from './timeline-model';
import { titleOf } from './timeline-model';
import type { RowGroup } from './timeline-fields';
import { daysBetween } from './timeline-move';
import { RescheduleToggle } from './timeline-reschedule';
import type { TimelineColumn, TimelineWindow } from './timeline-scale';

const VIRTUALIZATION_THRESHOLD = 100;
const ESTIMATED_TIMELINE_ROW_HEIGHT = 45;

/**
 * The sticky label column's width.
 *
 * Narrower below the `sm` breakpoint: twelve rem of a 375px screen is more than half of it, which
 * leaves about five day columns and a gantt nobody can read.
 */
const LABEL_COLUMN = 'sticky left-0 z-10 min-w-[8rem] sm:min-w-[12rem]';

interface ColumnHeadingProps {
  readonly column: TimelineColumn;
  readonly isToday: boolean;
}

function ColumnHeading({ column, isToday }: ColumnHeadingProps): ReactNode {
  return (
    <th
      scope="col"
      // The whole date, spelt out, so somebody moving through the row with a screen reader always
      // knows which day they are on rather than hearing a bare "17".
      aria-label={column.name}
      aria-current={isToday ? 'date' : undefined}
      className={cn(
        'min-w-(--control-md) border-b border-divider p-1 text-center',
        isToday ? 'bg-accent/18' : '',
      )}
    >
      <Text variant="kicker" as="span" tone={isToday ? 'default' : 'muted'}>
        {column.label}
      </Text>
    </th>
  );
}

interface TimelineRowProps {
  readonly placed: Placed;

  /** How many columns the axis has, for the spanning cells either side of the bar. */
  readonly columns: number;
  readonly aside: AsideContext;
  readonly virtualIndex?: number;
}

function TimelineRow({ placed, columns, aside, virtualIndex }: TimelineRowProps): ReactNode {
  const { item, placement } = placed;

  // Every branch that reaches here is a span or a milestone; the other three are lists, not rows.
  if (placement.kind !== 'span' && placement.kind !== 'milestone') {
    return null;
  }

  const first = placement.kind === 'span' ? placement.first : placement.column;
  const last = placement.kind === 'span' ? placement.last : placement.column;

  return (
    <CalendarEntryMenu
      itemId={item.id}
      title={titleOf(item)}
      onOpen={aside.onOpen}
      onReschedule={aside.setRescheduling}
    >
      {(contextTarget) => (
        <tr
          {...contextTarget}
          className="group align-middle"
          data-timeline-item={item.id}
          data-virtual-index={virtualIndex}
          aria-rowindex={virtualIndex === undefined ? undefined : virtualIndex + 2}
        >
          <th
            scope="row"
            className={cn(
              LABEL_COLUMN,
              'border-b border-divider bg-view-row p-1 text-left font-normal',
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <SelectCheckbox item={item} />
              <Text variant="bodySmall" as="span" className="min-w-0 flex-1 truncate">
                {titleOf(item)}
              </Text>

              <RescheduleToggle item={item} aside={aside} />
            </div>
          </th>

          {/* One spanning cell rather than a run of empty ones. At the month scale a four-day bar would
          otherwise emit twenty-seven `td`s of nothing, per row - the largest allocation in this
          view and the only part of it that grows with rows times columns.

          The zero guard is load-bearing rather than defensive: `colSpan={0}` does not mean "span
          nothing" in HTML, it means "span to the end of the column group", so a bar starting in the
          first column would silently swallow the whole row. */}
          {first === 0 ? null : <td colSpan={first} className="border-b border-divider p-0" />}

          <td colSpan={last - first + 1} className="border-b border-divider p-1">
            {placement.kind === 'milestone' ? (
              <Milestone placed={placed} aside={aside} onOpen={aside.onOpen} />
            ) : (
              <Bar
                placed={placed}
                aside={aside}
                onOpen={aside.onOpen}
                continuesBefore={placement.continuesBefore}
                continuesAfter={placement.continuesAfter}
              />
            )}
          </td>

          {columns - last - 1 === 0 ? null : (
            <td colSpan={columns - last - 1} className="border-b border-divider p-0" />
          )}
        </tr>
      )}
    </CalendarEntryMenu>
  );
}

interface TimelineTableProps {
  readonly name: string;
  readonly axis: TimelineWindow;
  readonly rows: readonly Placed[];
  readonly todayText: string;
  readonly aside: AsideContext;
  /** Keep the destination mounted until its open button receives focus. */
  readonly jumpId?: string | undefined;

  /**
   * Rows under collapsible headers. Grouped rows are never virtualized (shortcut: a grouped
   * timeline of several hundred rows draws them all, upgrade by windowing the flattened rows).
   */
  readonly grouping?: {
    readonly groups: readonly RowGroup[];
    readonly collapsed: readonly string[];
    readonly toggle: (key: string) => void;
  };

  /** The unscheduled item whose day is being picked on the axis, or null. */
  readonly placing?: Placed | null;
}

export function TimelineTable(props: TimelineTableProps): ReactNode {
  const { rows } = props;
  const wrapper = useRef<HTMLDivElement>(null);
  return (
    <div ref={wrapper} className="relative">
      {rows.length <= VIRTUALIZATION_THRESHOLD || props.grouping !== undefined ? (
        <TimelineTableContent {...props} indexes={rows.map((_entry, index) => index)} />
      ) : (
        <VirtualTimelineTable {...props} />
      )}
      <TodayLine wrapper={wrapper} axis={props.axis} todayText={props.todayText} />
    </div>
  );
}

/** A line down the rows at today, placed from the measured header cell so it follows any width. */
function TodayLine({
  wrapper,
  axis,
  todayText,
}: {
  readonly wrapper: RefObject<HTMLDivElement | null>;
  readonly axis: TimelineWindow;
  readonly todayText: string;
}): ReactNode {
  const line = useRef<HTMLDivElement>(null);
  const column = axis.columns.find((c) => c.fromText <= todayText && todayText <= c.toText);

  useLayoutEffect(() => {
    const root = wrapper.current;
    const mark = line.current;
    const heading = root?.querySelector('th[aria-current="date"]');
    if (root === null || mark === null) return;
    if (!(heading instanceof HTMLElement) || column === undefined) {
      mark.hidden = true;
      return;
    }
    const measure = (): void => {
      const span = daysBetween(column.fromText, column.toText) + 1;
      const within = (daysBetween(column.fromText, todayText) + 0.5) / span;
      mark.hidden = false;
      mark.style.left = `${String(heading.offsetLeft + heading.offsetWidth * within)}px`;
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const watcher = new ResizeObserver(measure);
    watcher.observe(root);
    return () => {
      watcher.disconnect();
    };
  }, [wrapper, column, todayText]);

  return (
    <div
      ref={line}
      aria-hidden="true"
      data-today-line=""
      className="pointer-events-none absolute inset-y-0 z-5 w-px bg-accent"
    />
  );
}

function GroupHeader({
  group,
  columns,
  open,
  toggle,
}: {
  readonly group: RowGroup;
  readonly columns: number;
  readonly open: boolean;
  readonly toggle: (key: string) => void;
}): ReactNode {
  const count = `${String(group.rows.length)} ${group.rows.length === 1 ? 'item' : 'items'}`;
  const done = group.done === null ? '' : `, ${String(group.done)} done`;
  return (
    <tr>
      <td colSpan={columns + 1} className="border-b border-divider bg-view-header p-0">
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${group.label}, ${count}${done.slice(0)}`}
          onClick={() => {
            toggle(group.key);
          }}
          className={cn(
            'sticky left-0 flex min-h-(--control-md) items-center gap-1 px-2 text-left any-pointer-coarse:min-h-(--control-lg)',
            focusRing,
          )}
        >
          <Icon icon={open ? ChevronDown : ChevronRight} size="sm" />
          <Text variant="bodySmall" as="span" className="font-medium">
            {group.label}
          </Text>
          <Text variant="caption" as="span" tone="muted">
            {`${count}${done}`}
          </Text>
        </button>
      </td>
    </tr>
  );
}

/** The row under the axis where the day for an unscheduled item is picked. */
function PlaceRow({
  axis,
  placed,
  aside,
}: {
  readonly axis: TimelineWindow;
  readonly placed: Placed;
  readonly aside: AsideContext;
}): ReactNode {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    first.current?.focus();
  }, []);
  return (
    <tr
      onKeyDown={(event) => {
        if (event.key === 'Escape') aside.setPlacing(null);
      }}
    >
      <th
        scope="row"
        className={cn(
          LABEL_COLUMN,
          'border-b border-divider bg-view-row p-1 text-left font-normal',
        )}
      >
        <Text variant="caption" tone="muted">
          {`Pick a day for "${titleOf(placed.item)}". Escape cancels.`}
        </Text>
      </th>
      {axis.columns.map((column, index) => (
        <td key={column.fromText} className="border-b border-divider p-0">
          <button
            ref={index === 0 ? first : undefined}
            type="button"
            aria-label={`Schedule on ${column.name}`}
            onClick={() => {
              aside.setPlacing(null);
              aside.schedule(placed, column.fromText);
            }}
            className={cn(
              'h-full min-h-(--control-md) w-full rounded-sm text-accent-text hover:bg-accent/18 any-pointer-coarse:min-h-(--control-lg)',
              focusRing,
            )}
          >
            +
          </button>
        </td>
      ))}
    </tr>
  );
}

function VirtualTimelineTable(props: TimelineTableProps): ReactNode {
  const { rows } = props;
  const rootRef = useRef<HTMLTableElement>(null);
  // Stable identity keeps the virtualizer's measurement subscriptions intact between renders.
  const keys = useMemo(() => rows.map((entry) => entry.item.id), [rows]);
  const windowed = useVirtualWindow({
    keys,
    rootRef,
    estimate: ESTIMATED_TIMELINE_ROW_HEIGHT,
    retainedIndexes: props.jumpId === undefined ? [] : [keys.indexOf(props.jumpId)],
  });
  return (
    <TimelineTableContent
      {...props}
      rootRef={rootRef}
      indexes={windowed.indexes}
      offsets={windowed.offsets}
    />
  );
}

function TimelineTableContent(
  props: TimelineTableProps & {
    readonly indexes: readonly number[];
    readonly rootRef?: RefObject<HTMLTableElement | null>;
    readonly offsets?: readonly number[];
  },
): ReactNode {
  const { name, axis, rows, todayText, aside, indexes, rootRef, offsets, grouping, placing } =
    props;
  const spacers = offsets === undefined ? [] : virtualSpacers(offsets, indexes);
  return (
    <table
      ref={rootRef}
      aria-rowcount={offsets === undefined ? undefined : rows.length + 1}
      className="w-full border-collapse bg-view-row"
    >
      <Text as="caption" variant="caption" className="sr-only">
        {`${name}: ${axis.label}, each item drawn across the days between its start and its end`}
      </Text>

      <thead className="bg-view-header">
        <tr>
          <th scope="col" className={cn(LABEL_COLUMN, 'bg-view-header p-1 text-left')}>
            <Text variant="kicker" as="span" tone="muted">
              Item
            </Text>
          </th>
          {axis.columns.map((column) => (
            <ColumnHeading
              key={column.fromText}
              column={column}
              isToday={column.fromText <= todayText && todayText <= column.toText}
            />
          ))}
        </tr>
      </thead>

      <tbody>
        {rows.length === 0 ? (
          <tr>
            <td colSpan={axis.columns.length + 1} className="p-3">
              <Text variant="caption" tone="muted">
                {`Nothing falls inside ${axis.label}. Every item this holds is listed below.`}
              </Text>
            </td>
          </tr>
        ) : grouping === undefined ? (
          indexes.flatMap((index, offset) => {
            const entry = rows[index];
            const before = spacers[offset] ?? 0;
            if (entry === undefined) {
              return [];
            }
            return [
              before > 0 ? (
                <tr key={`spacer-before-${String(index)}`} aria-hidden="true">
                  <td
                    colSpan={axis.columns.length + 1}
                    className="border-0 p-0"
                    style={{ height: before }} // design-token-exempt: the spacer height is measured runtime geometry from the shared virtual window, not a design value
                  />
                </tr>
              ) : null,
              <TimelineRow
                key={entry.item.id}
                placed={entry}
                columns={axis.columns.length}
                aside={aside}
                {...(offsets === undefined ? {} : { virtualIndex: index })}
              />,
              offset === indexes.length - 1 && (spacers[indexes.length] ?? 0) > 0 ? (
                <tr key="spacer-after" aria-hidden="true">
                  <td
                    colSpan={axis.columns.length + 1}
                    className="border-0 p-0"
                    style={{ height: spacers[indexes.length] }} // design-token-exempt: the spacer height is measured runtime geometry from the shared virtual window, not a design value
                  />
                </tr>
              ) : null,
            ];
          })
        ) : (
          grouping.groups.flatMap((group) => {
            const open = !grouping.collapsed.includes(group.key);
            return [
              <GroupHeader
                key={`group-${group.key}`}
                group={group}
                columns={axis.columns.length}
                open={open}
                toggle={grouping.toggle}
              />,
              ...(open
                ? group.rows.map((entry) => (
                    <TimelineRow
                      key={entry.item.id}
                      placed={entry}
                      columns={axis.columns.length}
                      aside={aside}
                    />
                  ))
                : []),
            ];
          })
        )}
        {placing === undefined || placing === null ? null : (
          <PlaceRow axis={axis} placed={placing} aside={aside} />
        )}
      </tbody>
    </table>
  );
}
