import type { DemoItem } from './demo-navigation';
import type { DemoGrouping, DemoPlan, DemoPlanRow } from './demo-note-plan';
import type { DemoStructure } from './demo-structure';

interface DemoConversion {
  readonly completed: readonly string[];
  readonly undo: () => void;
}

export interface DemoOrganizer {
  readonly grouping: DemoGrouping;
  /** Only the demo's own memory can apply the plan. No request or model call is involved. */
  readonly apply: (plan: DemoPlan) => DemoConversion | null;
}

const label = { person: 'Person', section: 'Section', status: 'Status' } as const;
const statuses = ['To do', 'In progress', 'Done'];

/** Moving a card updates its tick. Unticking restores its previous column, including on Undo. */
export function createProgressSync(): (item: DemoItem, patch: Record<string, unknown>) => void {
  const started = new Set<string>();
  return ({ id, properties }, patch) => {
    if ('group' in patch) properties.done = properties.group === 'Done';
    else if ('done' in patch) {
      if (properties.done === true) properties.group = 'Done';
      else if (properties.group === 'Done')
        properties.group = started.has(id) ? 'In progress' : 'To do';
    }
    if (properties.group === 'In progress') started.add(id);
    else if (properties.group !== 'Done') started.delete(id);
  };
}

export function createDemoOrganizer(
  parentId: string,
  initial: DemoPlan,
  items: Map<string, DemoItem>,
  structure: Map<string, DemoStructure>,
  children: () => readonly DemoItem[],
  nextId: () => string,
  onChanged?: () => void,
): DemoOrganizer {
  // Remember the rows Pip supplied, not every child. A visitor's own additions stay put.
  let source: DemoPlan | null = null;
  let generated = new Map<string, DemoPlanRow>();

  function setColumns(grouping: DemoGrouping, columns: string[]): void {
    const current = structure.get(parentId);
    if (!current) return;
    // Retain a visible column for hand-added cards even when the new note names other people.
    const options = new Set(columns);
    for (const child of children()) {
      const value = child.properties.group;
      if (typeof value === 'string' && value) options.add(value);
    }
    // The board uses a final Done column for completion.
    if (grouping === 'status') {
      options.delete('Done');
      options.add('Done');
    }
    const properties = current.properties.map((field) =>
      field.key === 'group' ? { ...field, label: label[grouping], options: [...options] } : field,
    );
    structure.set(parentId, { ...current, properties });
  }

  function apply(plan: DemoPlan): DemoConversion | null {
    // Going Back or replaying without changing the plan must keep ticks and card moves.
    if (!plan.rows.length || JSON.stringify(source) === JSON.stringify(plan)) return null;
    const prior = source;
    const previous = generated;
    const oldColumns = structure
      .get(parentId)
      ?.properties.find((field) => field.key === 'group')?.options;
    const before = children().filter((child) => previous.has(child.id));
    const byTitle = new Map<string, Map<string, DemoItem>>();
    for (const child of before) {
      const original = previous.get(child.id);
      if (!original) continue;
      const groups = byTitle.get(original.title) ?? new Map<string, DemoItem>();
      groups.set(original.group, child);
      byTitle.set(original.title, groups);
    }
    const next = new Map<string, DemoPlanRow>();
    const now = new Date().toISOString();
    const groups = new Set<string>();
    for (const row of plan.rows) {
      // Keep identity when a paragraph reorders the same tasks or reassigns one.
      const matches = byTitle.get(row.title);
      const match = matches?.get(row.group) ?? matches?.values().next().value;
      if (match) matches?.delete(previous.get(match.id)?.group ?? '');
      const id = match?.id ?? nextId();
      const old = previous.get(id);
      const sameGroup = prior?.grouping === plan.grouping && old?.group === row.group;
      const done = match && old?.done === row.done ? match.properties.done === true : row.done;
      let group =
        sameGroup && typeof match?.properties.group === 'string'
          ? match.properties.group
          : row.group;
      if (plan.grouping === 'status') group = done ? 'Done' : group === 'Done' ? 'To do' : group;
      groups.add(group);
      groups.add(row.group);
      const properties = { ...match?.properties, group, done };
      items.set(id, {
        ...match,
        id,
        parentId,
        type: 'note',
        title: match?.title ?? row.title,
        seq: next.size + 1,
        properties,
        updatedAt: now,
      });
      next.set(id, row);
    }
    // A renamed card or a card with its own children is now the visitor’s work.
    const parents = new Set([...items.values()].map((item) => item.parentId));
    for (const child of before) {
      if (
        !next.has(child.id) &&
        !parents.has(child.id) &&
        child.title === previous.get(child.id)?.title
      ) {
        items.delete(child.id);
      }
    }
    if (groups.size === 1) groups.add(plan.grouping === 'person' ? 'You' : 'Other');
    setColumns(plan.grouping, plan.grouping === 'status' ? statuses : [...groups]);
    source = plan;
    generated = next;

    if (!prior) return null;
    onChanged?.();
    return {
      completed: children()
        .filter((child) => child.properties.done === true)
        .map((child) => child.id),
      undo: () => {
        if (generated !== next) return;
        for (const id of next.keys()) {
          if (!previous.has(id) && items.get(id)?.parentId === parentId) items.delete(id);
        }
        for (const child of before) items.set(child.id, child);
        if (Array.isArray(oldColumns))
          setColumns(
            prior.grouping,
            oldColumns.filter((value): value is string => typeof value === 'string'),
          );
        generated = previous;
        source = prior;
        onChanged?.();
      },
    };
  }

  apply(initial);
  return {
    get grouping() {
      return source?.grouping ?? initial.grouping;
    },
    apply,
  };
}
