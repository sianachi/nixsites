import type { PropertyDefinition } from '@nix/web-collections/core/container-model';
import type { StudioDraft, StudioIntent } from './creation-studio-model';
import { STRUCTURED_RECIPES, type StructuredRecipeId } from './structured-recipes';

/** The arrangement each recipe can change in its second step. */
export const STUDIO_OPTIONS: Record<StructuredRecipeId, string> = {
  board: 'Columns and cards',
  calendar: 'Dates and layout',
  timeline: 'Dates and scale',
  gallery: 'Covers and cards',
  sheet: 'Columns and order',
  list: 'Fields and order',
  form: 'Response mode',
  'interactive-form': 'Pages and sharing',
  query: 'Companion view',
  chart: 'Measure and groups',
  drive: 'File layout',
  'habit-tracker': 'Opening habits',
  checklist: 'Completion field',
  matrix: 'Rows and columns',
  outline: 'Opening items',
  properties: 'Opening items',
  graph: 'Connections',
};

function count(length: number, noun: string): string {
  return `${String(length)} ${noun}${length === 1 ? '' : 's'}`;
}

function arrangement(draft: StudioDraft, existing: readonly PropertyDefinition[]): string {
  const { view } = draft;
  const label = (key: string | null | undefined): string =>
    draft.properties.find((field) => field.key === key)?.label ??
    existing.find((field) => field.key === key)?.label ??
    (key === 'title' ? 'Title' : 'the selected field');
  switch (view.kind) {
    case 'board':
      return `Groups cards by ${label(view.groupBy)}.`;
    case 'calendar':
    case 'timeline':
      return `Opens in ${view.mode ?? (view.kind === 'calendar' ? 'week' : 'month')} view using ${label(view.dateProperty)}${view.endDateProperty ? ` through ${label(view.endDateProperty)}` : ''}.`;
    case 'chart':
      return `${view.measure === 'sum' ? `Totals ${label(view.measureProperty)}` : 'Counts items'} by ${label(view.groupBy)}.`;
    case 'matrix':
      return `Rows by ${label(view.rowBy)}, columns by ${label(view.groupBy)}.`;
    case 'query':
      return view.filters.length === 0
        ? 'Finds all readable items.'
        : `Finds matches using ${count(view.filters.length, 'rule')}.`;
    case 'interactive_form':
      return draft.publish ? 'Publishes a public response link.' : 'No new public link.';
    case 'form':
      return view.mode === 'temporary' ? 'Starts in temporary mode.' : 'Starts in save mode.';
    case 'checklist':
      return view.doneProperty ? `Tracks completion with ${label(view.doneProperty)}.` : '';
    case 'gallery':
      return view.coverProperty
        ? `Uses ${label(view.coverProperty)} for covers.`
        : 'No cover field.';
    case 'list':
    case 'sheet':
      return view.sortBy
        ? `Sorts by ${label(view.sortBy)} in ${view.sortDescending ? 'descending' : 'ascending'} order.`
        : '';
    case 'drive':
      return view.layout === 'grid' ? 'Displays files in a grid.' : 'Lists files.';
    default:
      return '';
  }
}

/** Describe the proposed write, independent of whether the preview shows sample or real items. */
export function studioImpact(
  draft: StudioDraft,
  intent: StudioIntent,
  existing: readonly PropertyDefinition[],
): string {
  const companion = STRUCTURED_RECIPES.find((entry) => entry.viewKind === draft.companionKind);
  const fields = draft.properties;
  const added =
    fields.length <= 3
      ? fields.map((field) => field.label).join(', ')
      : count(fields.length, 'field');
  return [
    arrangement(draft, existing),
    fields.length === 0
      ? 'No new fields.'
      : `Adds ${added}${fields.length <= 3 ? ` as ${fields.length === 1 ? 'a new field' : 'new fields'}` : ''}.`,
    companion ? `Shows ${companion.label} ${draft.companionPlacement} the main view.` : '',
    intent === 'create' && draft.view.kind !== 'properties' ? 'Includes a Properties view.' : '',
  ]
    .filter(Boolean)
    .join(' ');
}
