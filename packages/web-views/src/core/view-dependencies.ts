import {
  filterGroup,
  isFilterGroup,
  type FormBlock,
  type FormCondition,
  type PropertyDefinition,
  type View,
  type ViewFilterCondition,
  type ViewFilterRule,
} from '@nix/web-collections/core/container-model';
import {
  canChartBy,
  canGroupBy,
  canSectionBy,
  canSplitBy,
  isComputedType,
  isDateShaped,
  valueShapeOf,
} from '@nix/web-collections/core/property-types';
import { normalizeChartView } from '../chart/chart-options';

function conditions(view: View): ViewFilterCondition[] {
  return view.filters.flatMap((rule) => (isFilterGroup(rule) ? rule.any : [rule]));
}

function questions(view: View): FormBlock[] {
  return (
    view.interactiveForm?.pages.flatMap((page) =>
      page.blocks.filter((block) => block.kind === 'field'),
    ) ?? []
  );
}

function formRules(view: View): FormCondition[] {
  return (
    view.interactiveForm?.pages.flatMap((page) => [
      ...page.visibleWhen,
      ...page.blocks.flatMap((block) => block.visibleWhen),
    ]) ?? []
  );
}

/** All uses are kept, even when one field drives both layout and an arrangement rule. */
export function viewDependencies(view: View, key: string): string[] {
  const uses: string[] = [];
  if (view.groupBy === key)
    uses.push(view.kind === 'board' || view.kind === 'matrix' ? 'Columns' : 'Grouping');
  if (view.rowBy === key) uses.push('Rows');
  if (view.dateProperty === key) uses.push('Start date');
  if (view.endDateProperty === key) uses.push('End date');
  if (view.coverProperty === key) uses.push('Cover');
  if (view.measureProperty === key) uses.push('Total');
  if (view.chart?.splitBy === key) uses.push('Series');
  if (view.graph?.colorBy === key) uses.push('Colour');
  if (view.doneProperty === key) uses.push('Completion');
  if (view.columns.includes(key)) uses.push('Visible field');
  if (view.sortBy === key || view.sorts?.some((s) => s.property === key)) uses.push('Sort');
  if (view.aggregates?.some((a) => a.property === key)) uses.push('Summary');
  if (conditions(view).some((rule) => rule.property === key)) uses.push('Filter');
  const bound = questions(view).filter((block) => block.propertyKey === key);
  if (bound.length) {
    uses.push('Form question');
    if (formRules(view).some((rule) => bound.some((block) => block.id === rule.fieldBlockId)))
      uses.push('Form condition');
  }
  return uses;
}

/** A replacement must work everywhere the original key was used in this view. */
export function canReplaceViewField(
  view: View,
  key: string,
  replacement: PropertyDefinition | null,
): boolean {
  const bound = questions(view).filter((block) => block.propertyKey === key);
  if (replacement === null) {
    return !(
      bound.length ||
      view.rowBy === key ||
      view.dateProperty === key ||
      (view.measureProperty === key && view.measure === 'sum') ||
      (view.groupBy === key && ['board', 'matrix', 'chart'].includes(view.kind))
    );
  }
  const { type } = replacement;
  if (view.groupBy === key) {
    if (view.kind === 'board' && !canGroupBy(type)) return false;
    if (view.kind === 'chart' && !canChartBy(type)) return false;
    if (
      view.kind === 'chart' &&
      !isDateShaped(type) &&
      (view.chart?.period != null || ['line', 'area', 'year'].includes(view.chart?.kind ?? ''))
    )
      return false;
    if ((view.kind === 'list' || view.kind === 'matrix') && !canSectionBy(type)) return false;
    if (view.rowBy === replacement.key) return false;
  }
  if (view.rowBy === key && (!canSectionBy(type) || view.groupBy === replacement.key)) return false;
  if ((view.dateProperty === key || view.endDateProperty === key) && !isDateShaped(type))
    return false;
  if (view.coverProperty === key && type !== 'image') return false;
  if (view.doneProperty === key && valueShapeOf(type) !== 'checkbox') return false;
  if (view.measureProperty === key && valueShapeOf(type) !== 'number') return false;
  if (view.chart?.splitBy === key && !canSplitBy(type)) return false;
  if (
    bound.length &&
    (isComputedType(type) || bound.some((block) => block.identityRole !== null && type !== 'text'))
  )
    return false;
  if (
    bound.length &&
    questions(view).some(
      (block) => block.propertyKey === replacement.key && replacement.key !== key,
    )
  )
    return false;
  if (
    view.aggregates?.some((a) => a.property === key && ['sum', 'average'].includes(a.function)) &&
    valueShapeOf(type) !== 'number'
  )
    return false;
  return conditions(view).every((rule) => {
    if (rule.property !== key) return true;
    if (['before', 'on', 'on-or-after', 'within-next', 'within-last'].includes(rule.operator))
      return isDateShaped(type);
    if (['greater-than', 'less-than'].includes(rule.operator))
      return valueShapeOf(type) === 'number';
    return true;
  });
}

function mapFilters(
  view: View,
  update: (rule: ViewFilterCondition) => ViewFilterCondition | null,
): ViewFilterRule[] {
  const result: ViewFilterRule[] = [];
  for (const rule of view.filters) {
    if (isFilterGroup(rule)) {
      const any = rule.any.map(update).filter((condition) => condition !== null);
      if (any.length > 1) result.push(filterGroup(any));
      else if (any[0]) result.push(any[0]);
    } else {
      const next = update(rule);
      if (next) result.push(next);
    }
  }
  return result;
}

function uniqueBy<T>(entries: readonly T[], key: (entry: T) => string): T[] {
  const seen = new Set<string>();
  return entries.filter((entry) => {
    const value = key(entry);
    if (seen.has(value)) return false;
    seen.add(value);
    return true;
  });
}

/** Remove optional uses only by explicit request. Never unbind a question or a required axis. */
export function repairViewField(
  view: View,
  key: string,
  replacement: PropertyDefinition | null,
): View {
  if (!canReplaceViewField(view, key, replacement)) return view;
  const target = replacement?.key ?? null;
  const replace = (value: string | null | undefined) => (value === key ? target : (value ?? null));
  function properties<T extends { property: string }>(entries: readonly T[]): T[] {
    return uniqueBy(
      entries.flatMap((entry) => {
        const property = replace(entry.property);
        return property === null ? [] : [{ ...entry, property }];
      }),
      (entry) => entry.property,
    );
  }
  const sorts = properties(view.sorts ?? []);
  const updated: View = {
    ...view,
    columns: [...new Set(view.columns.map(replace).filter((column) => column !== null))],
    groupBy: replace(view.groupBy),
    rowBy: replace(view.rowBy),
    ...(view.groupBy === key && key !== target
      ? { groupOrder: [], collapsedGroups: [], groupLimits: [] }
      : {}),
    dateProperty: replace(view.dateProperty),
    endDateProperty: replace(view.endDateProperty),
    doneProperty: replace(view.doneProperty),
    coverProperty: replace(view.coverProperty),
    measureProperty: replace(view.measureProperty),
    ...(view.chart?.splitBy === key
      ? { chart: { ...view.chart, splitBy: target, ...(target === null ? { stacked: null } : {}) } }
      : {}),
    ...(view.graph?.colorBy === key ? { graph: { ...view.graph, colorBy: target } } : {}),
    sorts,
    sortBy: sorts[0]?.property ?? replace(view.sortBy),
    sortDescending:
      sorts[0]?.descending ?? (replace(view.sortBy) === null ? false : view.sortDescending),
    aggregates: properties(view.aggregates ?? []),
    filters: mapFilters(view, (rule) => {
      const property = replace(rule.property);
      return property === null ? null : { ...rule, property };
    }),
    ...(view.interactiveForm
      ? {
          interactiveForm: {
            ...view.interactiveForm,
            pages: view.interactiveForm.pages.map((page) => ({
              ...page,
              blocks: page.blocks.map((block) => ({
                ...block,
                propertyKey: replace(block.propertyKey),
              })),
            })),
          },
        }
      : {}),
  };
  return view.groupBy === key && replacement ? normalizeChartView(updated, [replacement]) : updated;
}

/** Resolve all choice names from the same snapshot, so swaps and merges cannot cascade. */
export function remapViewChoices(
  view: View,
  key: string,
  replacements: ReadonlyMap<string, string | null>,
): View {
  if (!replacements.size || !viewDependencies(view, key).length) return view;
  const map = (value: string) =>
    replacements.has(value) ? (replacements.get(value) ?? null) : value;
  const groups = (values: string[]) => [
    ...new Set(values.map(map).filter((value) => value !== null)),
  ];
  const questionIds = new Set(
    questions(view)
      .filter((block) => block.propertyKey === key)
      .map((block) => block.id),
  );
  const rename = (rule: FormCondition): FormCondition =>
    questionIds.has(rule.fieldBlockId) &&
    rule.value !== null &&
    ['equals', 'not_equals', 'contains'].includes(rule.operator)
      ? { ...rule, value: map(rule.value) }
      : rule;
  return {
    ...view,
    ...(view.groupBy === key
      ? {
          groupOrder: groups(view.groupOrder),
          collapsedGroups: groups(view.collapsedGroups ?? []),
          groupLimits: uniqueBy(
            (view.groupLimits ?? []).flatMap((entry) => {
              const group = map(entry.group);
              return group === null ? [] : [{ ...entry, group }];
            }),
            (entry) => entry.group,
          ),
        }
      : {}),
    filters: mapFilters(view, (rule) => {
      if (
        rule.property !== key ||
        !['equals', 'not-equals', 'contains', 'not-contains'].includes(rule.operator)
      )
        return rule;
      const value = map(rule.value);
      if (value === null)
        return {
          ...rule,
          operator: rule.operator.startsWith('not-') ? 'is-not-empty' : 'is-empty',
          value: '',
        };
      return { ...rule, value };
    }),
    ...(view.interactiveForm && questionIds.size
      ? {
          interactiveForm: {
            ...view.interactiveForm,
            pages: view.interactiveForm.pages.map((page) => ({
              ...page,
              visibleWhen: page.visibleWhen.map(rename),
              blocks: page.blocks.map((block) => ({
                ...block,
                visibleWhen: block.visibleWhen.map(rename),
              })),
            })),
          },
        }
      : {}),
  };
}

export function invalidViewDependencies(
  views: readonly View[],
  fields: readonly PropertyDefinition[],
): string[] {
  const byKey = new Map(fields.map((field) => [field.key, field]));
  const errors: string[] = [];
  for (const view of views) {
    if (!view.name.trim()) errors.push('Every view needs a name.');
    // Clearing a choice cannot silently turn a form condition into an unconditional question.
    if (
      formRules(view).some(
        (rule) =>
          ['equals', 'not_equals', 'contains'].includes(rule.operator) && !rule.value?.trim(),
      )
    ) {
      errors.push('Choose a new value or remove the empty condition in ' + view.name + '.');
    }
    if (
      (['board', 'matrix', 'chart'].includes(view.kind) && !view.groupBy) ||
      (view.kind === 'matrix' && !view.rowBy)
    )
      errors.push(view.name + ' needs a grouping field for each axis.');
    if (['calendar', 'timeline'].includes(view.kind) && !view.dateProperty)
      errors.push(view.name + ' needs a date field.');
    if (view.kind === 'chart' && view.measure === 'sum' && !view.measureProperty)
      errors.push(view.name + ' needs a field to total.');
    const keys = new Set([
      ...view.columns,
      view.groupBy,
      view.rowBy,
      view.dateProperty,
      view.endDateProperty,
      view.doneProperty,
      view.coverProperty,
      view.measureProperty,
      view.chart?.splitBy,
      view.graph?.colorBy,
      view.sortBy,
      ...(view.sorts ?? []).map((sort) => sort.property),
      ...(view.aggregates ?? []).map((a) => a.property),
      ...questions(view).map((block) => block.propertyKey),
      ...(view.kind === 'query' ? [] : conditions(view).map((rule) => rule.property)),
    ]);
    for (const key of keys) {
      if (
        !key ||
        key.startsWith('$') ||
        key === 'title' ||
        (view.kind === 'drive' && ['kind', 'size', 'modified'].includes(key))
      )
        continue;
      const field = byKey.get(key);
      if (!field || !canReplaceViewField(view, key, field))
        errors.push(view.name + ' needs a compatible field for ' + key + '.');
    }
  }
  return errors;
}
