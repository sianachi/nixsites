import { z } from 'zod';

import { browserSessionStorage, readStoredJson } from '@nix/web-foundation/lib/browser-storage';
import {
  PropertyDefinitionSchema,
  ViewSchema,
  uniqueIdentifier,
  isFilterGroup,
  type PropertyDefinition,
  type View,
} from '@nix/web-collections/core/container-model';
import {
  canChartBy,
  canGroupBy,
  canSectionBy,
  isDateShaped,
  valueShapeOf,
} from '@nix/web-collections/core/property-types';
import { normalizeChartView } from '../chart/chart-options';
import { repairViewField } from '../core/view-dependencies';
import { validateInteractiveForm } from '../form/interactive-form-rules';
import {
  findStructuredRecipe,
  viewForRecipe,
  type StructuredRecipe,
  type StructuredRecipeId,
} from './structured-recipes';

export interface StudioDraft {
  readonly title: string;
  readonly properties: readonly PropertyDefinition[];
  readonly view: View;
  readonly companionKind: string | null;
  readonly companionView: View | null;
  readonly companionViewId: string;
  readonly companionPlacement: 'below' | 'beside';
  readonly publish: boolean;
}

export type StudioIntent = 'create' | 'add' | 'edit';

export const STEPS = [
  { id: 'basics', label: 'Basics', detail: 'Name and fields' },
  { id: 'options', label: 'Options', detail: 'View, companion and sharing' },
] as const;

const StudioDraftSchema = z.object({
  title: z.string(),
  properties: z.array(PropertyDefinitionSchema),
  view: ViewSchema,
  companionKind: z.string().nullable(),
  companionView: ViewSchema.nullable().default(null),
  companionViewId: z.string(),
  companionPlacement: z.enum(['below', 'beside']),
  publish: z.boolean(),
});

function requireStructuredRecipe(id: StructuredRecipeId): StructuredRecipe {
  const recipe = findStructuredRecipe(id);
  if (recipe === null) {
    throw new Error(`The ${id} creation recipe is required.`);
  }
  return recipe;
}

export const FALLBACK_RECIPE: StructuredRecipe = requireStructuredRecipe('board');

export function draftFor(recipe: StructuredRecipe): StudioDraft {
  const properties = recipe.properties.map((property) => ({
    ...property,
    options: [...property.options],
  }));
  const view = viewForRecipe(recipe, properties);
  const companionViewId = `${view.id}-companion`;
  const companionKind = recipe.viewKind === 'interactive_form' ? 'list' : null;
  return {
    title: recipe.defaultTitle,
    properties,
    view,
    companionKind,
    companionView: null,
    companionViewId,
    companionPlacement: 'below',
    publish: false,
  };
}

export function mergedFields(
  nearer: readonly PropertyDefinition[],
  farther: readonly PropertyDefinition[],
): readonly PropertyDefinition[] {
  const keys = new Set(nearer.map((field) => field.key));
  return [...nearer, ...farther.filter((field) => !keys.has(field.key))];
}

function fitsSlot(kind: string, type: string, expected: string): boolean {
  switch (kind) {
    case 'chart':
      return canChartBy(type);
    case 'matrix':
      return canSectionBy(type);
    case 'calendar':
    case 'timeline':
      return isDateShaped(type);
    case 'checklist':
      return valueShapeOf(type) === 'checkbox';
    default:
      return type === expected;
  }
}

/**
 * Build bindings from the effective schema, but submit only newly declared fields. Existing
 * columns are sufficient for lists and sheets. A response must match by name as well as type:
 * a random text property (e.g. Owner) is not a safe destination for a public response.
 */
export function draftToAdd(
  recipe: StructuredRecipe,
  fields: readonly PropertyDefinition[],
  views: readonly View[],
): StudioDraft {
  const initial = draftFor(recipe);
  const kind = recipe.viewKind;
  const occupied = new Set(fields.map((field) => field.key));
  const used = new Set<string>();
  const additions: PropertyDefinition[] = [];
  const bindings: PropertyDefinition[] = [];
  if (kind === 'list' || kind === 'sheet') {
    bindings.push(...fields);
  } else {
    for (const [index, slot] of initial.properties.entries()) {
      const usable = fields.filter(
        (field) => !used.has(field.key) && fitsSlot(kind, field.type, slot.type),
      );
      const matching =
        usable.find((field) => field.key === slot.key) ??
        usable.find((field) => field.label.toLowerCase() === slot.label.toLowerCase()) ??
        (kind === 'timeline'
          ? usable.find((field) => field.type === (index === 0 ? 'start_date' : 'due_date'))
          : undefined);
      // Keep an exact match for the other axis (e.g. Importance) when choosing the first.
      const later = initial.properties.slice(index + 1);
      const candidates = usable.filter(
        (candidate) => !later.some((other) => candidate.key === other.key),
      );
      const field =
        matching ??
        (kind === 'form' || kind === 'interactive_form'
          ? undefined
          : (candidates.find((candidate) => candidate.type === slot.type) ??
            candidates[0] ??
            (kind === 'timeline' ? usable[0] : undefined)));
      if (field !== undefined) {
        bindings.push(field);
        used.add(field.key);
      } else if (kind !== 'gallery' && !(kind === 'timeline' && bindings.length > 0)) {
        const key = uniqueIdentifier(slot.key, occupied);
        occupied.add(key);
        const addition =
          key === slot.key
            ? slot
            : { ...slot, key, label: slot.label + ' ' + key.slice(slot.key.length + 1) };
        additions.push(addition);
        bindings.push(addition);
      }
    }
  }
  const taken = new Set(views.map((view) => view.id));
  const view = normalizeChartView(viewForRecipe(recipe, bindings), bindings);
  const id = uniqueIdentifier(view.id, taken);
  taken.add(id);
  return {
    ...initial,
    title: recipe.defaultViewName,
    properties: additions,
    view: { ...view, id },
    companionViewId: uniqueIdentifier(id + '-companion', taken),
  };
}

export function draftKey(recipe: StructuredRecipe, scope: string): string {
  return `nix:create:${recipe.id}:${scope}`;
}

export function readDraft(recipe: StructuredRecipe, scope: string): StudioDraft | null {
  const saved = readStoredJson<StudioDraft | null>(
    browserSessionStorage(),
    draftKey(recipe, scope),
    StudioDraftSchema,
    null,
  );
  return saved?.view.kind === recipe.viewKind ? saved : null;
}

function createCompanionView(
  kind: string,
  id: string,
  properties: readonly PropertyDefinition[],
): View {
  const firstSelect = properties.find((property) => property.type === 'select');
  const firstDate = properties.find((property) => isDateShaped(property.type));
  const firstImage = properties.find((property) => property.type === 'image');
  return {
    id,
    name: kind === 'sheet' ? 'Responses' : 'Companion',
    kind,
    columns: ['title', ...properties.map((property) => property.key)],
    groupBy: kind === 'board' ? (firstSelect?.key ?? null) : null,
    groupOrder: kind === 'board' ? [...(firstSelect?.options ?? [])] : [],
    dateProperty: kind === 'calendar' || kind === 'timeline' ? (firstDate?.key ?? null) : null,
    sortBy: null,
    sortDescending: false,
    mode: kind === 'calendar' ? 'week' : kind === 'timeline' ? 'month' : null,
    coverProperty: kind === 'gallery' ? (firstImage?.key ?? null) : null,
    endDateProperty: null,
    cardSize: kind === 'gallery' ? 'medium' : null,
    layout: kind === 'drive' ? 'list' : null,
    filters: [],
    companionViewId: null,
    companionPlacement: null,
    interactiveForm: null,
  };
}

export function companionView(
  draft: StudioDraft,
  existingProperties: readonly PropertyDefinition[] = [],
): View | null {
  if (draft.companionKind === null) return null;
  if (draft.companionView?.kind === draft.companionKind) return draft.companionView;
  return createCompanionView(
    draft.companionKind,
    draft.companionViewId,
    mergedFields(draft.properties, existingProperties),
  );
}

export function compiledViews(
  draft: StudioDraft,
  existingProperties: readonly PropertyDefinition[] = [],
): readonly View[] {
  const companion = companionView(draft, existingProperties);
  const primary = {
    ...draft.view,
    companionViewId: companion?.id ?? null,
    companionPlacement: companion === null ? null : draft.companionPlacement,
  };
  return companion === null ? [primary] : [primary, companion];
}

/**
 * The views a newly created item starts with: what was designed, plus a Properties view of its
 * subitems. Only for a new item; adding or editing a view on an existing one never calls this.
 */
export function newItemViews(draft: StudioDraft): readonly View[] {
  const views = compiledViews(draft);
  const recipe = findStructuredRecipe('properties');
  if (recipe === null || draft.view.kind === recipe.viewKind) return views;
  const taken = new Set(views.map((view) => view.id));
  const extra = viewForRecipe(recipe, []);
  return taken.has(extra.id) ? views : [...views, extra];
}

/**
 * Only new fields have editable keys. Carry their bindings through a rename without restoring
 * hidden columns or resetting a manually selected grouping, cover, or range on unrelated edits.
 */
export function refreshViewProperties(
  original: View,
  properties: readonly PropertyDefinition[],
  existingProperties: readonly PropertyDefinition[] = [],
  previous: readonly PropertyDefinition[] = [],
): View {
  const fields = mergedFields(properties, existingProperties);
  const keys = new Set(fields.map((field) => field.key));
  const oldKeys = new Set(previous.map((field) => field.key));
  const renamed = new Map<string, string>();
  if (previous.length === properties.length) {
    previous.forEach((field, index) => {
      const replacement = properties[index];
      if (!keys.has(field.key) && replacement) renamed.set(field.key, replacement.key);
    });
  }
  // Only a removed draft field can invalidate its optional sorts, filters and columns.
  // Unrelated keys may be built-ins absent from the schema, and must survive an edit.
  const removed = previous.filter((field) => !keys.has(field.key) && !renamed.has(field.key));
  const view = removed.reduce(
    (current, field) => repairViewField(current, field.key, null),
    original,
  );
  const key = (k: string): string => renamed.get(k) ?? k;
  const binding = (k: string | null | undefined): string | null => (k == null ? null : key(k));
  const visible = view.columns.map(key).filter((k) => !removed.some((field) => field.key === k));
  if (view.kind !== 'checklist') {
    for (const field of properties) {
      if (
        !oldKeys.has(field.key) &&
        !visible.includes(field.key) &&
        previous.length !== properties.length
      )
        visible.push(field.key);
    }
  }
  function choose(
    selected: string | null,
    accepts: (type: string) => boolean,
    exclude?: string | null,
  ): PropertyDefinition | undefined {
    const compatible = fields.filter((field) => field.key !== exclude && accepts(field.type));
    return compatible.find((field) => field.key === selected) ?? compatible[0];
  }
  const next: View = {
    ...view,
    columns: visible,
    groupBy: binding(view.groupBy),
    ...(view.graph ? { graph: { ...view.graph, colorBy: binding(view.graph.colorBy) } } : {}),
    sortBy: binding(view.sortBy),
    sorts: view.sorts?.map((sort) => ({ ...sort, property: key(sort.property) })) ?? [],
    aggregates:
      view.aggregates?.map((entry) => ({ ...entry, property: key(entry.property) })) ?? [],
    filters: view.filters.map((rule) =>
      isFilterGroup(rule)
        ? {
            ...rule,
            any: rule.any.map((condition) => ({ ...condition, property: key(condition.property) })),
          }
        : { ...rule, property: key(rule.property) },
    ),
  };
  switch (view.kind) {
    case 'board':
    case 'matrix': {
      const axis = choose(next.groupBy, view.kind === 'matrix' ? canSectionBy : canGroupBy);
      const priorOptions = previous.find((field) => field.key === view.groupBy)?.options;
      const followsOptions =
        priorOptions?.length === view.groupOrder.length &&
        priorOptions.every((v, i) => view.groupOrder[i] === v);
      const groupOrder =
        axis?.key !== next.groupBy || followsOptions ? [...(axis?.options ?? [])] : view.groupOrder;
      const rowBy =
        view.kind === 'matrix'
          ? (choose(binding(view.rowBy), canSectionBy, axis?.key)?.key ?? null)
          : null;
      return { ...next, groupBy: axis?.key ?? null, groupOrder, rowBy };
    }
    case 'calendar':
    case 'timeline': {
      const dateProperty = choose(binding(view.dateProperty), isDateShaped)?.key ?? null;
      const end = binding(view.endDateProperty);
      const endDateProperty = fields.some(
        (field) => field.key === end && end !== dateProperty && isDateShaped(field.type),
      )
        ? end
        : null;
      return { ...next, dateProperty, endDateProperty };
    }
    case 'gallery':
      return {
        ...next,
        coverProperty:
          view.coverProperty === null
            ? null
            : (choose(binding(view.coverProperty), (type) => type === 'image')?.key ?? null),
      };
    case 'checklist':
      return {
        ...next,
        doneProperty:
          choose(binding(view.doneProperty), (type) => valueShapeOf(type) === 'checkbox')?.key ??
          null,
      };
    case 'chart':
      return normalizeChartView(
        {
          ...next,
          groupBy: choose(next.groupBy, canChartBy)?.key ?? null,
          measureProperty: binding(view.measureProperty),
          chart: view.chart ? { ...view.chart, splitBy: binding(view.chart.splitBy) } : null,
        },
        fields,
      );
    case 'interactive_form': {
      const form = view.interactiveForm;
      if (!form) return next;
      const pages = form.pages.map((page) => ({
        ...page,
        blocks: page.blocks.map((block) => {
          const propertyKey = binding(block.propertyKey);
          const old = previous.find((field) => field.key === block.propertyKey);
          const current = fields.find((field) => field.key === propertyKey);
          if (!old || !current) return block;
          return {
            ...block,
            propertyKey,
            text: block.text === old.label ? current.label : block.text,
            required: block.required === old.required ? current.required : block.required,
          };
        }),
      }));
      return { ...next, interactiveForm: { ...form, pages } };
    }
    default:
      return next;
  }
}

export function validateStep(
  step: number,
  draft: StudioDraft,
  existingProperties: readonly PropertyDefinition[] = [],
): string | null {
  return step === 0
    ? validateFields(draft, existingProperties)
    : validateDraft(draft, existingProperties);
}

function validateFields(
  draft: StudioDraft,
  existingProperties: readonly PropertyDefinition[],
): string | null {
  if (draft.title.trim().length === 0) return 'Enter a name.';
  const keys = new Set(existingProperties.map((property) => property.key));
  for (const property of draft.properties) {
    if (property.key.length === 0 || property.label.trim().length === 0)
      return 'Every field needs a name.';
    if (keys.has(property.key))
      return `More than one field uses “${property.label}”. Give each field a distinct name.`;
    keys.add(property.key);
    if (
      (property.type === 'select' || property.type === 'multi_select') &&
      !property.choiceSource
    ) {
      if (property.options.length === 0) return `${property.label} needs at least one option.`;
      if (new Set(property.options).size !== property.options.length)
        return `Give each ${property.label} option a different name.`;
    }
  }
  return null;
}

function validateBindings(view: View, fields: readonly PropertyDefinition[]): string | null {
  const has = (key: string | null | undefined, accepts: (type: string) => boolean): boolean =>
    fields.some((field) => field.key === key && accepts(field.type));
  if (view.kind === 'board' && !has(view.groupBy, canGroupBy))
    return 'A board needs a select field for its columns.';
  if (
    view.kind === 'matrix' &&
    (!has(view.groupBy, canSectionBy) ||
      !has(view.rowBy, canSectionBy) ||
      view.groupBy === view.rowBy)
  )
    return 'Choose different select or checkbox fields for rows and columns.';
  if (view.kind === 'calendar' || view.kind === 'timeline') {
    if (!has(view.dateProperty, isDateShaped)) return `${view.name} needs a date field.`;
    if (
      view.endDateProperty !== null &&
      (!has(view.endDateProperty, isDateShaped) || view.dateProperty === view.endDateProperty)
    )
      return 'Choose a different date for the end, or leave it empty.';
  }
  if (
    view.kind === 'gallery' &&
    view.coverProperty !== null &&
    !has(view.coverProperty, (type) => type === 'image')
  )
    return 'Choose a picture field for the cover, or leave it empty.';
  if (view.kind === 'chart') {
    if (!has(view.groupBy, canChartBy)) return 'Choose a field to group the chart by.';
    if (
      view.measure === 'sum' &&
      !has(view.measureProperty, (type) => valueShapeOf(type) === 'number')
    )
      return 'Choose a numeric field to total.';
  }
  if (view.kind === 'checklist') {
    const tickable = (type: string): boolean => valueShapeOf(type) === 'checkbox';
    if (
      view.doneProperty == null
        ? !has('done', tickable) && !fields.some((field) => field.type === 'completion')
        : !has(view.doneProperty, tickable)
    )
      return 'Choose a checkbox or completion field for this checklist.';
  }
  if (view.kind === 'interactive_form') {
    if (!view.interactiveForm) return 'An interactive form needs a form definition.';
    return validateInteractiveForm(view.interactiveForm, fields);
  }
  return null;
}

export function validateDraft(
  draft: StudioDraft,
  existingProperties: readonly PropertyDefinition[] = [],
): string | null {
  const fields = mergedFields(draft.properties, existingProperties);
  const problem = validateFields(draft, existingProperties) ?? validateBindings(draft.view, fields);
  if (problem) return problem;
  const companion = companionView(draft, existingProperties);
  return companion === null ? null : validateBindings(companion, fields);
}
