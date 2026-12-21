import {
  removeViewSpecSchema,
  updateViewSpecSchema,
  type UpdateViewPatch,
} from '../spec/update-view.js';
import { supportsViewFilters } from '../spec/view.js';
import { applyViewPatch, filterKey, placeView } from '../compile/view-patch.js';
import { mergeProperties } from '../vocabulary/merge-properties.js';
import { isDateShaped, TYPE_GROUP_KEY } from '../vocabulary/property-types.js';
import type { StructureProperty } from '../types.js';
import type { Problem, ValidationContext, ValidationReport } from './report.js';
import { refuseViews } from './view-rules.js';
import { isRealCalendarDay } from './values.js';

const common = ['name', 'position', 'makeDefault', 'hideDocument'];
/** The one-entry forms are valid wherever the whole list they change is. */
const listOf: Readonly<Record<string, string>> = {
  addColumns: 'columns',
  removeColumns: 'columns',
  addFilters: 'filters',
  removeFilters: 'filters',
};
const perKind: Readonly<Record<string, readonly string[]>> = {
  list: ['columns', 'groupBy', 'groupOrder'],
  board: ['groupBy', 'groupOrder'],
  calendar: ['dateProperty', 'endDateProperty', 'mode'],
  timeline: ['dateProperty', 'endDateProperty', 'mode'],
  gallery: ['columns', 'coverProperty', 'cardSize'],
  sheet: ['columns'],
  form: ['columns', 'mode'],
  interactive_form: ['mode'],
  query: [],
  chart: ['groupBy', 'groupOrder', 'measure', 'measureProperty', 'chart'],
  habit_tracker: [],
  checklist: ['columns', 'doneProperty'],
  matrix: ['columns', 'groupBy', 'groupOrder', 'rowBy'],
  outline: [],
  properties: [],
  chat: [],
  custom: ['program'],
  graph: ['graph'],
  drive: ['layout'],
};

function report(problems: Problem[], warnings: Problem[] = []): ValidationReport {
  return {
    ok: problems.length === 0,
    problems,
    warnings,
    stats: { fields: 0, views: 1, entries: 0 },
  };
}

function checkReferences(
  patch: UpdateViewPatch,
  effective: readonly StructureProperty[],
  problems: Problem[],
): void {
  const keys = new Set(effective.map((property) => property.key));
  const reference = (
    key: string | null | undefined,
    path: string,
    special: readonly string[] = [],
  ) => {
    if (key != null && !keys.has(key) && !special.includes(key)) {
      problems.push({
        path,
        code: 'unknown-field',
        message: `'${key}' is not an exact effective field key on this item.`,
      });
    }
  };
  for (const field of [
    'groupBy',
    'dateProperty',
    'endDateProperty',
    'sortBy',
    'coverProperty',
    'measureProperty',
    'doneProperty',
    'rowBy',
  ] as const) {
    reference(
      patch[field],
      `patch.${field}`,
      field === 'groupBy' ? [TYPE_GROUP_KEY] : field === 'sortBy' ? ['title'] : [],
    );
  }
  for (const list of ['columns', 'addColumns'] as const)
    patch[list]?.forEach((key, index) => {
      reference(key, `patch.${list}[${String(index)}]`, ['title']);
    });
  reference(patch.chart?.splitBy, 'patch.chart.splitBy');
  reference(patch.graph?.colorBy, 'patch.graph.colorBy');
  for (const list of ['filters', 'addFilters'] as const)
    patch[list]?.forEach((entry, index) => {
      const conditions = 'any' in entry ? entry.any : [entry];
      conditions.forEach((condition, conditionIndex) => {
        if (!condition.property.startsWith('$'))
          reference(
            condition.property,
            `patch.${list}[${String(index)}]${'any' in entry ? `.any[${String(conditionIndex)}]` : ''}.property`,
          );
      });
    });
  for (const field of ['dateProperty', 'endDateProperty'] as const) {
    const key = patch[field];
    const property = effective.find((candidate) => candidate.key === key);
    if (property !== undefined && !isDateShaped(property.type)) {
      problems.push({
        path: `patch.${field}`,
        code: 'field-type',
        message: `'${key ?? ''}' must be a date property.`,
      });
    }
  }
}

/** Validates against the full current view set, including retained companion and form settings. */
export function validateUpdateView(raw: unknown, context: ValidationContext): ValidationReport {
  const parsed = updateViewSpecSchema.safeParse(raw);
  if (!parsed.success) {
    return report(
      parsed.error.issues.map((issue) => ({
        path: issue.path.map(String).join('.'),
        code: issue.code,
        message: issue.message,
      })),
    );
  }
  const spec = parsed.data;
  const views = context.existing?.views ?? [];
  const target = views.find((view) => view.id === spec.viewId);
  if (target === undefined)
    return report([
      {
        path: 'viewId',
        code: 'unknown-view',
        message: `View '${spec.viewId}' does not exist on this item.`,
      },
    ]);
  const problems: Problem[] = [];
  const warnings: Problem[] = [];
  if (target.kind === 'chart') {
    if (
      spec.patch.filters !== undefined ||
      spec.patch.addFilters !== undefined ||
      spec.patch.removeFilters !== undefined
    ) {
      problems.push({
        path: 'patch.filters',
        code: 'unsupported-setting',
        message:
          'Chart filters cannot be changed here because the current chart does not apply saved filters.',
      });
    } else if (target.filters.length > 0) {
      warnings.push({
        path: 'patch.filters',
        code: 'filters-not-applied',
        message:
          'This chart keeps saved filters that its totals do not apply. The resulting chart totals must not be described as filtered.',
      });
    }
  }
  const allowed = new Set([
    ...common,
    ...(supportsViewFilters(target.kind) ? ['filters', 'sortBy', 'sortDescending'] : []),
    ...(perKind[target.kind] ?? []),
  ]);
  if (perKind[target.kind] === undefined)
    problems.push({
      path: 'viewId',
      code: 'unsupported-view',
      message: `A '${target.kind}' view cannot be refined with this tool.`,
    });
  for (const key of Object.keys(spec.patch)) {
    if (!allowed.has(listOf[key] ?? key))
      problems.push({
        path: `patch.${key}`,
        code: 'view-kind',
        message: `${key} is not valid on a ${target.kind} view.`,
      });
  }
  for (const [whole, add, remove] of [
    ['columns', 'addColumns', 'removeColumns'],
    ['filters', 'addFilters', 'removeFilters'],
  ] as const)
    if (
      spec.patch[whole] !== undefined &&
      (spec.patch[add] !== undefined || spec.patch[remove] !== undefined)
    )
      problems.push({
        path: `patch.${whole}`,
        code: 'conflict',
        message: `Give ${whole} (the whole list) or ${add}/${remove}, not both.`,
      });
  // A removal that names nothing stored means the caller read an older view: say so.
  spec.patch.removeColumns?.forEach((column, index) => {
    if (!target.columns.includes(column))
      problems.push({
        path: `patch.removeColumns[${String(index)}]`,
        code: 'not-found',
        message: `'${column}' is not a column of this view. Its columns: ${target.columns.join(', ') || 'none'}.`,
      });
  });
  const storedFilters = new Set(target.filters.map(filterKey));
  spec.patch.removeFilters?.forEach((entry, index) => {
    if (!storedFilters.has(filterKey(entry)))
      problems.push({
        path: `patch.removeFilters[${String(index)}]`,
        code: 'not-found',
        message:
          'This view has no such filter. Copy property, operator and value exactly from nix_read_structure.',
      });
  });
  const effective = mergeProperties(context.inheritedFields, context.existing?.declared ?? []);
  checkReferences(spec.patch, effective, problems);
  if (target.kind === 'custom' && spec.patch.program !== undefined)
    problems.push(
      ...(context.checkProgram?.(spec.patch.program, effective, 'patch.program') ?? []),
    );
  if (
    spec.patch.columns !== undefined &&
    new Set(spec.patch.columns).size !== spec.patch.columns.length
  )
    problems.push({
      path: 'patch.columns',
      code: 'duplicate',
      message: 'Columns must not contain duplicates.',
    });
  if (
    spec.patch.groupOrder !== undefined &&
    new Set(spec.patch.groupOrder).size !== spec.patch.groupOrder.length
  )
    problems.push({
      path: 'patch.groupOrder',
      code: 'duplicate',
      message: 'Group order must not contain duplicates.',
    });
  const mode = spec.patch.mode;
  if (
    mode !== undefined &&
    mode !== null &&
    ((target.kind === 'calendar' && !['day', 'week', 'month'].includes(mode)) ||
      (target.kind === 'timeline' && !['week', 'month', 'quarter'].includes(mode)) ||
      (['form', 'interactive_form'].includes(target.kind) &&
        !['saved', 'temporary'].includes(mode)))
  )
    problems.push({
      path: 'patch.mode',
      code: 'view-mode',
      message: `The mode '${mode}' is not valid on a ${target.kind} view.`,
    });
  for (const field of ['from', 'to'] as const) {
    const value = spec.patch.chart?.[field];
    if (value != null && !isRealCalendarDay(value))
      problems.push({
        path: `patch.chart.${field}`,
        code: 'date',
        message: `'${value}' is not a real calendar day.`,
      });
  }
  if (spec.patch.position !== undefined && spec.patch.position >= views.length)
    problems.push({
      path: 'patch.position',
      code: 'position',
      message: `position ${String(spec.patch.position)} is out of range; this item has ${String(views.length)} views, so use 0 to ${String(views.length - 1)}.`,
    });
  const updated = applyViewPatch(target, spec);
  if (updated.columns.length > 30)
    problems.push({
      path: 'patch.addColumns',
      code: 'too-many',
      message: 'A view holds at most 30 columns.',
    });
  const reason = refuseViews(
    placeView(views, spec.viewId, updated, undefined),
    effective,
    spec.patch.makeDefault ? spec.viewId : (context.existing?.defaultViewId ?? null),
  );
  if (reason !== null) problems.push({ path: 'patch', code: 'views', message: reason });
  return report(problems, warnings);
}

/** The removal rules: the view must exist, and it may not be the last one. */
export function validateRemoveView(raw: unknown, context: ValidationContext): ValidationReport {
  const parsed = removeViewSpecSchema.safeParse(raw);
  if (!parsed.success) {
    return report(
      parsed.error.issues.map((issue) => ({
        path: issue.path.map(String).join('.'),
        code: issue.code,
        message: issue.message,
      })),
    );
  }
  const views = context.existing?.views ?? [];
  if (!views.some((view) => view.id === parsed.data.viewId))
    return report([
      {
        path: 'viewId',
        code: 'unknown-view',
        message: `View '${parsed.data.viewId}' does not exist on this item.`,
      },
    ]);
  if (views.length === 1)
    return report([
      {
        path: 'viewId',
        code: 'last-view',
        message: `'${views[0]?.name ?? parsed.data.viewId}' is the only view on this item, so it cannot be removed. Add another view first, or leave it.`,
      },
    ]);
  return report([]);
}
