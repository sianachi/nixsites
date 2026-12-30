import { z } from 'zod';

const toolId = z.string().min(1).max(200);
export const planToolBindingSchema = z.strictObject({
  toolId,
  runId: z.uuid(),
  planId: z.uuid(),
  planVersion: z.int().positive(),
  reviewDigest: z.string().min(1).max(128),
  stepId: z.uuid(),
});
export type PlanToolBinding = z.infer<typeof planToolBindingSchema>;
export const inspectPlanToolsSchema = z.strictObject({ toolIds: z.array(toolId).min(1).max(12) });
export const adoptPlanToolsSchema = z.strictObject({
  bindings: z.array(planToolBindingSchema).min(1).max(12),
});
export const cancelPlanToolsSchema = z.strictObject({
  toolIds: z.array(toolId).min(1).max(12),
  runId: z.uuid(),
});
export const supersedePlanToolsSchema = z.strictObject({
  bindings: z
    .array(
      z.strictObject({
        previous: planToolBindingSchema,
        next: planToolBindingSchema,
      }),
    )
    .min(1)
    .max(12),
});
export const resolvePlanToolSchema = z.strictObject({
  binding: planToolBindingSchema,
  success: z.boolean(),
  result: z.string().min(1).max(32_000),
  lockedContent: z.boolean(),
  sourceItemIds: z.array(z.uuid()).max(128).optional(),
  unboundedSourceProvenance: z.boolean().optional(),
});
export const privatePlanToolOperations = new Set([
  'plan_tools_inspect',
  'plan_tools_adopt',
  'plan_tools_supersede',
  'plan_tools_cancel',
  'plan_tools_resolve',
]);

// Read only the proof needed from a saved turn. Do not restore a provider,
// accept a successful result, or answer any other type of plan request.
const savedPlanSource = z.object({
  requestId: z.union([z.uuid(), z.literal('')]),
  tools: z.array(
    z.object({
      id: toolId,
      status: z.string(),
      planBinding: planToolBindingSchema.optional(),
    }),
  ),
});

export function inactivePlanResponse(
  request: { requestId: string; operation: string; planPayload: string },
  source: unknown,
): { resolved: false; sourceInactive: true } | { cancelled: false; sourceInactive: true } {
  const saved = savedPlanSource.parse(source);
  const same = saved.requestId === request.requestId;
  const tools = new Map(saved.tools.map((tool) => [tool.id, tool]));
  const mismatch = new Error('The interrupted plan does not match.');
  if (tools.size !== saved.tools.length || (!saved.requestId && tools.size)) throw mismatch;
  const payload: unknown = JSON.parse(request.planPayload);
  if (request.operation === 'plan_tools_resolve') {
    const { binding, success } = resolvePlanToolSchema.parse(payload);
    if (success) throw new Error('The planned turn is not active.');
    const tool = tools.get(binding.toolId);
    if (
      same &&
      (!tool ||
        !['adopted', 'interrupted'].includes(tool.status) ||
        JSON.stringify(tool.planBinding) !== JSON.stringify(binding))
    )
      throw mismatch;
    return { resolved: false, sourceInactive: true };
  }
  if (request.operation !== 'plan_tools_cancel') throw new Error('The planned turn is not active.');
  const { toolIds, runId } = cancelPlanToolsSchema.parse(payload);
  if (new Set(toolIds).size !== toolIds.length) throw mismatch;
  if (same) {
    if (saved.tools.some((tool) => tool.status === 'planned' && !toolIds.includes(tool.id)))
      throw mismatch;
    for (const id of toolIds) {
      const tool = tools.get(id);
      if (!tool || !['planned', 'adopted', 'interrupted'].includes(tool.status)) throw mismatch;
      if (tool.status === 'adopted' && !tool.planBinding) throw mismatch;
      if (tool.planBinding && tool.planBinding.runId !== runId) throw mismatch;
    }
  }
  return { cancelled: false, sourceInactive: true };
}
