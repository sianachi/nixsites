import { conversationMemorySource, type PetMemoryMode } from '../memory-mode';
import {
  pets,
  workspaces,
  type PetConnection,
  type PetToolCall,
  type NixClient,
} from '@nix/api-client';
import { APP_ONLY_OPERATIONS } from '@nix/companion/auto-apply';
import { knownWebUrls } from '@nix/companion/web-urls';
import { isReadCall, WorkspaceToolRefusal, workspaceToolSchema } from '@nix/companion/tool-args';
import type { StructureFingerprint } from '@nix/companion';
import { Button, Icon, Text } from '@nix/ui';
import { ChevronRight } from 'lucide-react';
import type { WorkspaceToolArgs } from '@nix/companion/tool-args';
import { memo, useEffect, useRef, useState, type ComponentProps, type ReactElement } from 'react';
import { readActionReceipt, writeActionReceipt } from '../action-receipts';
import { writeMayRunWithoutAsking } from '../approval/write-gate';
import type { EditedRequest } from '../approval/edit-request';
import { readReadWithoutAsking } from '@nix/web-foundation/lib/device-preferences';
import { createFileReader } from '../pet-file-reader';
import {
  APPLYING_WITHOUT_ASKING,
  CHANGES_REQUESTED,
  DECLINED_BY_USER,
  DONE_WITHOUT_ASKING,
  NOT_RUN,
  REQUESTING_CHANGES,
  WITHOUT_ASKING_SUFFIX,
  buildOutcome,
  revisionFeedback,
} from './receipts';
import { afterWrite } from '../approval/prepare-write';
import { PetWorkToolCard } from './tool-card';

const LOCKED_IN_THREAD =
  'That content is locked. A companion in a chat thread cannot read locked notes, because everyone in the thread would see the reply.';

/** Whether a tool call reads the open web (nix_web_search or nix_web_read). */
function isWebTool(tool: PetToolCall): boolean {
  return /"operation"\s*:\s*"web_(?:read|search)"/.test(tool.arguments);
}

/** The operation of a read, or undefined for a change (or a request nobody can read). */
function readOperation(tool: PetToolCall): string | undefined {
  try {
    const args = workspaceToolSchema.safeParse(JSON.parse(tool.arguments));
    return args.success && isReadCall(args.data.operation, args.data.query)
      ? args.data.operation
      : undefined;
  } catch {
    return undefined;
  }
}

function PetWorkToolsView({
  runtime,
  workspaceId,
  petId,
  petName = 'your companion',
  onChange,
  onNeedsDecisionChange,
  applyWithoutAsking = false,
  applyExemptToolIds = [],
  client,
  noteScope,
  messageId,
  memorySource,
  memoryMode = 'ask',
}: {
  /** The owner's memory setting (Settings > AI > Memory); `ask` when unknown. */
  readonly memoryMode?: PetMemoryMode;
  readonly noteScope?: { readonly rootItemId: string; readonly readOnly: boolean } | undefined;
  /** A chat message whose thread this pet's turn is in: its tools and approvals belong to that turn's own conversation. */
  readonly messageId?: string | undefined;
  /** The conversation or message item this chat is in, recorded beside a fact the pet saves. */
  readonly memorySource?:
    { kind: 'conversation' | 'message'; id: string; title: string; author: string } | undefined;
  readonly runtime: PetConnection;
  readonly workspaceId: string;
  readonly petId: string;
  readonly petName?: string;
  readonly onChange: (value: PetConnection) => void;
  /** Reports the ids of the pending tools that are waiting on the owner - never a read that runs
   * without asking, nor one already decided - so the header, avatar and launcher only say
   * "needs approval" when that is true. Called whenever the set changes. */
  readonly onNeedsDecisionChange?: (toolIds: readonly string[]) => void;
  /** Lane F: the owner's per-conversation switch to run clean
   * writes without a click. Only `canApplyWithoutAsking` writes whose preview loaded with no
   * problems run on their own; a preview that failed, or a write with problems, still waits. */
  readonly applyWithoutAsking?: boolean;
  /** Writes that were already waiting on screen when the switch was turned on. The switch only
   * covers what arrives after it: one tap on a ghost button must not approve a card the owner
   * was in the middle of reading. */
  readonly applyExemptToolIds?: readonly string[];
  readonly client: NixClient;
}): ReactElement {
  const lock = useRef(false);
  const [showSteps, setShowSteps] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [decisions, setDecisions] = useState<Record<string, string>>({});
  const [progress, setProgress] = useState<Record<string, string>>({});
  const [readWithoutAsking, setReadWithoutAsking] = useState(() => readReadWithoutAsking());
  // A workspace set to "ask each time" shows every web search or page on a card, whatever the device's
  // "read without asking" says. Unknown counts as ask: a failed lookup never opens the web.
  const [webAsk, setWebAsk] = useState(true);
  const hasWebTool = (runtime.tools ?? []).some(isWebTool);
  useEffect(() => {
    if (!hasWebTool) return;
    let current = true;
    void client
      .query(workspaces.workspaceById(workspaceId))
      .then((workspace) => {
        if (current) setWebAsk(workspace.petsReadWeb !== 'on');
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [client, workspaceId, hasWebTool]);
  // shortcut: the browser knows only addresses from earlier web results, not the person's own words, so a typed address
  // gets a card here; upgrade when the runtime carries the conversation's messages.
  const webResults = (runtime.tools ?? []).filter(isWebTool);
  const webKnownUrls = knownWebUrls(
    [],
    webResults.map((t) => t.result),
  );
  const isUnknownWebRead = (tool: PetToolCall) => {
    if (!/"operation"\s*:\s*"web_read"/.test(tool.arguments)) return false;
    try {
      const { query } = JSON.parse(tool.arguments) as { query?: string };
      return !webKnownUrls.has((query ?? '').trim());
    } catch {
      return true;
    }
  };
  const readsWithoutAsking = (tool: PetToolCall) =>
    readWithoutAsking && !(webAsk && isWebTool(tool)) && !isUnknownWebRead(tool);
  // Whether a pending write's own preview has problems, reported by each `PetWorkToolCard` once
  // its preview loads. A write with problems is auto-declined (see `hasProblems` below) rather
  // than shown to the owner, so it must never count towards `needsDecision` either.
  const [hasProblems, setHasProblems] = useState<Record<string, boolean>>({});
  // Whether a pending write's preview failed to load, reported by its card. Such a write can
  // never run on its own under `applyWithoutAsking`, so it counts towards `needsDecision`.
  const [previewFailed, setPreviewFailed] = useState<Record<string, boolean>>({});
  // The owner's sentence for an approved write refused before it changed anything. Kept in
  // memory only: receipts in session storage hold outcomes, never document text.
  // Tools the server held after "Apply without asking" sent them: they wait for a click.
  const [held, setHeld] = useState<ReadonlySet<string>>(new Set());
  // Writes this tab approved for the server to run, so the tab refreshes what they changed.
  // shortcut: touched parents are the call's own parent and item, which misses run_action's item
  // ids; upgrade by returning touchedParents in the tool state.
  const serverApproved = useRef(new Map<string, WorkspaceToolArgs>());
  const [ownerReasons, setOwnerReasons] = useState<Record<string, string>>({});

  useEffect(() => {
    const changed = () => {
      setReadWithoutAsking(readReadWithoutAsking());
    };
    window.addEventListener('nix-pet-device-changed', changed);
    return () => {
      window.removeEventListener('nix-pet-device-changed', changed);
    };
  }, []);

  useEffect(() => {
    for (const tool of runtime.tools ?? []) {
      const args = serverApproved.current.get(tool.id);
      if (args === undefined || (tool.status !== 'completed' && tool.status !== 'failed')) continue;
      serverApproved.current.delete(tool.id);
      if (tool.status !== 'completed') continue;
      afterWrite(client, workspaceId, args, {
        text: tool.result,
        readOnly: false,
        touchedParents: [args.parentId || null, args.itemId],
        lockedContent: false,
      });
    }
  }, [runtime.tools, client, workspaceId]);

  function decisionKey(tool: PetToolCall) {
    return `tool:${workspaceId}:${petId}${noteScope ? `:note:${noteScope.rootItemId}` : ''}:${tool.id}`;
  }
  function appliesWithoutAsking(tool: PetToolCall) {
    return applyWithoutAsking && !applyExemptToolIds.includes(tool.id);
  }

  // The pet's reads carry the owner's unlocks, so once any read in this conversation returned
  // content from under a lock, no write applies without asking: injected text could otherwise
  // copy what was read out to somewhere unlocked, in this turn or any later one, since the
  // model's thread keeps the result. The worker holds the mark for the thread's whole life, so
  // every tab and every later turn sees the same answer.
  const conversationReadLockedContent = runtime.lockedRead;

  const needsDecision = (runtime.tools ?? [])
    .filter((tool) => {
      if (tool.status !== 'pending' || tool.planBinding != null) return false;
      const key = decisionKey(tool);
      if (decisions[key] || readActionReceipt(key)) return false;
      if (hasProblems[tool.id]) return false;
      let parsed: ReturnType<typeof workspaceToolSchema.safeParse>;
      try {
        parsed = workspaceToolSchema.safeParse(JSON.parse(tool.arguments));
      } catch {
        return true;
      }
      if (!parsed.success) return true;
      if (
        isReadCall(parsed.data.operation, parsed.data.query) &&
        (parsed.data.operation === 'remember'
          ? memoryMode === 'always' && !conversationReadLockedContent
          : readsWithoutAsking(tool))
      )
        return false;
      return !(
        appliesWithoutAsking(tool) &&
        writeMayRunWithoutAsking(parsed.data) &&
        !previewFailed[tool.id] &&
        !held.has(tool.id) &&
        !conversationReadLockedContent
      );
    })
    .map((tool) => tool.id);
  const needsDecisionKey = needsDecision.join(',');
  useEffect(() => {
    onNeedsDecisionChange?.(needsDecisionKey ? needsDecisionKey.split(',') : []);
  }, [needsDecisionKey, onNeedsDecisionChange]);

  // The claim/fence/ledger contract below is security-relevant and must stay behaviourally
  // identical to how it always ran: claim on the server before any write, one approval executes
  // at most once, a fence guards every structure write, and a build ledger resumes a blueprint
  // build exactly where it left off. Only which component calls it, and how its outcome is
  // presented, may change around it.
  // Returns whether this call actually started the decision (security fix S3): a call that
  // returns early because the lock is already held, or the tool is no longer pending, returns
  // false without doing anything. `ReadActivityRow` only remembers a tool as "already auto-run"
  // once this returns true, so a second auto-run read that arrived while the first was still in
  // flight is retried once the first finishes, instead of being silently stalled forever.
  async function resolve(
    tool: PetToolCall,
    approved: boolean,
    fence?: StructureFingerprint,
    refusalResult?: string,
    reportProgress?: (completed: number, total: number) => void,
    withoutAsking = false,
    refusalQuotesLockedContent = false,
    edited?: EditedRequest,
  ): Promise<boolean> {
    const key = decisionKey(tool);
    if (
      lock.current ||
      tool.status !== 'pending' ||
      tool.planBinding != null ||
      decisions[key] ||
      readActionReceipt(key)
    )
      return false;
    lock.current = true;
    const requestingChanges = !approved && revisionFeedback(refusalResult ?? '') !== undefined;
    // An auto-run never says the owner approved anything: its receipt names the switch from
    // the first moment, the way `readStatusText` guards an auto-run read.
    const submitted = withoutAsking
      ? APPLYING_WITHOUT_ASKING
      : approved
        ? 'Approval submitted. Waiting for confirmation.'
        : requestingChanges
          ? REQUESTING_CHANGES
          : 'Declined. Waiting for confirmation.';
    // A stale poll or reopening the panel must not ask for the same decision again.
    // This receipt only hides repeat prompts; the worker claim still gates execution.
    writeActionReceipt(key, submitted);
    setDecisions((old) => ({ ...old, [key]: submitted }));
    setBusy(true);
    setError('');
    const requestId = crypto.randomUUID();
    const signal = AbortSignal.timeout(90000);
    try {
      // When the companion runs approved writes, approval is one call: the server claims, runs
      // the write with the fence and answers through the tool state. Declines and app-only tools
      // keep the claim-run-result path below.
      const serverArgs =
        approved && runtime.serverWrites
          ? workspaceToolSchema.parse(JSON.parse(edited?.arguments ?? tool.arguments))
          : undefined;
      if (serverArgs !== undefined && !APP_ONLY_OPERATIONS.has(serverArgs.operation)) {
        const scope = {
          workspaceId,
          petId,
          ...(noteScope ? { rootItemId: noteScope.rootItemId } : {}),
          ...(messageId ? { messageId } : {}),
        };
        try {
          const reply = await client.execute(
            pets.runtime({
              operation: 'tool_approve',
              ...scope,
              toolId: tool.id,
              requestId,
              approvedOperation: serverArgs.operation,
              fingerprint: fence ?? '',
              editedArguments: edited?.arguments ?? '',
              editNote: edited?.note ?? '',
              automatic: withoutAsking,
            }),
            { signal },
          );
          const receipt = reply.tools?.find((value) => value.id === tool.id);
          onChange(reply);
          if (receipt?.status === 'pending' && withoutAsking) {
            // The server's own rules held it: the card asks instead.
            setHeld((old) => new Set(old).add(tool.id));
            writeActionReceipt(key, '');
            setDecisions((old) =>
              Object.fromEntries(Object.entries(old).filter(([k]) => k !== key)),
            );
            return true;
          }
          if (receipt?.status !== 'claimed' || receipt.claimId !== requestId)
            throw new Error('Tool was claimed elsewhere.');
        } catch (cause) {
          // Reconcile once: a claim under this requestId is ours, a foreign or settled one is not.
          const observed = await client.execute(pets.runtime({ operation: 'read', ...scope }), {
            signal,
          });
          const receipt = observed.tools?.find((value) => value.id === tool.id);
          onChange(observed);
          if (receipt?.status === 'claimed' && receipt.claimId === requestId) {
            serverApproved.current.set(tool.id, serverArgs);
            return true;
          }
          const foreign =
            receipt?.status === 'claimed' ||
            receipt?.status === 'completed' ||
            receipt?.status === 'failed' ||
            receipt?.status === 'interrupted';
          if (!foreign) throw cause;
          const outcome =
            receipt.status === 'claimed' ? 'Running in another session.' : 'Already settled.';
          writeActionReceipt(key, outcome);
          setDecisions((old) => ({ ...old, [key]: outcome }));
          return true;
        }
        serverApproved.current.set(tool.id, serverArgs);
        return true;
      }
      // Claim on the server BEFORE any write. A lost claim response must never lead to execution.
      let claimed: PetConnection;
      try {
        claimed = await client.execute(
          pets.runtime({
            operation: 'tool_claim',
            workspaceId,
            petId,
            ...(noteScope ? { rootItemId: noteScope.rootItemId } : {}),
            ...(messageId ? { messageId } : {}),
            toolId: tool.id,
            requestId,
          }),
          { signal },
        );
        const receipt = claimed.tools?.find((value) => value.id === tool.id);
        if (receipt?.status !== 'claimed' || receipt.claimId !== requestId)
          throw new Error('Tool was claimed elsewhere.');
      } catch (cause) {
        // Another tab or a CLI executor can settle the tool after this panel saw it pending.
        // Reconcile the exact tool once; observing a claim never gives this caller its ownership.
        const observed = await client.execute(
          pets.runtime({
            operation: 'read',
            workspaceId,
            petId,
            ...(noteScope ? { rootItemId: noteScope.rootItemId } : {}),
            ...(messageId ? { messageId } : {}),
          }),
          { signal },
        );
        const receipt = observed.tools?.find((value) => value.id === tool.id);
        const foreignClaim =
          receipt?.status === 'claimed' && receipt.claimId !== '' && receipt.claimId !== requestId;
        const terminal =
          receipt?.status === 'completed' ||
          receipt?.status === 'failed' ||
          receipt?.status === 'interrupted';
        if (!foreignClaim && !terminal) throw cause;
        onChange(observed);
        const outcome = foreignClaim ? 'Running in another session.' : 'Already settled.';
        writeActionReceipt(key, outcome);
        setDecisions((old) => ({ ...old, [key]: outcome }));
        return true;
      }
      onChange(claimed);
      let toolResult = refusalResult ?? DECLINED_BY_USER;
      let toolSuccess = false;
      let toolImage: string | undefined;
      let notRun: string | undefined;
      // A declined result (its problems) can quote a locked note just as a read can.
      let toolLockedContent = refusalQuotesLockedContent;
      let toolReadOnly = true;
      if (approved) {
        try {
          const { runWorkspaceTool, createCompanionBodies, defaultClock, defaultIds } =
            await import('@nix/companion');
          const args = workspaceToolSchema.parse(JSON.parse(edited?.arguments ?? tool.arguments));
          const source = memorySource ?? conversationMemorySource(runtime);
          const outcome = await runWorkspaceTool(
            {
              core: client,
              collab: client,
              bodies: createCompanionBodies(client),
              clock: defaultClock(),
              ids: defaultIds(),
              files: createFileReader(client),
            },
            workspaceId,
            edited?.arguments ?? tool.arguments,
            signal,
            {
              chatReceipt: true,
              ...(args.operation === 'read_view' && !messageId
                ? { deferOpaqueViewSharingCheck: true }
                : {}),
              ...(noteScope ? { scope: noteScope } : {}),
              ...(source ? { memorySource: source } : {}),
              // A card the owner clicked approves this exact web read; an auto-run never does.
              ...(isWebTool(tool)
                ? {
                    webApproved: !withoutAsking,
                    webKnownUrls,
                    webReadsWithoutCard: webResults.filter(
                      (t) => t.status === 'completed' && t.arguments.includes('"web_read"'),
                    ).length,
                  }
                : {}),
              toolId: tool.id,
              claimId: requestId,
              ...(fence === undefined ? {} : { fence }),
              ...(reportProgress === undefined ? {} : { onProgress: reportProgress }),
            },
          );
          // An owner's edit is what ran, so the pet hears it before the result.
          toolResult = outcome.text;
          toolImage = outcome.image;
          toolSuccess = true;
          toolLockedContent = outcome.lockedContent;
          toolReadOnly = outcome.readOnly;
          afterWrite(client, workspaceId, args, outcome);
        } catch (reason) {
          toolResult =
            reason instanceof WorkspaceToolRefusal
              ? reason.message
              : 'The operation failed or its result is uncertain. Inspect Nix before retrying a write. Do not assume success.';
          // A refusal that says so in the owner's words changed nothing: it is "not run", not
          // "didn't finish", and the owner reads their sentence rather than the model's.
          if (reason instanceof WorkspaceToolRefusal && reason.ownerMessage)
            notRun = reason.ownerMessage;
          if (reason instanceof WorkspaceToolRefusal) toolLockedContent = reason.lockedContent;
        }
      }
      // A thread's reply is read by everyone in it, and this browser holds the owner's unlocks, so a turn in a
      // thread never gets content from under a lock: it learns only that the item is locked.
      if (messageId && toolLockedContent && !(toolSuccess && !toolReadOnly)) {
        toolResult = LOCKED_IN_THREAD;
        toolSuccess = false;
        toolImage = undefined;
      }
      // An owner's edit is what ran - or what failed - so the pet hears it with every outcome.
      if (approved && edited) toolResult = `${edited.note}\n${toolResult}`;
      const result = await client.execute(
        pets.runtime({
          operation: 'tool_result',
          workspaceId,
          petId,
          ...(noteScope ? { rootItemId: noteScope.rootItemId } : {}),
          ...(messageId ? { messageId } : {}),
          toolId: tool.id,
          requestId,
          toolResult,
          toolSuccess,
          toolLockedContent,
          ...(toolImage === undefined ? {} : { toolImage }),
        }),
        { signal },
      );
      onChange(result);
      if (approved && toolSuccess) {
        const args = workspaceToolSchema.parse(JSON.parse(edited?.arguments ?? tool.arguments));
        const build = args.operation === 'build_blueprint' ? buildOutcome(toolResult) : undefined;
        const completed = build?.ledger.filter((entry) => entry.status === 'done').length;
        const outcome =
          build === undefined
            ? 'Completed.'
            : build.complete
              ? `Built ${String(completed)} of ${String(build.ledger.length)}.`
              : `Stopped after ${String(completed)} of ${String(build.ledger.length)}.`;
        const receipt = !withoutAsking
          ? outcome
          : outcome === 'Completed.'
            ? DONE_WITHOUT_ASKING
            : outcome + WITHOUT_ASKING_SUFFIX;
        writeActionReceipt(key, receipt);
        setDecisions((old) => ({ ...old, [key]: receipt }));
      } else if (approved && notRun !== undefined) {
        const reason = notRun;
        writeActionReceipt(key, NOT_RUN);
        setDecisions((old) => ({ ...old, [key]: NOT_RUN }));
        setOwnerReasons((old) => ({ ...old, [tool.id]: reason }));
      } else if (!approved) {
        const receipt = requestingChanges ? CHANGES_REQUESTED : 'Declined';
        writeActionReceipt(key, receipt);
        setDecisions((old) => ({ ...old, [key]: receipt }));
      }
    } catch {
      // UX fix U23: name the recovery, not the failure - reload from the menu, then check the
      // workspace, before asking the pet again.
      setError(
        requestingChanges
          ? "We couldn't confirm that the feedback was sent. Reload the conversation from the menu before trying again."
          : "We couldn't confirm this change. Reload the conversation from the menu and check your workspace before asking again.",
      );
    } finally {
      lock.current = false;
      setBusy(false);
      setProgress((old) =>
        Object.fromEntries(Object.entries(old).filter(([id]) => id !== tool.id)),
      );
    }
    return true;
  }

  const tools = runtime.tools ?? [];
  // UX fix U16: the section - and its label - only exist when there is something to show.
  if (tools.length === 0) return <></>;

  // Finished look-ups fold behind one line. Everything the owner may act on stays out: a change
  // with its Undo, a failure, a request still waiting, and a read they had to approve.
  const done = tools.filter((tool) => tool.status === 'completed' && tool.planBinding == null);
  const operations = new Map(done.map((tool) => [tool.id, readOperation(tool)]));
  const folded = new Set(
    done.length < 2
      ? []
      : done
          .filter((tool) => {
            const operation = operations.get(tool.id);
            return operation !== undefined && operation !== 'remember' && readsWithoutAsking(tool);
          })
          .map((tool) => tool.id),
  );
  const changes = done.filter((tool) => operations.get(tool.id) === undefined).length;

  return (
    <section
      aria-label={`${petName}'s activity`}
      className="flex min-w-0 flex-col gap-1 wrap-anywhere"
    >
      {folded.size > 0 ? (
        <Button
          variant="subtle"
          className="self-start px-0"
          aria-expanded={showSteps}
          onClick={() => {
            setShowSteps(!showSteps);
          }}
        >
          <Icon
            icon={ChevronRight}
            size="sm"
            className={`motion-safe:transition-transform ${showSteps ? 'rotate-90' : ''}`}
          />
          <Text as="span" variant="note" tone="muted">
            {String(done.length)} steps
            {changes > 0 ? ` · ${String(changes)} ${changes === 1 ? 'change' : 'changes'}` : ''}
          </Text>
        </Button>
      ) : null}
      {tools.map((tool) =>
        tool.status === 'planned' || tool.status === 'adopted' || tool.planBinding != null ? (
          <Text key={tool.id} variant="note" tone="muted">
            {tool.planBinding == null ? (
              'Preparing the common plan review…'
            ) : (
              <a
                href={`/w/${workspaceId}/pet/plans/${tool.planBinding.runId}/review`}
                className="inline-flex min-h-(--control-lg) items-center underline"
              >
                {tool.status === 'completed' ||
                tool.status === 'failed' ||
                tool.status === 'interrupted'
                  ? 'Open plan results'
                  : 'Open the prepared plan'}
              </a>
            )}
          </Text>
        ) : (
          // Hidden, not unmounted: a card holds what its Undo needs.
          <div key={tool.id} hidden={folded.has(tool.id) && !showSteps}>
            <PetWorkToolCard
              tool={tool}
              client={client}
              workspaceId={workspaceId}
              noteScope={noteScope}
              petName={petName}
              busy={busy}
              readWithoutAsking={readsWithoutAsking(tool)}
              memoryMode={memoryMode}
              applyWithoutAsking={appliesWithoutAsking(tool)}
              followsLockedRead={conversationReadLockedContent || held.has(tool.id)}
              progress={progress[tool.id]}
              onBuildProgress={(message) => {
                setProgress((old) => ({ ...old, [tool.id]: message }));
              }}
              onProblemsChange={(problems) => {
                setHasProblems((old) =>
                  old[tool.id] === problems ? old : { ...old, [tool.id]: problems },
                );
              }}
              onPreviewFailedChange={(failed) => {
                setPreviewFailed((old) =>
                  old[tool.id] === failed ? old : { ...old, [tool.id]: failed },
                );
              }}
              submitted={decisions[decisionKey(tool)] ?? readActionReceipt(decisionKey(tool))}
              ownerReason={ownerReasons[tool.id]}
              onResolve={resolve}
              scrollAnchor={needsDecision[0] === tool.id}
            />
          </div>
        ),
      )}
      {error ? <Text role="alert">{error}</Text> : null}
    </section>
  );
}

type Props = ComponentProps<typeof PetWorkToolsView>;

/** Library-contract reason for the memo: the watch stream hands the list a fresh `runtime` object
 * up to four times a second, so props are compared by what the cards actually render. Every
 * other prop, including any added later, is compared by identity. */
function sameToolInputs(prev: Props, next: Props): boolean {
  const before = prev.runtime.tools ?? [];
  const after = next.runtime.tools ?? [];
  if (
    before.length !== after.length ||
    prev.runtime.lockedRead !== next.runtime.lockedRead ||
    prev.runtime.serverWrites !== next.runtime.serverWrites
  )
    return false;
  const sameTools = before.every((tool, index) => {
    const other = after[index];
    return (
      tool.id === other?.id &&
      tool.status === other.status &&
      tool.result === other.result &&
      tool.claimId === other.claimId &&
      tool.arguments === other.arguments
    );
  });
  if (!sameTools) return false;
  if ((prev.applyExemptToolIds ?? []).join() !== (next.applyExemptToolIds ?? []).join())
    return false;
  const was = prev as Record<string, unknown>;
  const now = next as Record<string, unknown>;
  return [...new Set([...Object.keys(was), ...Object.keys(now)])].every(
    (key) => key === 'runtime' || key === 'applyExemptToolIds' || Object.is(was[key], now[key]),
  );
}

export const PetWorkTools = memo(PetWorkToolsView, sameToolInputs);
