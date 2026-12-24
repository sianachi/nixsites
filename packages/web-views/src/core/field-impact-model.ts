import { formulaFieldNames } from '@nix/sheet';
import {
  readPropertyText,
  type PropertyDefinition,
} from '@nix/web-collections/core/container-model';
import { isComputedType, propertyTypeLabel } from '@nix/web-collections/core/property-types';
import type { ContainerData } from '@nix/web-collections/core/use-container';
import { computedValues, planFor } from '@nix/web-collections/properties/computed';
import type { useStructureDraft } from './structure-draft';

export interface FieldImpactProps {
  readonly container: ContainerData;
  readonly field: PropertyDefinition | null;
  readonly original: PropertyDefinition | null;
  /** Effective fields after the draft, including any inherited fields still in scope. */
  readonly properties: readonly PropertyDefinition[];
  readonly inherit: boolean;
  readonly structure?:
    | (Pick<
        ReturnType<typeof useStructureDraft>,
        'views' | 'setViews' | 'migrations' | 'impact' | 'checking' | 'saving'
      > & { readonly fills?: Bag })
    | undefined;
}

type Bag = Readonly<Record<string, unknown>>;
interface Sample {
  readonly id: string;
  readonly parentId: string | null;
  readonly title: string;
  readonly depth: number;
  readonly before: Bag;
  readonly after: Bag;
  readonly issues: readonly string[];
}

export interface Comparison {
  readonly id: string;
  readonly title: string;
  readonly location: string;
  readonly depth: number;
  readonly before: string;
  readonly after: string;
  readonly changed: boolean;
  readonly empty: boolean;
  readonly issues: readonly string[];
}

export function fieldReferences(properties: readonly PropertyDefinition[], key: string): string[] {
  const refs: string[] = [];
  for (const prop of properties) {
    if (prop.key === key) continue;
    if (prop.type === 'formula' && formulaFieldNames(prop.expression ?? '')?.includes(key)) {
      refs.push(prop.label + ' formula');
    }
    if (prop.type === 'rollup' && prop.source === key) refs.push(prop.label + ' rollup');
    if (prop.choiceSource?.itemId === null && prop.choiceSource.field === key) {
      refs.push(prop.label + ' choices');
    }
  }
  return refs;
}

// Only the preview folds a bounded sample. Stored views continue to use Core's exact
// decimal aggregates. A partial or filtered sample must never be presented as a total.
function estimate(prop: PropertyDefinition, children: readonly Bag[]): unknown {
  if (prop.aggregate === 'count' && !prop.source) return children.length;
  const key = prop.source ?? '';
  const values = children.map((child) => child[key]).filter((value) => value != null);
  const numbers = values.filter((v): v is number => typeof v === 'number' && Math.abs(v) <= 1e15);
  const booleans = values.filter((v): v is boolean => typeof v === 'boolean');
  const sum = numbers.reduce((a, b) => a + b, 0);
  switch (prop.aggregate) {
    case 'sum':
      return sum;
    case 'average':
      return numbers.length ? Number((sum / numbers.length).toFixed(6)) : null;
    case 'min':
      return numbers.length ? Math.min(...numbers) : null;
    case 'max':
      return numbers.length ? Math.max(...numbers) : null;
    case 'any':
      return booleans.includes(true);
    case 'all':
      return booleans.length === 0 && values.length > 0 ? null : booleans.every(Boolean);
    case 'count':
      return values.length;
    default:
      return null;
  }
}

function reader(
  rows: readonly Sample[],
  side: 'before' | 'after',
  fields: readonly PropertyDefinition[],
  selected: PropertyDefinition | null,
  local: boolean,
) {
  if (!selected) return () => undefined;
  const key = selected.key;
  if (!isComputedType(selected.type)) return (row: Sample) => row[side][key];
  const children = new Map<string, Bag[]>();
  for (const row of rows) {
    if (row.parentId === null) continue;
    const group = children.get(row.parentId) ?? [];
    group.push(row[side]);
    children.set(row.parentId, group);
  }
  const formulas = planFor(fields);
  // Loaded direct children already carry their Core-computed rollups. Their own
  // children aren't loaded here, so never replace those values with an empty fold.
  const folds = local ? [] : fields.filter((f) => f.type === 'rollup');
  return (row: Sample) => {
    if (local && selected.type === 'rollup') return row[side][key];
    const group = children.get(row.id) ?? [];
    const computed = Object.fromEntries(folds.map((prop) => [prop.key, estimate(prop, group)]));
    return computedValues({ title: row.title, properties: row[side], computed }, formulas)[key];
  };
}

export function display(value: unknown): string {
  return readPropertyText({ title: '', properties: { value } }, 'value') || 'Empty';
}

function localSample({ container, structure }: FieldImpactProps): Sample[] {
  const edits = new Map<string, Map<string, string | null>>();
  for (const { key, from, to } of structure?.migrations ?? []) {
    const mapped = edits.get(key) ?? new Map<string, string | null>();
    mapped.set(from, to);
    edits.set(key, mapped);
  }
  return container.children.slice(0, 200).map((item) => {
    const after = { ...item.properties };
    for (const [key, fill] of Object.entries(structure?.fills ?? {})) {
      if (item.properties[key] == null) after[key] = fill;
    }
    for (const [key, mapped] of edits) {
      const stored = item.properties[key];
      if (typeof stored === 'string' && mapped.has(stored)) after[key] = mapped.get(stored);
      if (Array.isArray(stored)) {
        after[key] = [
          ...new Set(
            stored.flatMap((value: unknown) => {
              if (typeof value !== 'string') return [];
              const target = mapped.has(value) ? mapped.get(value) : value;
              return target == null ? [] : [target];
            }),
          ),
        ];
      }
    }
    return {
      id: item.id,
      title: item.title,
      parentId: item.parentId,
      depth: 1,
      before: item.properties,
      after,
      issues: [],
    };
  });
}

export function compareFields(props: FieldImpactProps): Comparison[] {
  const { field, original, structure, container, properties } = props;
  if (container.locked || (!field && !original)) return [];
  const local = !structure?.impact;
  if (
    local &&
    field?.type === 'rollup' &&
    (original?.type !== 'rollup' ||
      original.source !== field.source ||
      original.aggregate !== field.aggregate)
  )
    return [];
  const rows: readonly Sample[] = structure?.impact?.items ?? localSample(props);
  const titles = new Map(rows.map((r) => [r.id, r.title]));
  const before = reader(rows, 'before', container.schema?.properties ?? [], original, local);
  const after = reader(rows, 'after', properties, field, local);
  return rows.map((row) => {
    const from = before(row);
    const to = after(row);
    const hidden = field === null;
    const empty = to == null;
    const parent = titles.get(row.parentId ?? '');
    const wasMissing = from == null;
    const changed = hidden
      ? !wasMissing
      : !(wasMissing && empty) && JSON.stringify(from) !== JSON.stringify(to);
    const sameLabel = changed && display(from) === display(to);
    return {
      id: row.id,
      title: row.title || 'Untitled',
      depth: row.depth,
      location:
        row.depth === 0
          ? 'This item'
          : row.depth > 1
            ? parent
              ? 'Inside ' + parent
              : 'Nested item'
            : '',
      before:
        display(from) + (sameLabel && original ? ' · ' + propertyTypeLabel(original.type) : ''),
      after: hidden
        ? 'Hidden'
        : display(to) + (sameLabel ? ' · ' + propertyTypeLabel(field.type) : ''),
      changed,
      empty,
      issues: row.issues,
    };
  });
}

export function fieldSummary(
  { field, original, container, structure }: FieldImpactProps,
  rows: readonly Comparison[],
): string {
  if (container.locked) return 'Unlock this item to preview values';
  if (container.status === 'loading') return 'Loading items…';
  if (container.status === 'error') return 'Preview unavailable';
  if (!field && !original) return 'Choose a field to see its impact';
  if (structure?.checking) return 'Checking changes…';
  if (structure?.impact?.issues.length || rows.some((r) => r.issues.length))
    return 'Review conflicts before applying';
  const count = rows.filter((r) => r.changed).length;
  if (count) {
    const units = count === 1 ? ' value' : ' values';
    return String(count) + units + (field ? ' will change' : ' will be hidden');
  }
  if (!field) return 'Field will be hidden';
  if (!structure?.impact && field.type === 'rollup' && !rows.length)
    return 'Child items needed for rollup preview';
  if (!original)
    return isComputedType(field.type) ? 'New calculated field' : 'New field · starts empty';
  if (field.required && !original.required) {
    const missing = rows.filter((r) => r.empty).length;
    if (missing)
      return String(missing) + (missing === 1 ? ' item stays empty' : ' items stay empty');
  }
  if (original.type !== field.type) return 'Field type will change';
  if (original.label !== field.label) return 'New label, same stored values';
  if (!rows.length) return 'No items to preview';
  return 'No changes to previewed values';
}
