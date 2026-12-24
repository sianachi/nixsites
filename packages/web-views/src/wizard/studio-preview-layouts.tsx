import { Text, cn } from '@nix/ui';
import type { ReactNode } from 'react';
import type { Item, PropertyDefinition, View } from '@nix/web-collections/core/container-model';
import {
  dayText,
  dayFromText,
  dayLabel,
  monthLabel,
  monthPrefix,
  daysInMonth,
  weekLabel,
  weekOf,
  WEEKDAY_ABBREVIATIONS,
  weekdayIndex,
} from '@nix/web-collections/core/calendar-dates';
import {
  agendaDayLabel,
  readDayValue,
  readMode,
  todayDay,
} from '@nix/web-collections/core/day-math';
import { readerZone } from '@nix/web-collections/core/timestamps';
import { groupItems, resolveViewAxis } from '@nix/web-collections/core/view-axis';
import { bucketItems } from '../calendar/model/bucket-items';
import { buildWindow, placeSpan, readScale } from '../timeline/timeline-scale';
import { viewColour, viewPanel } from '../core/view-colour';
import { resolveAxes } from '../matrix/matrix-axes';

interface Layout {
  readonly rows: readonly Item[];
  readonly view: View;
  readonly fields: readonly PropertyDefinition[];
  readonly compact: boolean;
}

function names(items: readonly Item[], limit: number): string {
  return (
    items
      .slice(0, limit)
      .map((item) => item.title || 'Untitled')
      .join(', ') + (items.length > limit ? ' +' + String(items.length - limit) : '')
  );
}

export function CalendarPreview({ rows, view, compact }: Layout): ReactNode {
  const now = todayDay(),
    mode = readMode(view.mode);
  const days =
    mode === 'day'
      ? [now]
      : mode === 'week'
        ? weekOf(now)
        : Array.from({ length: daysInMonth(now) }, (_, i) => ({ ...now, day: i + 1 }));
  const { byDate, unscheduled } = bucketItems(
    rows,
    view.dateProperty ?? '',
    view.endDateProperty,
    readerZone(),
    monthPrefix(now),
  );
  const visible = new Set(days.flatMap((day) => byDate.get(dayText(day)) ?? []));
  const outside = rows.length - visible.size - unscheduled.length;
  const agenda = days.filter((day) => byDate.has(dayText(day)));
  return (
    <>
      <Text variant="bodySmall">
        {mode === 'week' ? weekLabel(now) : mode === 'day' ? dayLabel(now) : monthLabel(now)}
      </Text>
      {mode !== 'day' && (
        <div className="grid grid-cols-7 gap-1 text-center">
          {WEEKDAY_ABBREVIATIONS.map((label) => (
            <Text variant="caption" key={label} tone="muted">
              {label}
            </Text>
          ))}
          {mode === 'month' &&
            Array.from({ length: weekdayIndex(now.year, now.month, 1) }, (_, i) => (
              <span key={i} />
            ))}
          {days.map((day) => {
            const date = dayText(day),
              scheduled = byDate.get(date) ?? [];
            return (
              <div
                key={date}
                className={cn(
                  'grid min-w-0 rounded-sm',
                  scheduled.length ? 'bg-accent-fill' : 'bg-background',
                  date === dayText(now) && 'ring-1 ring-accent',
                )}
              >
                <Text variant="caption" className={scheduled.length ? 'text-background' : ''}>
                  {day.day}
                  <span className="sr-only">{' ' + names(scheduled, 3)}</span>
                </Text>
              </div>
            );
          })}
        </div>
      )}
      {agenda.length === 0 ? (
        <Text variant="note">Nothing scheduled this {mode}.</Text>
      ) : (
        agenda.slice(0, compact ? 1 : 5).map((day) => (
          <Text key={dayText(day)} variant="note">
            {agendaDayLabel(dayText(day))} ·{' '}
            {names(byDate.get(dayText(day)) ?? [], compact ? 1 : 3)}
          </Text>
        ))
      )}
      {outside > 0 ? (
        <Text variant="caption" tone="muted">
          {outside} outside this {mode}
        </Text>
      ) : null}
      {unscheduled.length > 0 ? (
        <Text variant="note">
          Unscheduled ({unscheduled.length}) · {names(unscheduled, compact ? 1 : 3)}
        </Text>
      ) : null}
    </>
  );
}

export function TimelinePreview({ rows, view, compact }: Layout): ReactNode {
  const axis = buildWindow(readScale(view.mode), todayDay()),
    zone = readerZone();
  return (
    <>
      <Text variant="bodySmall">{axis.label}</Text>
      {rows.slice(0, compact ? 2 : 6).map((row) => {
        const start = readDayValue(row, view.dateProperty ?? '', zone),
          end = readDayValue(row, view.endDateProperty ?? '', zone);
        const span = placeSpan(
          axis,
          start && dayFromText(start) ? start : null,
          end && dayFromText(end) ? end : null,
        );
        return (
          <div className="grid min-w-0 gap-1" key={row.id}>
            <Text variant="note">
              {row.title || 'Untitled'} ·{' '}
              {span.kind === 'undated'
                ? 'Unscheduled'
                : span.kind === 'reversed'
                  ? 'End before start'
                  : span.kind === 'outside'
                    ? 'Outside this ' + (view.mode ?? 'month')
                    : agendaDayLabel(start ?? '') + (end ? ' – ' + agendaDayLabel(end) : '')}
            </Text>
            {span.kind === 'milestone' || span.kind === 'span' ? (
              <div className="flex gap-px" aria-hidden="true">
                {axis.columns.map((column, i) => (
                  <span
                    key={column.fromText}
                    className={cn(
                      'h-2 flex-1 rounded-sm',
                      (
                        span.kind === 'milestone'
                          ? span.column === i
                          : i >= span.first && i <= span.last
                      )
                        ? 'bg-accent-fill'
                        : 'bg-foreground/10',
                    )}
                  />
                ))}
              </div>
            ) : null}
          </div>
        );
      })}
    </>
  );
}

export function BoardPreview({
  rows,
  view,
  fields,
  compact,
  card,
}: Layout & { readonly card: (row: Item) => ReactNode }): ReactNode {
  const result = resolveViewAxis(fields, view.groupBy, { allowType: false });
  if (result.kind !== 'ready' || result.axis.property?.type !== 'select')
    return <Text variant="note">Choose a select field for columns.</Text>;
  const axis = result.axis,
    labels = new Set(view.groupOrder.length ? view.groupOrder : axis.declared);
  const groups = groupItems(axis, rows, view.groupOrder, true);
  const lanes = groups.filter((group) => group.group === '' || labels.has(group.group));
  if (!lanes.some((group) => group.group === ''))
    lanes.push({ group: '', label: 'Unset', items: [] });
  const hidden = groups
    .filter((group) => !lanes.includes(group))
    .reduce((n, g) => n + g.items.length, 0);
  const limit = compact ? 4 : 12;
  return (
    <>
      <div className="grid min-w-0 grid-cols-2 gap-2 @xs/preview:grid-cols-3 @lg/preview:grid-cols-4">
        {lanes.slice(0, limit).map(({ group, items }) => (
          <div
            key={group}
            className={cn(
              viewPanel,
              viewColour(axis.declared.indexOf(group)).panel,
              'flex min-w-0 flex-col gap-2 p-2',
            )}
          >
            <Text variant="note" className="flex items-center gap-1 font-semibold">
              <span
                className={cn(
                  'size-2 shrink-0 rounded-full',
                  viewColour(axis.declared.indexOf(group)).dot,
                )}
              />
              {group || 'Unset'} ({items.length})
            </Text>
            {view.collapsedGroups?.includes(group) ? (
              <Text variant="caption">Collapsed</Text>
            ) : (
              items.slice(0, compact ? 1 : 3).map(card)
            )}
          </div>
        ))}
      </div>
      {lanes.length > limit && (
        <Text variant="caption">
          Showing {limit} of {lanes.length} columns.
        </Text>
      )}
      {hidden > 0 ? <Text variant="note">{hidden} outside the selected columns.</Text> : null}
      {!compact && (
        <Text variant="caption" tone="muted">
          Moving a card changes its {axis.label}.
        </Text>
      )}
    </>
  );
}

export function MatrixPreview({ rows, view, fields, compact }: Layout): ReactNode {
  const result = resolveAxes(fields, view);
  if (result.kind !== 'ready') return <Text variant="note">{result.detail}</Text>;
  const { rows: y, columns: x } = result.axes;
  const cols = groupItems(x, rows, view.groupOrder, true);
  const lines = groupItems(y, rows, [], true);
  const cap = compact ? 2 : 5;
  return (
    <>
      <div className="min-w-0 overflow-x-auto">
        <table className="w-full text-left">
          <thead>
            <tr>
              <th scope="col">
                <Text variant="caption">
                  {y.label} / {x.label}
                </Text>
              </th>
              {cols.slice(0, cap).map((c) => (
                <th scope="col" key={c.group} className="p-1">
                  <Text variant="caption">{c.label}</Text>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {lines.slice(0, cap).map((line) => (
              <tr key={line.group}>
                <th scope="row" className="p-1">
                  <Text variant="caption">{line.label}</Text>
                </th>
                {cols.slice(0, cap).map((c) => {
                  const items = line.items.filter((row) => x.groupOf(row) === c.group);
                  return (
                    <td key={c.group} className="border border-divider bg-background p-2">
                      <Text variant="caption">{names(items, compact ? 1 : 2) || 'Empty'}</Text>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {lines.length > cap || cols.length > cap ? (
        <Text variant="note">Preview cropped to {cap} rows and columns.</Text>
      ) : null}
    </>
  );
}
