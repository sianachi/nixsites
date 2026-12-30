import type { NixClient } from '@nix/api-client';
import type { StructureFingerprint, WorkspaceToolOutcome } from '@nix/companion';
import type { WorkspaceToolArgs } from '@nix/companion/tool-args';
import type { PreviewModel } from '@nix/structure-spec';

import { notifyItemChildrenChanged } from '@nix/web-foundation/lib/item-children-changed';
import { resolveCallTimes } from '../calls/calendar';

export interface PreparedPreview {
  timedArgs?: WorkspaceToolArgs;
  model: PreviewModel & { previousProperties?: Record<string, unknown> };
  fingerprint: StructureFingerprint;
  /** The write completes one occurrence of a repeating task, which Core cannot reopen. */
  taskOccurrence: boolean;
  /** The preview refused a body edit with text quoting a note under a lock. */
  refusalQuotesLockedContent: boolean;
}

/** What a write would do, as the owner's card shows it, and the fence its run must still match.
 * Throws a `WorkspaceToolRefusal` when the request cannot even be previewed. */
export async function prepareWrite(
  client: NixClient,
  workspaceId: string,
  args: WorkspaceToolArgs,
  signal: AbortSignal,
  scope?: { rootItemId: string; readOnly: boolean },
  source?: 'component' | 'call',
): Promise<PreparedPreview> {
  // Keep the yjs-bearing companion package out of the initial web bundle. A card displays an
  // explicit loading state while this preview-only dependency is fetched.
  const {
    createCompanionBodies,
    defaultClock,
    defaultIds,
    describeToolCall,
    loadPreviewContext,
    prepareNoteScopedTool,
  } = await import('@nix/companion');
  const ports = {
    core: client,
    collab: client,
    bodies: createCompanionBodies(client),
    clock: defaultClock(),
    ids: defaultIds(),
  };
  const preparedArgs = scope
    ? await prepareNoteScopedTool(ports, workspaceId, args, signal, scope)
    : args;
  const context = await loadPreviewContext(ports, workspaceId, preparedArgs, signal, scope);
  const reviewed =
    source === 'call'
      ? await resolveCallTimes(client, preparedArgs, context, ports.clock.timeZone(), signal)
      : preparedArgs;
  return {
    ...(reviewed === preparedArgs ? {} : { timedArgs: reviewed }),
    model: {
      ...describeToolCall(reviewed, context),
      ...(context.previousProperties && { previousProperties: context.previousProperties }),
    },
    fingerprint: context.fingerprint,
    taskOccurrence: context.taskCompletion?.kind === 'occurrence',
    refusalQuotesLockedContent: context.refusalQuotesLockedContent ?? false,
  };
}

/** Refreshes what a completed write changed: items, the tree under each touched parent, and the
 * caches a task completion also moves. */
export function afterWrite(
  client: NixClient,
  workspaceId: string,
  args: WorkspaceToolArgs,
  outcome: WorkspaceToolOutcome,
): void {
  if (outcome.readOnly) return;
  client.invalidate(['items']);
  for (const parent of outcome.touchedParents) notifyItemChildrenChanged(workspaceId, parent);
  // Calendar queries have a workspace key independent of the item and tree caches.
  if (
    [
      'complete_task',
      'create_entries',
      'set_properties',
      'add_view',
      'update_view',
      'remove_view',
      'set_recurrence',
      'move_item',
      'rename_item',
      'trash_item',
      'restore_item',
      'build_blueprint',
    ].includes(args.operation) ||
    (args.operation === 'run_action' && ['BatchRecords', 'UpsertRecord'].includes(args.query))
  ) {
    client.invalidate(['workspaces', workspaceId, 'calendar']);
    client.invalidate(['me', 'calendar']);
  }
}
