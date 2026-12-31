import {
  addDays,
  dayFromText,
  dayText,
  weekdayIndex,
} from '@nix/web-collections/core/calendar-dates';
import type {
  Item,
  PropertyDefinition,
  PropertyValue,
} from '@nix/web-collections/core/container-model';
import { dueSignal } from '@nix/web-collections/properties/due-signal';
import { PRIORITY_LEVELS, priorityLabel } from '@nix/web-collections/properties/priority-levels';

/**
 * The fields of a list that its quick filters, totals, quick add and bulk tray act on, found by what
 * the schema really has. A field the schema lacks is null and its feature is simply not offered.
 */
export interface ListFields {
  readonly status: PropertyDefinition | null;
  readonly completion: PropertyDefinition | null;
  readonly due: PropertyDefinition | null;
  readonly priority: PropertyDefinition | null;
  readonly owner: PropertyDefinition | null;
  readonly assignee: PropertyDefinition | null;
  readonly tags: PropertyDefinition | null;
  readonly numbers: readonly PropertyDefinition[];
}

export function listFields(props: readonly PropertyDefinition[]): ListFields {
  const status =
    props.find((p) => p.type === 'select' && p.key === 'status') ??
    props.find((p) => p.type === 'select') ??
    null;
  return {
    status,
    completion: props.find((p) => p.type === 'completion') ?? null,
    due: props.find((p) => p.type === 'due_date') ?? null,
    priority:
      props.find(
        (p) =>
          p.type === 'priority' || (p.type === 'select' && p.key === 'priority' && p !== status),
      ) ?? null,
    assignee:
      props.find((p) => p.type === 'assignee' && p.key === 'assignee') ??
      props.find((p) => p.type === 'assignee' && p.key === 'owner') ??
      null,
    owner: props.find((p) => p.key === 'owner' && p.type === 'text') ?? null,
    tags: props.find((p) => p.type === 'multi_select') ?? null,
    numbers: props.filter((p) => p.type === 'number' || p.type === 'estimate'),
  };
}

/** The status option that means finished: the one called "done", whatever its case. */
export function doneOptionOf(fields: ListFields): string | undefined {
  return fields.status?.options.find((o) => o.toLowerCase() === 'done');
}

/** Finished by the completion property when the list has one, else by the status "done". */
export function isDone(item: Item, fields: ListFields): boolean {
  if (fields.completion !== null && item.properties[fields.completion.key] === true) return true;
  const done = doneOptionOf(fields);
  return (
    fields.status !== null && done !== undefined && item.properties[fields.status.key] === done
  );
}

export function isOverdue(item: Item, fields: ListFields, today: string): boolean {
  if (fields.due === null) return false;
  const day = item.properties[fields.due.key];
  return (
    typeof day === 'string' &&
    dueSignal(day.slice(0, 10), today, isDone(item, fields))?.kind === 'overdue'
  );
}

/** What "Mark done" writes: the completion tick when there is one, else the status "done". */
export function markDoneWrite(fields: ListFields): { key: string; value: PropertyValue } | null {
  if (fields.completion !== null) return { key: fields.completion.key, value: true };
  const done = doneOptionOf(fields);
  return fields.status === null || done === undefined
    ? null
    : { key: fields.status.key, value: done };
}

export interface Choice {
  readonly label: string;
  readonly value: PropertyValue;
}

export function priorityChoices(fields: ListFields): readonly Choice[] {
  const { priority } = fields;
  if (priority === null) return [];
  return priority.type === 'priority'
    ? PRIORITY_LEVELS.map((level) => ({ label: priorityLabel(level.value), value: level.value }))
    : priority.options.map((option) => ({ label: option, value: option }));
}

export interface Totals {
  readonly count: number;
  readonly done: number;
  readonly overdue: number;
  readonly sums: readonly { readonly label: string; readonly sum: number }[];
}

export function totalsOf(items: readonly Item[], fields: ListFields, today: string): Totals {
  return {
    count: items.length,
    done: items.filter((item) => isDone(item, fields)).length,
    overdue: items.filter((item) => isOverdue(item, fields, today)).length,
    sums: fields.numbers.map((property) => ({
      label: property.label,
      sum: items.reduce((total, item) => {
        const value = item.properties[property.key];
        return total + (typeof value === 'number' && Number.isFinite(value) ? value : 0);
      }, 0),
    })),
  };
}

const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

/** A typed day: today, tomorrow, a weekday (the next one), "3d" from now, or yyyy-MM-dd. */
export function parseDay(word: string, today: string): string | null {
  const now = dayFromText(today);
  if (now === null) return null;
  const text = word.toLowerCase();
  if (text === 'today') return today;
  if (text === 'tomorrow') return dayText(addDays(now, 1));
  const ahead = /^(\d{1,3})d$/.exec(text)?.[1];
  if (ahead !== undefined) return dayText(addDays(now, Number(ahead)));
  const weekday = text.length < 3 ? -1 : WEEKDAYS.findIndex((name) => name.startsWith(text));
  if (weekday >= 0) {
    const delta = (weekday - weekdayIndex(now.year, now.month, now.day) + 7) % 7;
    return dayText(addDays(now, delta === 0 ? 7 : delta));
  }
  const exact = dayFromText(text);
  return exact === null ? null : dayText(exact);
}

export interface QuickAdd {
  readonly title: string;
  readonly properties: Record<string, PropertyValue>;
  /** One line per field set, for the "Will set" preview. */
  readonly chips: readonly string[];
  readonly assignment?: {
    readonly key: string;
    readonly label: string;
    readonly name: string;
    readonly literal: string;
  };
}

/**
 * Reads `!high @Ada #work due:tomorrow` out of a typed title. Whole words only, and only against
 * fields the list has; a word that does not resolve stays in the title. Null when nothing resolved
 * or nothing would be left to name the item, so a plain title is never altered.
 */
export function parseQuickAdd(
  text: string,
  fields: ListFields,
  owners: readonly string[],
  today: string,
): QuickAdd | null {
  const properties: Record<string, PropertyValue> = {};
  const chips: string[] = [];
  let assign: { name: string; at: number } | undefined;
  const kept: string[] = [];
  const priorities = priorityChoices(fields);

  for (const word of text.trim().split(/\s+/)) {
    const body = word.slice(1);
    const lower = body.toLowerCase();
    let resolved = false;

    if (word.startsWith('!') && fields.priority !== null && !(fields.priority.key in properties)) {
      const choice = priorities.find(
        (c) =>
          c.label.toLowerCase() === lower ||
          c.label.toLowerCase().split(' ').at(-1) === lower ||
          (typeof c.value === 'number' && lower === `p${String(c.value)}`),
      );
      if (choice !== undefined && lower !== '') {
        properties[fields.priority.key] = choice.value;
        chips.push(`${fields.priority.label}: ${choice.label}`);
        resolved = true;
      }
    } else if (word.startsWith('@') && fields.assignee !== null) {
      if (body !== '' && assign === undefined) {
        assign = { name: body, at: kept.length };
        resolved = true;
      }
    } else if (word.startsWith('@') && fields.owner !== null && !(fields.owner.key in properties)) {
      if (body !== '') {
        const name = owners.find((o) => o.toLowerCase() === lower) ?? body;
        properties[fields.owner.key] = name;
        chips.push(`${fields.owner.label}: ${name} (text only, no assignment)`);
        resolved = true;
      }
    } else if (word.startsWith('#') && fields.tags !== null) {
      const option = fields.tags.options.find((o) => o.toLowerCase() === lower);
      if (option !== undefined && lower !== '') {
        const soFar = properties[fields.tags.key];
        if (!Array.isArray(soFar) || !soFar.includes(option)) {
          properties[fields.tags.key] = [
            ...(Array.isArray(soFar) ? (soFar as string[]) : []),
            option,
          ];
          chips.push(`${fields.tags.label}: ${option}`);
        }
        resolved = true;
      }
    } else if (/^due:/i.test(word) && fields.due !== null && !(fields.due.key in properties)) {
      const day = parseDay(word.slice(4), today);
      if (day !== null) {
        properties[fields.due.key] = day;
        chips.push(`${fields.due.label}: ${day}`);
        resolved = true;
      }
    }
    if (!resolved) kept.push(word);
  }

  if (assign !== undefined && fields.assignee !== null && kept.length > 0) {
    const literal = [...kept];
    literal.splice(assign.at, 0, `@${assign.name}`);
    return {
      title: kept.join(' '),
      properties,
      chips,
      assignment: {
        key: fields.assignee.key,
        label: fields.assignee.label,
        name: assign.name,
        literal: literal.join(' '),
      },
    };
  }
  return chips.length === 0 || kept.length === 0
    ? null
    : { title: kept.join(' '), properties, chips };
}
