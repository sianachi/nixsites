import type { NixClient } from '@nix/api-client';
import type { StructureFingerprint } from '@nix/companion';
import {
  WorkspaceToolRefusal,
  workspaceToolSchema,
  type WorkspaceToolArgs,
} from '@nix/companion/tool-args';
import { Text, cn, focusRing } from '@nix/ui';
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';

import { PetBodyEditPreview } from '../pet-body-edit-preview';
import { PetStructurePreview } from '../pet-structure-preview';
import { type VoiceApproval, ApprovalActions, ApprovalFrame, touchLink } from './approval-frame';
import { approvalLabel } from './approval-labels';
import { ApprovalSummary } from './approval-summary';
import { EditRequest, isEditable } from './edit-request';
import { prepareWrite, type PreparedPreview } from './prepare-write';
import {
  HELD_AFTER_LOCKED_READ,
  waitsForOwnerBecause,
  writeMayRunWithoutAsking,
  writeTextItems,
} from './write-gate';
import { PropertyValueList, WriteTextSection } from './write-text';

export type WriteDecision =
  | { readonly approved: false; readonly correction?: string; readonly locked?: boolean }
  | {
      readonly approved: true;
      readonly args: WorkspaceToolArgs;
      readonly fence: StructureFingerprint;
      readonly withoutAsking: boolean;
      readonly ownerEdited?: true;
    };

/** A preview, and the exact request it describes: after an edit, the old one never counts. */
type Preview =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly of: WorkspaceToolArgs; readonly prepared: PreparedPreview }
  | { readonly status: 'failed'; readonly of: WorkspaceToolArgs; readonly error: string };

// Preview messages may quote private note text, stored values or option names. Only
// return fixed advice for a correctable input, never a refusal or an access decision.
function callCorrection(prepared: PreparedPreview, args: WorkspaceToolArgs): string | undefined {
  const problems = prepared.model.problems;
  if (prepared.refusalQuotesLockedContent) return;
  if (problems.some(({ code }) => code === 'date_only'))
    return 'A date-only field cannot store a clock time. Read the calendar structure. Use its datetime or timestamp field. If it only has a date-only field, explain that it needs a Date or time field. Never write the time as text.';
  if (problems.some(({ code }) => code === 'local_time'))
    return 'That clock time is invalid or ambiguous in the caller’s time zone. Clarify which valid time or offset the caller intended.';
  if (problems.every(({ code }) => code === 'body_edit_refused'))
    return 'Read the note first. Use one exact, unique passage or the exact existing section heading.';
  if (
    !problems.every(({ code }) =>
      [
        'custom',
        'invalid_json',
        'invalid_type',
        'invalid_value',
        'invalid_union',
        'unrecognized_keys',
        'too_small',
        'too_big',
        'schema',
        'unknown',
        'unknown-field',
        'value',
        'field-type',
        'formula.invalid_expression',
        'views',
        'date',
      ].includes(code),
    )
  )
    return;
  if (problems.some(({ path }) => /^views\[\d+\]\.columns$/u.test(path)))
    return 'Check view columns. Omit columns on boards and calendars. Use groupBy on a board and date on a calendar.';
  if (problems.some(({ code, path }) => code === 'custom' && /^fields\[\d+\]\.key$/u.test(path)))
    return 'Use the field type as the key for task fields like due_date, start_date and completion. Use the same key in views and entry values.';
  if (
    (args.operation === 'create_structured' || args.operation === 'add_view') &&
    /"kind"\s*:\s*"chart"/.test(args.specJson)
  )
    return 'For an item comparison, groupBy a select field with product names as options. Title and text cannot group a chart. Put measure "sum" and measureField on the chart itself. Sum a stored number field, never a formula or rollup. Add entries with nix_create_entries after setup.';
  return 'Check the tool schema. Use the exact field keys and option values from the destination structure.';
}

/**
 * Reviews a write proposed by a call or generated component using the companion's preview,
 * full stored text and unattended-write gate. The caller owns any claim and executes against
 * the reviewed fence after this card records a decision.
 */
export function ApprovalCard({
  client,
  workspaceId,
  args: requested,
  applyWithoutAsking,
  skipReview = false,
  held,
  scope,
  source = 'component',
  taskEntry = false,
  onDecide,
  onReview,
  voiceApproval,
  onRequestChanges,
}: {
  readonly client: NixClient;
  readonly workspaceId: string;
  readonly args: WorkspaceToolArgs;
  readonly applyWithoutAsking: boolean;
  readonly skipReview?: boolean;
  /** Something this request's component read sits under a lock: the owner decides. */
  readonly held: boolean;
  /** A note-scoped conversation's scope, so the preview checks what the run will check. */
  readonly scope?: { readonly rootItemId: string; readonly readOnly: boolean } | undefined;
  readonly source?: 'component' | 'call';
  readonly taskEntry?: boolean;
  readonly voiceApproval?: VoiceApproval | undefined;
  readonly onDecide: (decision: WriteDecision) => void;
  readonly onReview?: (() => void) | undefined;
  readonly onRequestChanges?: ((feedback: string) => void) | undefined;
}): ReactNode {
  const [preview, setPreview] = useState<Preview>({ status: 'loading' });
  const decided = useRef(false);
  // The owner's correction, which then is what previews, approves and runs.
  const [edited, setEdited] = useState<WorkspaceToolArgs | null>(null);
  const [editing, setEditing] = useState(false);
  const draft = edited ?? requested;
  const scopeRoot = scope?.rootItemId;
  const scopeReadOnly = scope?.readOnly ?? true;
  // The switch covers requests made after it went on, as on the pet's cards: a card already
  // waiting when it is turned on stays the owner's (L1).
  const [switchWasOn] = useState(applyWithoutAsking);
  const mayApply = applyWithoutAsking && switchWasOn;

  useEffect(() => {
    const controller = new AbortController();
    prepareWrite(
      client,
      workspaceId,
      draft,
      controller.signal,
      scopeRoot === undefined ? undefined : { rootItemId: scopeRoot, readOnly: scopeReadOnly },
      source,
    ).then(
      (prepared) => {
        if (!controller.signal.aborted) setPreview({ status: 'ready', of: draft, prepared });
      },
      (reason: unknown) => {
        if (!controller.signal.aborted)
          setPreview({
            status: 'failed',
            of: draft,
            error:
              reason instanceof WorkspaceToolRefusal
                ? reason.message
                : 'The preview could not be loaded. Decline it and try again.',
          });
      },
    );
    return () => {
      controller.abort();
    };
  }, [client, workspaceId, draft, scopeRoot, scopeReadOnly, source]);

  const current = preview.status !== 'loading' && preview.of === draft ? preview : undefined;
  const prepared = current?.status === 'ready' ? current.prepared : undefined;
  const args = prepared?.timedArgs ?? draft;
  const problems = prepared?.model.problems ?? [];
  const clean = prepared !== undefined && problems.length === 0;
  const unattended =
    clean && !held && writeMayRunWithoutAsking(args, prepared.model, prepared.taskOccurrence);

  function decide(decision: WriteDecision) {
    if (decided.current) return;
    decided.current = true;
    onDecide(decision);
  }

  const showReview = useEffectEvent(() => onReview?.());
  useEffect(() => {
    if (source === 'call' && prepared?.model.problems.length && edited === null) {
      const correction = callCorrection(prepared, args);
      decide({
        approved: false,
        ...(correction ? { correction } : {}),
        locked: prepared.refusalQuotesLockedContent,
      });
    } else if (mayApply && unattended && edited === null)
      decide({ approved: true, args, fence: prepared.fingerprint, withoutAsking: true });
    else if (skipReview && current) decide({ approved: false });
    else if (!skipReview && current && !decided.current) showReview();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `decide` only reads a ref
  }, [source, mayApply, unattended, prepared, args, edited, skipReview, current]);

  if (skipReview) return null;

  const waitReason =
    mayApply && prepared && clean && !unattended
      ? held
        ? HELD_AFTER_LOCKED_READ
        : waitsForOwnerBecause(args, prepared.model, prepared.taskOccurrence)
      : undefined;
  const target = args.itemId || args.parentId;

  const heading =
    prepared?.model.headline ??
    (preview.status === 'failed' ? 'This change' : 'Preparing a summary…');
  return (
    <ApprovalFrame
      embedded={source === 'call'}
      heading={heading}
      actions={(headingId) => (
        <ApprovalActions
          headingId={headingId}
          voiceApproval={unattended && !mayApply && !editing ? voiceApproval : undefined}
          approveLabel={
            taskEntry && args.operation === 'create_entries' ? 'Add task' : approvalLabel(args)
          }
          approveDisabled={!clean || editing}
          editLabel={edited === null ? 'Edit' : 'Edit again'}
          onApprove={() => {
            if (prepared)
              decide({
                approved: true,
                args,
                fence: prepared.fingerprint,
                withoutAsking: false,
                ...(edited && source === 'call' ? { ownerEdited: true } : {}),
              });
          }}
          onDecline={() => {
            decide({ approved: false });
          }}
          onRequestChanges={onRequestChanges}
          onEdit={
            isEditable(requested) && !editing
              ? () => {
                  setEditing(true);
                }
              : undefined
          }
          onUndo={undefined}
        />
      )}
    >
      <Text variant="note" tone="muted">
        {source === 'call'
          ? 'Your companion proposed this change during the call.'
          : 'A component in this conversation asks to change your workspace.'}
      </Text>
      {prepared ? (
        <ApprovalSummary model={prepared.model} args={args} workspaceId={workspaceId} />
      ) : null}
      {prepared ? (
        <PetStructurePreview model={prepared.model} pending>
          {prepared.model.bodyEdit ? <PetBodyEditPreview edit={prepared.model.bodyEdit} /> : null}
        </PetStructurePreview>
      ) : null}
      {preview.status === 'loading' ? <Text variant="note">Preparing the preview...</Text> : null}
      {preview.status === 'failed' ? (
        <Text variant="note" role="alert">
          {preview.error}
        </Text>
      ) : null}
      {args.operation === 'set_properties' ? (
        <PropertyValueList
          propertiesJson={args.propertiesJson}
          previousProperties={prepared?.model.previousProperties}
        />
      ) : null}
      <WriteTextSection items={writeTextItems(args)} />
      {target ? (
        <Link
          className={cn('underline', touchLink, focusRing)}
          to={`/w/${workspaceId}?item=${target}`}
        >
          Inspect the item
        </Link>
      ) : null}
      <Text variant="note" tone="muted">
        Approval applies this change using your Nix permissions.
      </Text>
      {waitReason ? (
        <Text variant="note" tone="muted">
          {waitReason}
        </Text>
      ) : null}
      {editing ? (
        <EditRequest
          original={requested}
          current={args}
          onSave={(next) => {
            setEdited(next === null ? null : workspaceToolSchema.parse(JSON.parse(next.arguments)));
            setEditing(false);
          }}
          onCancel={() => {
            setEditing(false);
          }}
        />
      ) : null}
    </ApprovalFrame>
  );
}
