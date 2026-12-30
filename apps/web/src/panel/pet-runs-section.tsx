import {
  isNixApiError,
  petRuns,
  petPlans,
  search,
  type NixClient,
  type PetRunResponse,
  type SearchHit,
} from '@nix/api-client';
import { Button, Checkbox, Field, Input, Text, focusRing } from '@nix/ui';
import type {
  ConversationJobMessage,
  ConversationJobs,
  ConversationPlanBatch,
} from '@nix/web-pets/pets/conversation/conversation-jobs';
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { isPetJobMessage } from './pet-job-message';
import { PetPeerSection } from './pet-peer-section';
import { PetRunCard, PetRunStatusTag } from './pet-run-card';
import { usePetRunFeed } from './use-pet-run-feed';
import { usePetPlanFeed } from './use-pet-plan-feed';
import { PetPlanCard } from './pet-plan-card';
import { readActionReceipt, writeActionReceipt } from '@nix/web-pets/pets/action-receipts';
import { PetPlanClientBridge } from './pet-plan-client-bridge';
import { z } from 'zod';

const maxSources = 24;
const maxBriefLength = 4_000;

const abilityLabels = new Map([
  ['task.comment', 'Post a comment'],
  ['task.rename', 'Rename the task'],
  ['nix.action', 'Work with Nix content'],
  ['canvas.edit', 'Edit a canvas'],
  ['canvas.read', 'Read a canvas'],
  ['sheet.edit', 'Edit a sheet'],
  ['peer.delegate', 'Hand off work to an agent'],
  ['peer.read_result', 'Read an agent’s result'],
  ['peer.share_result', 'Share a result with an agent'],
]);

interface Source {
  readonly id: string;
  readonly title: string | null;
  readonly type: string;
}

interface JobScope {
  readonly sources: readonly Source[];
  readonly includeTargetText: boolean;
  readonly workspaceScope: boolean;
}

const itemOnly: JobScope = { sources: [], includeTargetText: false, workspaceScope: false };

interface PetDialogJobsInput {
  readonly workspaceId: string;
  readonly petId?: string;
  readonly readOnly?: boolean;
  readonly itemId: string | null;
  /** The conversation's durable anchor, independent of a retained pane selection. */
  readonly planAnchorItemId?: string | null;
  readonly itemTitle?: string | null | undefined;
  readonly itemType?: string | undefined;
  readonly activeRunId?: string | undefined;
  readonly activeDecisionId?: string | undefined;
  readonly showTimeline?: boolean | undefined;
  readonly onStartForItem?: ((run: PetRunResponse) => void) | undefined;
  readonly onItemChanged?: ((id: string) => void) | undefined;
}

interface PetDialogJobs extends ConversationJobs {
  readonly enabled: boolean;
}

const finishedStatuses = ['completed', 'failed', 'cancelled'];

function readFresh(key: string): string {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

export function usePetDialogJobs({
  workspaceId,
  petId,
  readOnly = false,
  itemId,
  planAnchorItemId = itemId,
  itemTitle,
  itemType,
  activeRunId,
  activeDecisionId,
  showTimeline = true,
  onStartForItem,
  onItemChanged,
}: PetDialogJobsInput): PetDialogJobs {
  const [startedRunId, setStartedRunId] = useState<string | null>(null);
  const [needsTarget, setNeedsTarget] = useState<ConversationJobMessage | null>(null);
  const [selectedScope, setSelectedScope] = useState<{ itemId: string; scope: JobScope } | null>(
    null,
  );
  const [quote, setQuote] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const startPending = useRef(false);
  // "New conversation" hides the finished work before it; kept per device so a reload agrees.
  const freshKey = `nix.pet-fresh:${workspaceId}:${petId ?? ''}:${planAnchorItemId ?? ''}`;
  const [freshSince, setFreshSince] = useState<{ key: string; at: string } | null>(null);
  const hiddenBefore = freshSince?.key === freshKey ? freshSince.at : readFresh(freshKey);
  const shown = (run: { status: string; createdAt: string }): boolean =>
    !(finishedStatuses.includes(run.status) && run.createdAt < hiddenBefore);
  const [error, setError] = useState<string | null>(null);
  const adoptionAttempts = useRef(new Map<string, 'pending' | 'done' | 'failed'>());
  const [failedBatch, setFailedBatch] = useState<ConversationPlanBatch | null>(null);
  const target =
    itemId === null ? null : { id: itemId, title: itemTitle ?? null, type: itemType ?? '' };
  const scope =
    selectedScope !== null && selectedScope.itemId === itemId ? selectedScope.scope : itemOnly;
  const { client, feed, update, retry } = usePetRunFeed(
    itemId === null ? 'workspace' : 'item',
    itemId ?? workspaceId,
    showTimeline ? activeRunId : undefined,
    onItemChanged,
  );
  const plans = usePetPlanFeed(workspaceId, petId !== undefined, activeRunId);
  const planEnabled = plans.feed.status === 'ready' && plans.feed.data.enabled;
  const enabled = planEnabled || (feed.status === 'ready' && feed.data.enabled);
  const availabilityKnown = feed.status === 'ready' || feed.status === 'unavailable';
  const runs =
    showTimeline && itemId !== null && feed.status === 'ready'
      ? [...feed.data.runs]
          .filter(shown)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      : [];
  const legacyTimeline =
    client === null
      ? []
      : runs.map((run) => ({
          id: run.id,
          ...(run.afterMessageId == null ? {} : { afterMessageId: run.afterMessageId }),
          finished: finishedStatuses.includes(run.status),
          content: (
            <JobEntry
              run={run}
              client={client}
              onUpdate={update}
              active={(activeRunId ?? startedRunId) === run.id}
              activeDecisionId={activeRunId === run.id ? activeDecisionId : undefined}
            />
          ),
        }));
  const planClient = plans.client;
  const planTimeline =
    planClient === null || plans.feed.status !== 'ready'
      ? []
      : plans.feed.data.runs
          .filter(
            (run) => run.petId === petId && run.anchorItemId === planAnchorItemId && shown(run),
          )
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
          .map((run) => ({
            id: run.id,
            ...(run.afterMessageId == null ? {} : { afterMessageId: run.afterMessageId }),
            finished: finishedStatuses.includes(run.status),
            content: (
              <>
                <PetPlanCard client={planClient} run={run} onUpdate={plans.update} />
                {run.plan?.status === 'approved' &&
                run.plan.steps.some((step) => step.executor === 'client') ? (
                  <PetPlanClientBridge client={planClient} run={run} onUpdate={plans.update} />
                ) : null}
              </>
            ),
          }));
  const timeline = [...legacyTimeline, ...planTimeline];

  function attachMessage(text: string, draft: string): string {
    const excerpt = text
      .split(/\r?\n/)
      .map((line) => (line.length === 0 ? '>' : `> ${line}`))
      .join('\n');
    const next = [draft, excerpt].filter(Boolean).join('\n\n');
    // Only a job's brief has a length limit; with plans on the quote goes into an ordinary chat message.
    if (!planEnabled && !validBrief(next)) {
      setError('This quote would make the message too long for a job. Shorten the message first.');
      return draft;
    }
    setQuote(excerpt);
    setError(null);
    return next;
  }

  function isJob(text: string): boolean {
    return (quote !== null && text.includes(quote)) || isPetJobMessage(text);
  }

  async function start(
    message: ConversationJobMessage,
    destination: Source,
    selection: JobScope,
  ): Promise<void> {
    if (client === null || startPending.current) return;
    startPending.current = true;
    setSending(true);
    setError(null);
    try {
      const run = await client.execute(
        petRuns.start(destination.id, {
          brief: message.text.trim(),
          sourceItemIds: selection.sources.map(({ id }) => id),
          workspaceScope: selection.workspaceScope,
          includeTargetText: destination.type === 'note' && selection.includeTargetText,
          ...(message.afterMessageId === undefined
            ? {}
            : { afterMessageId: message.afterMessageId }),
        }),
      );
      message.onStarted();
      setNeedsTarget(null);
      setSelectedScope(null);
      setQuote(null);
      update(run);
      setStartedRunId(run.id);
      onStartForItem?.(run);
    } catch (reason) {
      setError(
        isNixApiError(reason)
          ? reason.message
          : 'Could not confirm the job started. Check the conversation before trying again.',
      );
    } finally {
      startPending.current = false;
      setSending(false);
    }
  }

  function adoptTools(batch: ConversationPlanBatch, retry = false): void {
    if (
      !planEnabled ||
      plans.client === null ||
      petId === undefined ||
      (readOnly && !batch.readOnly) ||
      batch.toolIds.length === 0
    )
      return;
    const key = `${workspaceId}:${petId}:${batch.conversationId}:${batch.turnId}:${batch.toolIds.join(',')}`;
    const prior = adoptionAttempts.current.get(key);
    if (prior === 'pending' || prior === 'done' || (prior === 'failed' && !retry)) return;
    adoptionAttempts.current.set(key, 'pending');
    const stored = readActionReceipt(`plan-adopt:${key}`);
    const requestId = z.uuid().safeParse(stored).success ? stored : crypto.randomUUID();
    writeActionReceipt(`plan-adopt:${key}`, requestId);
    const client = plans.client;
    void client
      .execute(
        petPlans.start(workspaceId, {
          petId,
          brief: batch.brief,
          anchorItemId: batch.rootItemId,
          sourceScope: batch.sourceScope,
          ...(batch.afterMessageId === undefined ? {} : { afterMessageId: batch.afterMessageId }),
          requestId,
          chatSource: {
            conversationId: batch.conversationId,
            turnId: batch.turnId,
            toolCallIds: batch.toolIds,
            mode: 'chat',
            ...(batch.rootItemId === null ? {} : { rootItemId: batch.rootItemId }),
          },
        }),
      )
      .then((run) => {
        adoptionAttempts.current.set(key, 'done');
        setFailedBatch(null);
        plans.update(run);
      })
      .catch((reason: unknown) => {
        adoptionAttempts.current.set(key, 'failed');
        setFailedBatch(batch);
        setError(
          isNixApiError(reason)
            ? reason.message
            : 'The prepared calls could not be linked to a plan. No changes were requested.',
        );
      });
  }

  function submit(message: ConversationJobMessage, force?: boolean): boolean {
    // With plans on, every message is chat: the companion's own changes become the plan to review.
    if (
      planEnabled ||
      (force !== true && !isJob(message.text)) ||
      (availabilityKnown && !enabled)
    ) {
      setError(null);
      return false;
    }
    if (startPending.current || needsTarget !== null) return true;
    if (!enabled || client === null) {
      setError('Job availability could not be confirmed. Try again in a moment.');
    } else if (!validBrief(message.text)) {
      const over = message.text.length - maxBriefLength;
      setError(
        over > 0
          ? `This message is ${over.toLocaleString('en')} characters over the ${maxBriefLength.toLocaleString('en')} a job can take. Shorten it to start a job.`
          : 'Shorten the message to start a job.',
      );
    } else if (target === null) {
      setError(null);
      setNeedsTarget(message);
    } else {
      void start(message, target, scope);
    }
    return true;
  }

  return {
    enabled,
    ...(planEnabled ? { consentMode: 'plan' as const } : {}),
    ...(planEnabled ? { adoptTools } : {}),
    ready: enabled,
    busy: sending || needsTarget !== null,
    canSubmit: (text) => enabled && !planEnabled && isJob(text),
    submit,
    timeline,
    startFresh: () => {
      const at = new Date().toISOString();
      setFreshSince({ key: freshKey, at });
      try {
        localStorage.setItem(freshKey, at);
      } catch {
        // Private windows may refuse storage; the cards then return after a reload.
      }
    },
    ...(enabled ? { attachMessage } : {}),
    panel: (): ReactNode =>
      client === null || (feed.status === 'loading' && error === null) ? null : (
        <section
          aria-label="Companion work"
          className="flex min-w-0 flex-col gap-2 border-t border-divider p-3"
        >
          {activeRunId !== undefined &&
          (feed.status === 'unavailable' ||
            (feed.status === 'ready' && feed.activeRunUnavailable === true)) ? (
            <Text variant="note" role="status">
              This work is no longer available.
            </Text>
          ) : null}
          {feed.status === 'error' || (feed.status === 'ready' && feed.refreshFailed === true) ? (
            <div className="flex flex-wrap items-center gap-2" role="status">
              <Text variant="note">Could not refresh.</Text>
              <Button type="button" variant="ghost" onClick={retry}>
                Retry
              </Button>
            </div>
          ) : null}
          {error === null ? null : (
            <Text variant="note" role="alert">
              {error}
            </Text>
          )}
          {failedBatch === null ? null : (
            <div>
              <Button
                variant="ghost"
                onClick={() => {
                  adoptTools(failedBatch, true);
                }}
              >
                Retry plan review
              </Button>
            </div>
          )}
          {sending ? (
            <Text variant="note" role="status">
              Starting…
            </Text>
          ) : null}
          {needsTarget === null ? null : (
            <>
              <Text variant="bodySmall" role="status">
                Choose an item for this job.
              </Text>
              <SourcePicker
                client={client}
                workspaceId={workspaceId}
                itemId={null}
                sources={[]}
                setSources={([chosen]) => {
                  if (chosen !== undefined && enabled) void start(needsTarget, chosen, itemOnly);
                }}
                disabled={sending}
                limit={1}
                target
              />
              <div>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={sending}
                  onClick={() => {
                    setNeedsTarget(null);
                    needsTarget.focusComposer();
                  }}
                >
                  Cancel
                </Button>
              </div>
            </>
          )}
          {target !== null && availabilityKnown ? (
            <JobOptions
              key={target.id}
              client={client}
              workspaceId={workspaceId}
              target={target}
              enabled={enabled}
              scope={scope}
              onScopeChange={(next) => {
                setSelectedScope({ itemId: target.id, scope: next });
              }}
              starting={sending}
              planMode={planEnabled}
            />
          ) : null}
        </section>
      ),
  };
}

function JobEntry({
  client,
  run,
  onUpdate,
  active,
  activeDecisionId,
}: {
  readonly client: NixClient;
  readonly run: PetRunResponse;
  readonly onUpdate: (run: PetRunResponse) => void;
  readonly active: boolean;
  readonly activeDecisionId: string | undefined;
}): ReactElement {
  const region = useRef<HTMLDetailsElement>(null);
  const summary = useRef<HTMLElement>(null);
  const [open] = useState(active || (run.status !== 'completed' && run.status !== 'cancelled'));
  const hasDecision =
    activeDecisionId !== undefined &&
    (run.question?.id === activeDecisionId ||
      run.proposals.some(
        (proposal) =>
          proposal.id === activeDecisionId &&
          (proposal.status === 'pending' || proposal.status === 'stale'),
      ));

  useEffect(() => {
    if (!active || region.current === null) return;
    region.current.open = true;
    if (!hasDecision) summary.current?.focus();
  }, [active, activeDecisionId, hasDecision]);

  return (
    <details
      ref={region}
      open={active || open}
      className="min-w-0 rounded-card border border-divider p-3"
    >
      <summary ref={summary} className={`cursor-pointer wrap-anywhere ${focusRing}`} tabIndex={0}>
        <Text as="span" variant="bodySmall">
          {run.brief}
        </Text>
        <PetRunStatusTag status={run.status} className="ms-2" />
      </summary>
      <PetRunCard
        client={client}
        run={run}
        onUpdate={onUpdate}
        hideBrief
        {...(activeDecisionId === undefined ? {} : { activeDecisionId })}
        renderScopeQuestion={(question) => (
          <ScopeQuestion
            key={question.id}
            client={client}
            question={question}
            run={run}
            onUpdate={onUpdate}
          />
        )}
      />
    </details>
  );
}

function ScopeQuestion({
  client,
  question,
  run,
  onUpdate,
}: {
  readonly client: NixClient;
  readonly question: NonNullable<PetRunResponse['question']>;
  readonly run: PetRunResponse;
  readonly onUpdate: (run: PetRunResponse) => void;
}): ReactElement {
  const [selected, setSelected] = useState<readonly Source[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const source = question.scope === 'source';
  const ability =
    question.ability == null
      ? undefined
      : (abilityLabels.get(question.ability) ?? question.ability);

  async function decide(approve: boolean): Promise<void> {
    if (sending || (approve && source && selected.length === 0)) return;
    setSending(true);
    setError(null);
    try {
      onUpdate(
        await client.execute(
          petRuns.decideScope(
            run.itemId,
            run.id,
            question.id,
            approve,
            approve ? selected[0]?.id : undefined,
          ),
        ),
      );
    } catch (reason) {
      if (isNixApiError(reason) && reason.code === 'pet_runs.invalid') {
        if (source) setSelected([]);
        setError(reason.detail ?? reason.message);
      } else {
        setError('Could not save the access decision. Try again.');
      }
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Text variant="bodySmall">{question.text}</Text>
      {source ? (
        <SourcePicker
          client={client}
          workspaceId={run.workspaceId}
          itemId={null}
          sources={selected}
          setSources={setSelected}
          disabled={sending}
          limit={1}
        />
      ) : ability === undefined ? null : (
        <Text variant="note" tone="muted">
          {ability}
        </Text>
      )}
      {error === null ? null : (
        <Text variant="note" role="alert">
          {error}
        </Text>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          disabled={sending || (source && selected.length === 0)}
          onClick={() => void decide(true)}
        >
          {source ? 'Share this source' : 'Allow for this job'}
        </Button>
        <Button type="button" variant="ghost" disabled={sending} onClick={() => void decide(false)}>
          Decline
        </Button>
      </div>
    </div>
  );
}

function validBrief(text: string): boolean {
  return (
    text.trim().length > 0 &&
    text.length <= maxBriefLength &&
    new TextEncoder().encode(text.trim()).length <= 8_000
  );
}

function JobOptions({
  client,
  workspaceId,
  target,
  enabled,
  scope,
  onScopeChange,
  starting,
  planMode = false,
}: {
  readonly client: NixClient;
  readonly workspaceId: string;
  readonly target: Source;
  readonly enabled: boolean;
  readonly scope: JobScope;
  readonly onScopeChange: (scope: JobScope) => void;
  readonly starting: boolean;
  readonly planMode?: boolean;
}): ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="min-w-0"
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
      }}
    >
      <summary
        className={`min-h-11 cursor-pointer py-2 any-pointer-coarse:min-h-(--control-lg) ${focusRing}`}
      >
        <Text as="span" variant="bodySmall">
          {planMode ? 'Connected tools' : 'Job options'}
        </Text>
      </summary>
      {open ? (
        <div className="mt-2 flex min-w-0 flex-col gap-2">
          {enabled && !planMode ? (
            <>
              <SourcePicker
                client={client}
                itemId={target.id}
                workspaceId={workspaceId}
                sources={scope.sources}
                setSources={(sources) => {
                  onScopeChange({ ...scope, sources });
                }}
                disabled={starting}
              />
              {target.type === 'note' ? (
                <Checkbox
                  label="Include note text"
                  checked={scope.includeTargetText}
                  disabled={starting}
                  onChange={(event) => {
                    onScopeChange({ ...scope, includeTargetText: event.target.checked });
                  }}
                />
              ) : null}
              <Checkbox
                label="Use the whole workspace"
                checked={scope.workspaceScope}
                disabled={starting}
                onChange={(event) => {
                  onScopeChange({ ...scope, workspaceScope: event.target.checked });
                }}
              />
            </>
          ) : null}
          <PetPeerSection itemId={target.id} workEnabled={enabled} />
        </div>
      ) : null}
    </details>
  );
}

interface SearchState {
  readonly query: string;
  readonly status: 'ready' | 'failed';
  readonly hits: readonly SearchHit[];
}

function SourcePicker({
  client,
  workspaceId,
  itemId,
  sources,
  setSources,
  disabled,
  limit = maxSources,
  target = false,
}: {
  readonly client: NixClient;
  readonly workspaceId: string;
  readonly itemId: string | null;
  readonly sources: readonly Source[];
  readonly setSources: (sources: readonly Source[]) => void;
  readonly disabled: boolean;
  readonly limit?: number;
  readonly target?: boolean;
}): ReactElement {
  const [searchText, setSearchText] = useState('');
  const [result, setResult] = useState<SearchState | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const query = searchText.trim();
  const relevantResult = result?.query === query ? result : null;
  const available =
    relevantResult?.hits.filter((hit) => !sources.some(({ id }) => id === hit.id)) ?? [];

  useEffect(() => {
    if (target) searchInput.current?.focus();
  }, [target]);

  useEffect(() => {
    if (query.length < 3) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void client
        .query(search.searchItems(query, 25, workspaceId), { signal: controller.signal })
        .then((response) => {
          if (controller.signal.aborted) return;
          setResult({
            query,
            status: 'ready',
            hits: response.results.filter(
              (hit) => hit.workspaceId === workspaceId && hit.id !== itemId,
            ),
          });
        })
        .catch(() => {
          if (!controller.signal.aborted) setResult({ query, status: 'failed', hits: [] });
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [client, itemId, query, workspaceId]);

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Field label={target ? 'Find a target' : 'Find a source'}>
        {(control) => (
          <Input
            {...control}
            ref={searchInput}
            type="search"
            value={searchText}
            disabled={disabled || sources.length >= limit}
            onChange={(event) => {
              setSearchText(event.target.value);
            }}
          />
        )}
      </Field>
      {sources.length > 0 ? (
        <ul aria-label="Selected sources" className="flex min-w-0 flex-col gap-1">
          {sources.map((source) => (
            <li key={source.id} className="flex flex-wrap items-center justify-between gap-1">
              <Text variant="note" className="wrap-anywhere">
                {source.title ?? 'Untitled'}
              </Text>
              <Button
                type="button"
                variant="ghost"
                aria-label={`Remove source ${source.title ?? 'Untitled'}`}
                disabled={disabled}
                onClick={() => {
                  setSources(sources.filter(({ id }) => id !== source.id));
                  searchInput.current?.focus();
                }}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {query.length < 3 ? null : relevantResult === null ? (
        <Text variant="note" role="status">
          {target ? 'Finding items…' : 'Finding sources…'}
        </Text>
      ) : relevantResult.status === 'failed' ? (
        <Text variant="note" role="status">
          Try another search.
        </Text>
      ) : available.length === 0 ? (
        <Text variant="note" role="status">
          No matching items available to the companion.
        </Text>
      ) : (
        <ul
          aria-label={target ? 'Target matches' : 'Source matches'}
          className="flex min-w-0 flex-col gap-1"
        >
          {available.map((hit) => (
            <li key={hit.id}>
              <Button
                type="button"
                variant="ghost"
                aria-label={`${target ? 'Choose target' : 'Add source'} ${hit.title ?? 'Untitled'}`}
                disabled={disabled || sources.length >= limit}
                onClick={() => {
                  setSources([...sources, { id: hit.id, title: hit.title, type: hit.type }]);
                  setSearchText('');
                  searchInput.current?.focus();
                }}
              >
                {hit.title ?? 'Untitled'}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
