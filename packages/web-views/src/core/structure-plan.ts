import type { structure } from '@nix/api-client';
import {
  toViewRequest,
  DOCUMENT_VIEW,
  type PropertyDefinition,
  type View,
} from '@nix/web-collections/core/container-model';
import type { ContainerData } from '@nix/web-collections/core/use-container';
import { invalidViewDependencies, remapViewChoices } from './view-dependencies';

export interface DraftData {
  readonly fills: Readonly<Record<string, unknown>>;
  readonly fields: readonly PropertyDefinition[];
  readonly views: readonly View[];
  readonly inherit: boolean;
  readonly defaultView: string;
  readonly hideDocument: boolean;
  readonly migrations: readonly structure.FieldMigration[];
}
export function settingsOf(c: ContainerData): DraftData {
  return {
    fields: c.schema?.declared ?? [],
    inherit: c.schema?.inherit ?? true,
    views: c.views?.views ?? [],
    defaultView: c.views?.default ?? DOCUMENT_VIEW,
    hideDocument: c.views?.hideDocument ?? false,
    migrations: [],
    fills: {},
  };
}
function schema(d: DraftData) {
  return {
    inherit: d.inherit,
    properties: d.fields.map((field) => ({
      ...field,
      options: [...field.options],
      choiceSource: field.choiceSource ?? null,
    })),
  };
}
function checkFields(d: DraftData): string | null {
  const keys = new Set<string>();
  for (const field of d.fields) {
    if (!field.key || !field.label.trim()) return 'Give each field a name.';
    if (keys.has(field.key))
      return 'Choose a different name for “' + field.label + '”. That key is already in use.';
    keys.add(field.key);
    if (field.choiceSource?.itemId === '')
      return 'Choose a source note for ' + field.label + ' before saving.';
    if (field.type === 'select' || field.type === 'multi_select') {
      const fill = d.fills[field.key];
      if (
        fill != null &&
        !field.choiceSource &&
        (Array.isArray(fill) ? fill : [fill]).some(
          (value: unknown) => typeof value !== 'string' || !field.options.includes(value),
        )
      )
        return 'Choose a current option to fill empty ' + field.label + ' values.';
      if (!field.options.length && !field.choiceSource)
        return field.label + ' needs at least one choice.';
      if (
        field.options.some((v) => !v.trim()) ||
        new Set(field.options).size !== field.options.length
      )
        return 'Give each choice in ' + field.label + ' a distinct name.';
    }
  }
  for (const { key, from, to } of d.migrations) {
    const field = d.fields.find((f) => f.key === key);
    if (!field || from === to || (to === null ? field.required : !field.options.includes(to)))
      return 'Choose a replacement for “' + from + '” in ' + (field?.label ?? key) + '.';
  }
  return null;
}
export function describePlan(
  base: DraftData,
  d: DraftData,
  inherited: readonly PropertyDefinition[],
  version: string | null,
): {
  effectiveFields: readonly PropertyDefinition[];
  resolvedViews: readonly View[];
  refusal: string | null;
  changes: readonly string[];
  request: structure.StructurePlan;
} {
  const changes: string[] = [];
  for (const [key, value] of Object.entries(d.fills)) {
    const name = d.fields.find((f) => f.key === key)?.label ?? key;
    changes.push('Fill empty ' + name + ' values with ' + JSON.stringify(value));
  }
  const byKey = new Map(d.fields.map((f) => [f.key, f]));
  const effectiveFields = d.inherit
    ? [...d.fields, ...inherited.filter((f) => !byKey.has(f.key))]
    : d.fields;
  const maps = new Map<string, Map<string, string | null>>();
  for (const { key, from, to } of d.migrations) {
    const group = maps.get(key) ?? new Map<string, string | null>();
    group.set(from, to);
    maps.set(key, group);
    changes.push(
      to === null
        ? 'Clear “' + from + '” in ' + (byKey.get(key)?.label ?? key)
        : 'Change “' + from + '” to “' + to + '” in ' + (byKey.get(key)?.label ?? key),
    );
  }
  let resolvedViews = d.views;
  for (const [key, replacements] of maps)
    resolvedViews = resolvedViews.map((v) => remapViewChoices(v, key, replacements));
  for (const f of base.fields) {
    const next = byKey.get(f.key);
    if (!next) {
      changes.push('Remove ' + f.label + ' and retain stored values.');
      continue;
    }
    if (f.label !== next.label) changes.push('Rename ' + f.label + ' to ' + next.label);
    if (f.type !== next.type)
      changes.push('Change ' + next.label + ' from ' + f.type + ' to ' + next.type);
    if (f.required !== next.required)
      changes.push('Make ' + next.label + (next.required ? ' required' : ' optional'));
    if (!!f.unique !== !!next.unique)
      changes.push(
        next.unique
          ? 'Require distinct values for ' + next.label
          : 'Allow duplicate values for ' + next.label,
      );
    if (!maps.has(f.key) && JSON.stringify(f.options) !== JSON.stringify(next.options))
      changes.push('Update choices for ' + next.label);
    if (
      f.expression !== next.expression ||
      f.aggregate !== next.aggregate ||
      f.source !== next.source ||
      JSON.stringify(f.choiceSource) !== JSON.stringify(next.choiceSource)
    )
      changes.push('Update configuration for ' + next.label);
  }
  for (const f of d.fields)
    if (!base.fields.some((b) => b.key === f.key)) changes.push('Add ' + (f.label || 'a field'));
  const previousOrder = base.fields.filter((f) => byKey.has(f.key)).map((f) => f.key);
  if (
    d.fields.filter((f) => previousOrder.includes(f.key)).some((f, i) => previousOrder[i] !== f.key)
  )
    changes.push('Reorder fields');
  if (base.inherit !== d.inherit)
    changes.push(d.inherit ? 'Use inherited fields' : 'Ignore inherited fields');
  for (const v of base.views)
    if (!d.views.some((n) => n.id === v.id)) changes.push('Remove ' + v.name + ' view');
  resolvedViews.forEach((v, i) => {
    const prior = base.views.find((b) => b.id === v.id);
    if (!prior) changes.push('Add ' + v.name + ' view');
    else if (JSON.stringify(prior) !== JSON.stringify(v))
      changes.push('Update ' + v.name + ' view');
    else if (base.views[i]?.id !== v.id)
      changes.push('Move ' + v.name + ' to position ' + String(i + 1));
  });
  if (d.defaultView !== base.defaultView)
    changes.push(
      'Open ' + (d.views.find((v) => v.id === d.defaultView)?.name ?? 'Document') + ' by default',
    );
  if (d.hideDocument !== base.hideDocument)
    changes.push(d.hideDocument ? 'Hide the document tab' : 'Show the document tab');
  const existing = new Set(invalidViewDependencies(base.views, [...base.fields, ...inherited]));
  const refusal =
    checkFields(d) ??
    invalidViewDependencies(resolvedViews, effectiveFields).find(
      (problem) => !existing.has(problem),
    ) ??
    null;
  const request: structure.StructurePlan = {
    baseSchema: schema(base),
    schema: schema(d),
    choices: d.migrations,
    fills: d.fills,
    views: {
      views: resolvedViews.map(toViewRequest),
      default: d.defaultView,
      hideDocument: d.hideDocument,
      expectedVersion: version,
    },
  };
  return { effectiveFields, resolvedViews, refusal, changes, request };
}
