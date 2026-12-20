import {
  removeViewSpecSchema,
  updateViewSpecSchema,
  type RemoveViewSpec,
  type UpdateViewSpec,
} from '../spec/update-view.js';
import type { StructureProperty, StructureView } from '../types.js';
import { validateRemoveView, validateUpdateView } from '../validate/update-view.js';
import { applyViewPatch, placeView } from './view-patch.js';
import type { Step } from './steps.js';

export interface UpdateViewContext {
  itemId: string;
  existing: {
    declared?: readonly StructureProperty[];
    effective: readonly StructureProperty[];
    inherit: boolean;
    views: readonly StructureView[];
    defaultViewId?: string | null;
    hideDocument?: boolean;
    version?: string;
  };
}

/** Carries the full ordered set through the single views command, changing only the target. */
export function compileUpdateView(spec: UpdateViewSpec, context: UpdateViewContext): Step[] {
  const parsed = updateViewSpecSchema.parse(spec);
  const declared = context.existing.declared ?? [];
  const declaredKeys = new Set(declared.map((field) => field.key));
  const report = validateUpdateView(parsed, {
    inheritedFields: context.existing.effective.filter((field) => !declaredKeys.has(field.key)),
    existing: { ...context.existing, declared: [...declared], views: [...context.existing.views] },
    today: '',
  });
  if (!report.ok) throw new Error(report.problems.map((problem) => problem.message).join(' '));
  const target = context.existing.views.find((view) => view.id === parsed.viewId);
  if (target === undefined) throw new Error(`View '${parsed.viewId}' does not exist on this item.`);
  const updated = applyViewPatch(target, parsed);
  const [step] = viewSetStep(
    context,
    target.id,
    placeView(context.existing.views, target.id, updated, parsed.patch.position),
  );
  if (step?.kind !== 'replaceViewSetup') return [];
  const hideDocument = parsed.patch.hideDocument ?? step.hideDocument ?? false;
  const defaultViewId = parsed.patch.makeDefault ? target.id : (step.defaultViewId ?? null);
  return [
    {
      ...step,
      hideDocument,
      // As Core does when asked to hide the body: a body that opened first gives way to a view.
      defaultViewId:
        parsed.patch.hideDocument === true && defaultViewId === 'document'
          ? (step.views[0]?.id ?? null)
          : defaultViewId,
    },
  ];
}

function viewSetStep(context: UpdateViewContext, viewId: string, views: StructureView[]): Step[] {
  return [
    {
      kind: 'replaceViewSetup',
      itemId: context.itemId,
      viewId,
      schema: { properties: [], inherit: context.existing.inherit },
      originalPropertyKeys: [],
      views,
      viewUpdate: true,
      defaultViewId:
        context.existing.defaultViewId === undefined ? 'document' : context.existing.defaultViewId,
      hideDocument: context.existing.hideDocument ?? false,
      ...(context.existing.version === undefined
        ? {}
        : { expectedVersion: context.existing.version }),
    },
  ];
}

/** The same single views command with the target left out; `removed` marks it for the card. */
export function compileRemoveView(spec: RemoveViewSpec, context: UpdateViewContext): Step[] {
  const parsed = removeViewSpecSchema.parse(spec);
  const declared = context.existing.declared ?? [];
  const declaredKeys = new Set(declared.map((field) => field.key));
  const report = validateRemoveView(parsed, {
    inheritedFields: context.existing.effective.filter((field) => !declaredKeys.has(field.key)),
    existing: { ...context.existing, declared: [...declared], views: [...context.existing.views] },
    today: '',
  });
  if (!report.ok) throw new Error(report.problems.map((problem) => problem.message).join(' '));
  const views = context.existing.views.filter((view) => view.id !== parsed.viewId);
  const [step] = viewSetStep(context, parsed.viewId, views);
  if (step?.kind !== 'replaceViewSetup') return [];
  return [
    {
      ...step,
      viewRemoved: true,
      defaultViewId: afterRemoval(context, parsed.viewId, views),
    },
  ];
}

/** The default once `removedId` is gone: another view opens, or the body when it may show. */
export function afterRemoval(
  context: UpdateViewContext,
  removedId: string,
  remaining: readonly StructureView[],
): string | null {
  const current =
    context.existing.defaultViewId === undefined ? 'document' : context.existing.defaultViewId;
  if (current !== removedId) return current;
  return context.existing.hideDocument === true ? (remaining[0]?.id ?? null) : 'document';
}
