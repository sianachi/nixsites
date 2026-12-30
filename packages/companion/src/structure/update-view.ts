import { structure, views, type NixClient } from '@nix/api-client';
import {
  compileRemoveView,
  compileUpdateView,
  removeViewSpecSchema,
  updateViewSpecSchema,
  validateSpec,
  type RemoveViewSpec,
  type UpdateViewSpec,
  type StructureProperty,
  type StructureView,
  type Step,
} from '@nix/structure-spec';
import type { CompanionPorts } from '../ports.js';
import { checkCustomProgram } from '../custom-program.js';
import { WorkspaceToolRefusal } from '../tool-args.js';
import { toViewRequest } from './create-structured.js';
import { parseStructureView } from './view-configuration.js';

export function compile(
  spec: UpdateViewSpec,
  context: {
    itemId: string;
    existing: {
      declared: StructureProperty[];
      effective: StructureProperty[];
      inherit: boolean;
      views: StructureView[];
      defaultViewId?: string;
      hideDocument?: boolean;
      version?: string;
    };
  },
): Step[] {
  return compileUpdateView(spec, context);
}

export function compileRemove(
  spec: RemoveViewSpec,
  context: Parameters<typeof compile>[1],
): Step[] {
  return compileRemoveView(spec, context);
}

/**
 * Reads an item's fields and views, checks `spec` against them and writes the patched view set at
 * the version read. For a caller with no approval step of its own (MCP): the pet goes through its
 * preview instead.
 *
 * @throws WorkspaceToolRefusal with every reason the patch cannot be stored.
 */
export async function patchViewNow(
  core: NixClient,
  itemId: string,
  spec: unknown,
  signal: AbortSignal,
): Promise<unknown> {
  return changeViewNow(core, itemId, 'update_view', spec, signal);
}

/** Legacy MCP callers have the same last-view rule, default and version checks as chat. */
export function removeViewNow(
  core: NixClient,
  itemId: string,
  viewId: string,
  signal: AbortSignal,
): Promise<unknown> {
  return changeViewNow(core, itemId, 'remove_view', { viewId }, signal);
}

async function changeViewNow(
  core: NixClient,
  itemId: string,
  operation: 'update_view' | 'remove_view',
  spec: unknown,
  signal: AbortSignal,
): Promise<unknown> {
  const options = { signal, forceRefresh: true };
  const [schema, set] = await Promise.all([
    core.query(structure.effectiveSchema(itemId), options),
    core.query(views.containerViewConfigurations(itemId), options),
  ]);
  const declared = new Set(schema.declared.map((field) => field.key));
  const existing = {
    declared: schema.declared,
    effective: schema.properties,
    inherit: schema.inherit,
    views: set.views.map((view) => parseStructureView(view)),
    defaultViewId: set.default,
    hideDocument: set.hideDocument,
    ...(set.version === null ? {} : { version: set.version }),
  };
  const report = validateSpec(operation, spec, {
    inheritedFields: schema.properties.filter((field) => !declared.has(field.key)),
    existing,
    today: '',
    checkProgram: checkCustomProgram,
  });
  if (!report.ok)
    throw new WorkspaceToolRefusal(
      report.problems.map((problem) => `${problem.path}: ${problem.message}`).join('\n'),
    );
  const steps =
    operation === 'remove_view'
      ? compileRemove(removeViewSpecSchema.parse(spec), { itemId, existing })
      : compile(updateViewSpecSchema.parse(spec), { itemId, existing });
  return execute({ core }, steps, signal);
}

export async function execute(
  ports: Pick<CompanionPorts, 'core'>,
  steps: readonly Step[],
  signal: AbortSignal,
): Promise<unknown> {
  const step = steps[0];
  if (
    steps.length !== 1 ||
    step?.kind !== 'replaceViewSetup' ||
    !step.viewUpdate ||
    step.schema.properties.length > 0 ||
    step.originalPropertyKeys.length > 0 ||
    !step.expectedVersion ||
    !/^[a-f0-9]{64}$/.test(step.expectedVersion)
  )
    throw new Error('update_view compiled to an unexpected plan.');
  return ports.core.execute(
    views.setContainerViews(step.itemId, {
      views: step.views.map(toViewRequest),
      default: step.defaultViewId ?? null,
      hideDocument: step.hideDocument ?? false,
      expectedVersion: step.expectedVersion,
    }),
    { signal, forceRefresh: true },
  );
}
