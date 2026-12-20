import { initialsOf } from '@nix/ui';

import type { Item, PropertyDefinition } from '@nix/web-collections/core/container-model';
import { dueSignal } from '@nix/web-collections/properties/due-signal';
import { announce } from './timeline-text';
import { daysBetween } from './timeline-move';
import type { Placed } from './timeline-model';

/** The fields a bar's cues and the grouping read, found by what the schema really has. */
export interface TimelineFields {
  readonly status: PropertyDefinition | null;
  readonly completion: PropertyDefinition | null;
  readonly owner: PropertyDefinition | null;
  readonly estimate: PropertyDefinition | null;
}

export function timelineFields(properties: readonly PropertyDefinition[]): TimelineFields {
  return {
    status:
      properties.find((p) => p.type === 'select' && p.key === 'status') ??
      properties.find((p) => p.type === 'select') ??
      null,
    completion: properties.find((p) => p.type === 'completion') ?? null,
    owner: properties.find((p) => p.key === 'owner' && p.type === 'text') ?? null,
    estimate: properties.find((p) => p.type === 'estimate') ?? null,
  };
}

function doneOption(fields: TimelineFields): string | undefined {
  return fields.status?.options.find((o) => o.toLowerCase() === 'done');
}

/** Whether the schema has any way to say an item is finished; without one nothing is ever "late". */
export function canBeDone(fields: TimelineFields): boolean {
  return fields.completion !== null || doneOption(fields) !== undefined;
}

export function isDone(item: Item, fields: TimelineFields): boolean {
  if (fields.completion !== null && item.properties[fields.completion.key] === true) return true;
  const done = doneOption(fields);
  return (
    fields.status !== null && done !== undefined && item.properties[fields.status.key] === done
  );
}

function text(item: Item, field: PropertyDefinition | null): string {
  const value = field === null ? undefined : item.properties[field.key];
  return typeof value === 'string' ? value.trim() : '';
}

/** Whole days an unfinished item is past its end (its start for a milestone); null when it is not. */
export function daysLate(placed: Placed, today: string, fields: TimelineFields): number | null {
  const day = placed.end ?? placed.start;
  if (day === null || !canBeDone(fields)) return null;
  const signal = dueSignal(day, today, isDone(placed.item, fields));
  return signal?.kind === 'overdue' ? daysBetween(day, today) : null;
}

/** A tint per status option, in the order the schema lists them: the shared series colours. */
const TINTS = [
  'bg-series-1/25 hover:bg-series-1/35 active:bg-series-1/45',
  'bg-series-2/25 hover:bg-series-2/35 active:bg-series-2/45',
  'bg-series-3/25 hover:bg-series-3/35 active:bg-series-3/45',
  'bg-series-4/25 hover:bg-series-4/35 active:bg-series-4/45',
  'bg-series-5/25 hover:bg-series-5/35 active:bg-series-5/45',
  'bg-series-6/25 hover:bg-series-6/35 active:bg-series-6/45',
] as const;
const DOTS = [
  'bg-series-1',
  'bg-series-2',
  'bg-series-3',
  'bg-series-4',
  'bg-series-5',
  'bg-series-6',
] as const;

export const tintOf = (index: number): string => TINTS[index % TINTS.length] ?? TINTS[0];
export const dotOf = (index: number): string => DOTS[index % DOTS.length] ?? DOTS[0];
export const LATE_TINT = 'bg-danger/20 hover:bg-danger/30 active:bg-danger/40';
export const DONE_TINT = 'bg-foreground/8 hover:bg-foreground/12 active:bg-foreground/18';

/** What a bar shows beyond its dates. Every cue is also in `speech` and in words on the bar. */
export interface BarCue {
  /** Tint classes, or null for the plain accent bar. */
  readonly tint: string | null;
  readonly dot: string | null;
  readonly done: boolean;
  readonly late: number | null;
  readonly initials: string | null;
  /** The cue facts as a spoken suffix for the bar's accessible name. */
  readonly speech: string;
}

export function cueOf(placed: Placed, today: string, fields: TimelineFields): BarCue {
  const done = isDone(placed.item, fields);
  const late = daysLate(placed, today, fields);
  const status = text(placed.item, fields.status);
  const index = fields.status?.options.indexOf(status) ?? -1;
  const owner = text(placed.item, fields.owner);
  const speech = [
    status === '' ? null : status,
    done && status.toLowerCase() !== 'done' ? 'done' : null,
    late === null ? null : `${String(late)} ${late === 1 ? 'day' : 'days'} late`,
    owner === '' ? null : `owner ${owner}`,
  ]
    .filter((part) => part !== null)
    .join(', ');
  return {
    tint: late !== null ? LATE_TINT : done ? DONE_TINT : index >= 0 ? tintOf(index) : null,
    dot: late !== null ? 'bg-danger' : index >= 0 && !done ? dotOf(index) : null,
    done,
    late,
    initials: owner === '' ? null : initialsOf(owner),
    speech,
  };
}

/** The bar's accessible name: the dates, then whatever the cues add. */
export function announceWith(placed: Placed, cue: BarCue): string {
  return cue.speech === '' ? announce(placed) : `${announce(placed)}, ${cue.speech}`;
}

export type GroupBy = 'none' | 'status' | 'owner';

export interface RowGroup {
  readonly key: string;
  readonly label: string;
  readonly rows: readonly Placed[];
  /** Finished rows in the group; null when the schema cannot say. */
  readonly done: number | null;
}

/** Rows under their group, in the field's option order (status) or by name (owner); none last. */
export function groupRows(
  rows: readonly Placed[],
  by: Exclude<GroupBy, 'none'>,
  fields: TimelineFields,
): readonly RowGroup[] {
  const field = by === 'status' ? fields.status : fields.owner;
  const buckets = new Map<string, Placed[]>();
  for (const row of rows) {
    const key = text(row.item, field);
    buckets.set(key, [...(buckets.get(key) ?? []), row]);
  }
  const order = field?.options ?? [];
  const keys = [...buckets.keys()].toSorted((a, b) => {
    if (a === '' || b === '') return a === '' ? (b === '' ? 0 : 1) : -1;
    const ai = order.indexOf(a);
    const bi = order.indexOf(b);
    return by === 'status' && ai !== bi && ai >= 0 && bi >= 0 ? ai - bi : a.localeCompare(b);
  });
  return keys.map((key) => {
    const members = buckets.get(key) ?? [];
    return {
      key,
      label: key === '' ? (by === 'status' ? 'No status' : 'No owner') : key,
      rows: members,
      done: canBeDone(fields) ? members.filter((m) => isDone(m.item, fields)).length : null,
    };
  });
}
