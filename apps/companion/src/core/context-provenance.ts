import { petPlans } from '@nix/api-client';
import { z } from 'zod';
import { isRecord } from '../shared/util.ts';

const providerContextSchema = z.strictObject({
  recipientRevision: z.string().min(1).max(256),
  turnId: z.uuid(),
  sourceScope: petPlans.sourceScopeSchema,
  sourceItemIds: z.array(z.uuid()).max(128),
  protectedRead: z.boolean(),
  unbounded: z.boolean(),
});
export type ProviderContextProvenance = z.infer<typeof providerContextSchema>;
export const HISTORY_SHARING_RECOVERY =
  'This history could not be verified for sending. Start a new conversation; your existing messages remain available.';

export function readProviderContext(value: unknown): ProviderContextProvenance | undefined {
  const parsed = providerContextSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export function addContextSources(
  context: ProviderContextProvenance,
  ids: string[],
  protectedRead: boolean,
  unbounded: boolean,
): void {
  // A root listing reports '' as its container; Core reads these as ids and would refuse the lot.
  const distinct = [...new Set([...context.sourceItemIds, ...ids])].filter((id) => id !== '');
  context.sourceItemIds = distinct.slice(0, 128);
  context.protectedRead ||= protectedRead;
  context.unbounded ||= unbounded || distinct.length > 128;
}

/** A client view receipt cannot narrow Core's sharing check. The flag only guides write review. */
export function viewResultNeedsWriteReview(text: string): boolean {
  try {
    const evidence: unknown = JSON.parse(text);
    return (
      !isRecord(evidence) ||
      evidence.hasUnboundedProvenance !== false ||
      (evidence.source !== 'configuration_only' &&
        evidence.source !== 'workspace_query' &&
        evidence.source !== 'saved_query')
    );
  } catch {
    return true;
  }
}
