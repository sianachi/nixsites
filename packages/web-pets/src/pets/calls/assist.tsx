import { checkedSelection, selectedViewId } from '../selected-view';
import {
  assistArguments,
  callDestinationAllowed,
  destinationLabels as destinations,
  destinationPath,
} from '@nix/companion/call-shortcuts';
import { locks, workspaces, type NixClient } from '@nix/api-client';
import type { CompanionCanvas, CompanionPorts, StructureFingerprint } from '@nix/companion';
import {
  isReadCall,
  WorkspaceToolRefusal,
  workspaceToolSchema,
  type WorkspaceToolArgs,
} from '@nix/companion/tool-args';
import { Button, Icon, Text, cn, focusRing } from '@nix/ui';
import { useRouteDialog } from '@nix/web-foundation/layout/route-dialog-context';
import { activateVoiceControl } from '@nix/web-foundation/lib/voice-control';
import { notifyItemChildrenChanged } from '@nix/web-foundation/lib/item-children-changed';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useAuth } from '@nix/web-platform/auth/auth-provider';
import { parsePanes } from '@nix/web-platform/panes/pane-state';
import { MousePointer2 } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { z } from 'zod';

import { ApprovalCard, type WriteDecision } from '../approval/approval-card';
import {
  type VoiceApproval,
  ApprovalActions,
  ApprovalFrame,
  touchLink,
} from '../approval/approval-frame';
import { afterWrite } from '../approval/prepare-write';
import { ChatDestination } from '../chat/chat-destination';
import { createFileReader } from '../pet-file-reader';
import { readRequestHeadline } from '../work-tools/read-sentence';
import { REVISION_FEEDBACK_PREFIX } from '../work-tools/receipts';
import { ChatReview } from './chat-review';
import { createCallCanvas } from './canvas-port';
import type { CallLaunch } from './media-host';
import { eventNavigation, itemNavigation } from './open-item';
import { VerbalDecision } from './verbal-decision';
import type { Outcome, Request, Voice } from './voice';
import {
  boundedCallResult,
  canShareRead,
  isWebRead,
  parseWorkspaceCall,
  rememberAssignment,
  workspaceWriteReceipt,
  writeIntent,
  type WriteAssignment,
} from './workspace-actions';

type Action = z.infer<typeof assistArguments>;
type Destination = Action['destination'];

export function parseAssist(raw: string): Action | null {
  if (raw.length > 40_000 || raw.includes('\\u0000')) return null;
  try {
    const input: unknown = JSON.parse(raw);
    // Older calls can supply a draft. Only the caller's own transcript may
    // populate the composer, so discard provider text before validation.
    if (
      input &&
      typeof input === 'object' &&
      'action' in input &&
      input.action === 'review_in_chat' &&
      'text' in input &&
      typeof input.text === 'string'
    )
      input.text = '';
    return assistArguments.parse(input);
  } catch {
    return null;
  }
}

export function proposedWrite(
  action: Action,
  parentId: string | null,
  dueKey?: string,
): WorkspaceToolArgs {
  const task = action.action === 'add_task';
  if ((!task && action.action !== 'create_note') || !action.title || (task && !parentId))
    throw new Error('Missing destination or title');
  const due = task ? action.text.trim() : '';
  if (due && (!dueKey || !z.iso.date().safeParse(due).success))
    throw new Error('Dated tasks need a due date field and a valid date.');
  const entry = { title: action.title, ...(due && dueKey ? { values: { [dueKey]: due } } : {}) };
  return workspaceToolSchema.parse({
    operation: task ? 'create_entries' : 'create_note',
    parentId: parentId ?? '',
    itemId: '',
    title: task ? '' : action.title,
    markdown: task ? '' : action.text,
    query: '',
    propertiesJson: '',
    specJson: task ? JSON.stringify({ entries: [entry] }) : '',
  });
}

const createdNote = z.object({
  id: z.uuid(),
  created: z.literal(true),
  contentConfirmed: z.literal(true),
});
const createdTask = z.object({
  created: z.array(z.object({ index: z.literal(0), id: z.uuid() })).length(1),
  failed: z.never().optional(),
  notAttempted: z.tuple([]),
  contentConfirmed: z.literal(true).optional(),
});

export function confirmedWrite(operation: string, text: string): boolean {
  try {
    const result: unknown = JSON.parse(text);
    if (operation === 'create_note') return createdNote.safeParse(result).success;
    return operation === 'create_entries' && createdTask.safeParse(result).success;
  } catch {
    return false;
  }
}

async function workspaceTools(client: NixClient, signal: AbortSignal, canvas?: CompanionCanvas) {
  const tools = await import('@nix/companion');
  signal.throwIfAborted();
  const ports: CompanionPorts = {
    core: client,
    collab: client,
    bodies: tools.createCompanionBodies(client),
    ids: tools.defaultIds(),
    clock: tools.defaultClock(),
    files: createFileReader(client),
    ...(canvas === undefined ? {} : { canvas }),
  };
  return { tools, ports };
}

function visibleTarget(name: Destination, workspaceId: string): DOMRect | null {
  if (name === 'none') return null;
  const path = destinationPath(name, workspaceId);
  for (const target of document.querySelectorAll<HTMLAnchorElement>(
    `a[data-companion-destination="${name}"]`,
  )) {
    if (
      target.origin !== window.location.origin ||
      target.pathname !== path ||
      target.search ||
      target.hash
    )
      continue;
    if (
      typeof target.checkVisibility === 'function' &&
      !target.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    )
      continue;
    if (target.closest('[hidden], [inert], [aria-hidden="true"]')) continue;
    const box = target.getBoundingClientRect();
    const left = Math.max(0, box.left);
    const top = Math.max(0, box.top);
    const right = Math.min(window.innerWidth, box.right);
    const bottom = Math.min(window.innerHeight, box.bottom);
    if (right <= left || bottom <= top) continue;
    const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
    if (target.contains(hit)) return new DOMRect(left, top, right - left, bottom - top);
  }
  return null;
}

/** Draw a non-interactive outline on a visible navigation link. */
export function Pointer({
  name,
  workspaceId,
  onLost,
}: {
  readonly name: Destination;
  readonly workspaceId: string;
  readonly onLost: () => void;
}): ReactNode {
  const { key } = useLocation();
  const [origin] = useState(key);
  const [box, setBox] = useState<DOMRect | null>(null);
  const lost = useEffectEvent(onLost);
  useEffect(() => {
    if (key !== origin) {
      lost();
      return;
    }
    let removed = false;
    function refresh() {
      if (removed) return;
      const next = visibleTarget(name, workspaceId);
      if (!next) {
        removed = true;
        setBox(null);
        lost();
        return;
      }
      setBox((prior) =>
        prior?.x === next.x &&
        prior.y === next.y &&
        prior.width === next.width &&
        prior.height === next.height
          ? prior
          : next,
      );
    }
    const initial = requestAnimationFrame(refresh);
    const timer = setInterval(refresh, 125);
    return () => {
      cancelAnimationFrame(initial);
      clearInterval(timer);
    };
  }, [key, origin, name, workspaceId]);
  if (!box || key !== origin) return null;
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed z-70 rounded-md text-accent-text ring-2 ring-accent-fill"
      style={{ left: box.x, top: box.y, width: box.width, height: box.height }} // design-token-exempt: measured viewport bounds of the visible link
    >
      <span className="absolute right-0 bottom-0 translate-y-1/2">
        <Icon icon={MousePointer2} size="md" />
      </span>
    </div>
  );
}

export interface Tool extends Request {
  automatic: boolean;
  allowEverything?: boolean;
  automaticRead?: boolean;
}

interface AssistProps {
  readonly voice: Voice;
  readonly workspaceId: string;
  readonly launch: CallLaunch;
  readonly request: Tool;
  readonly held: boolean;
  readonly automatic: boolean;
  readonly readWithoutAsking?: boolean;
  readonly onFact: (text: string) => boolean;
  readonly onPoint: (name: Destination) => void;
  readonly onDone: (message: string) => void;
  readonly onReview?: () => void;
  readonly onGuided?: () => void;
  readonly verbal?: boolean;
  readonly spokenRequest?: string;
  readonly onHeld?: () => void;
}

interface Review {
  readonly args: WorkspaceToolArgs;
  readonly held: boolean;
  readonly taskStructure?: StructureFingerprint;
}

// A fresh provider tool ID must not retry a write with an uncertain or confirmed receipt.
const dispatched = new WeakMap<Voice, Map<string, WriteAssignment>>();
const heldCalls = new WeakSet<Voice>();
const checkDestination =
  'Check the destination before retrying. The change could not be confirmed.';

export function Assist(props: AssistProps): ReactNode {
  return <AssistRequest key={props.request.id} {...props} />;
}

function AssistRequest({
  voice,
  workspaceId,
  launch,
  request,
  held,
  automatic,
  readWithoutAsking,
  onFact,
  onPoint,
  onDone,
  onReview,
  onGuided,
  spokenRequest,
  verbal,
  onHeld,
}: AssistProps): ReactNode {
  const client = useApiClient();
  const navigate = useNavigate();
  // Desktop keeps the editor mounted at its old address under workspace dialogs.
  // Confirm where the caller arrived and resolve “this item” from the visible screen.
  const work = useLocation();
  const location = useRouteDialog()?.location ?? work;
  const root = destinationPath('home', workspaceId);
  const inWorkspace = location.pathname === root || location.pathname.startsWith(root + '/');
  const params = new URLSearchParams(location.search);
  const { panes } = parsePanes(params);
  const primary = panes.length === 1 ? panes[0] : undefined;
  const currentParent =
    (location.pathname === root || location.pathname === root + '/') && !primary?.chat
      ? (primary?.itemId ?? null)
      : null;
  const selected =
    currentParent && (!launch.scope || launch.scope.rootItemId === currentParent)
      ? selectedViewId(params)
      : null;
  const selection = JSON.stringify([
    location.pathname,
    selected,
    panes.map((pane) => [pane.itemId, pane.chat]),
  ]);
  const scopeRoot = launch.scope?.rootItemId;
  const scopeReadOnly = launch.scope?.readOnly ?? false;
  const [raw] = useState(request.args);
  const [action] = useState(() => parseAssist(raw));
  const [canonical] = useState(() => {
    if (action?.action !== 'current_item') return action ? null : parseWorkspaceCall(raw);
    const itemId = scopeRoot ?? currentParent;
    return itemId
      ? parseWorkspaceCall(
          JSON.stringify({
            operation: 'read_item',
            itemId,
            parentId: '',
            title: '',
            markdown: '',
            query: '',
            propertiesJson: '',
          }),
        )
      : null;
  });
  const canvasHandoff = canonical?.operation === 'edit_canvas' || canonical?.operation === 'look';
  const chatReview = canvasHandoff || action?.action === 'review_in_chat';
  const reading =
    canonical !== null &&
    !canvasHandoff &&
    canonical.operation !== 'remember' &&
    isReadCall(canonical.operation, canonical.query);
  const [initialSelection] = useState(selection);
  const [initialScope] = useState(scopeRoot);
  const [parent, setParent] = useState(() => scopeRoot ?? currentParent);
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState('');
  const [preparing, setPreparing] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [manual, setManual] = useState(false);
  const [arrival, setArrival] = useState<string | null>(null);
  const finished = useRef(false);
  const execution = useRef(false);
  const lifetime = useRef<AbortController | null>(null);
  const discovery = useRef<AbortController | null>(null);
  const liveAutomatic = useRef(false);
  const liveHold = useRef(false);
  const stale =
    !inWorkspace ||
    request.args !== raw ||
    scopeRoot !== initialScope ||
    ((action?.action === 'add_task' || action?.action === 'current_item') &&
      selection !== initialSelection);
  const workspaceAllowed = launch.workspaceAccess && !stale;
  const writeAllowed = workspaceAllowed && !scopeReadOnly;
  // Visiting Daily notes can create today's note, even when the tool only requested navigation.
  const opensDailyNote = action?.action === 'navigate' && action.destination === 'daily';
  const requiresReview =
    opensDailyNote ||
    (action?.action === 'navigate' && action.destination === 'workspaces') ||
    held ||
    launch.held ||
    heldCalls.has(voice) ||
    review?.held === true;
  const canApplyAutomatically = request.automatic && automatic && !manual;
  const noPrompts = request.allowEverything === true && launch.workspaceAccess;
  const automaticRead = reading && request.automaticRead === true && !isWebRead(canonical);
  const skip =
    (automaticRead && !noPrompts && (!readWithoutAsking || requiresReview)) ||
    (noPrompts &&
      (!canApplyAutomatically ||
        requiresReview ||
        chatReview ||
        (canonical !== null && isWebRead(canonical)) ||
        (action?.action === 'add_task' && !!error)));
  const autoAuthorized = writeAllowed && canApplyAutomatically && !requiresReview;
  const opening = action?.action === 'open_item' || action?.action === 'open_event';
  const clicking = action?.action === 'click';
  const guide =
    clicking || opening || action?.action === 'highlight' || action?.action === 'navigate';
  const name = action?.destination ?? 'none';
  const canGuide =
    guide &&
    !stale &&
    !scopeRoot &&
    (opening || clicking
      ? workspaceAllowed
      : name !== 'none' &&
        callDestinationAllowed(name, {
          workspaceAccess: workspaceAllowed,
          readOnly: scopeReadOnly,
          rootItemId: scopeRoot ?? '',
        }));
  // Leave the call compact while work runs. Expanding it steals focus from workspace menus.
  // Write previews signal separately once they know whether the owner actually has to decide.
  const needsReview =
    !skip &&
    !noPrompts &&
    !executing &&
    ((canGuide && requiresReview && !arrival) ||
      (reading && workspaceAllowed && !automaticRead) ||
      (chatReview && writeAllowed && spokenRequest !== undefined) ||
      (action?.action === 'add_task' && writeAllowed && !review && (!parent || !!error)));
  const showReview = useEffectEvent(() => onReview?.());
  useLayoutEffect(() => {
    if (needsReview) showReview();
  }, [needsReview]);
  const label = clicking
    ? [action.title, action.text].filter(Boolean).join(' / ')
    : opening
      ? [action.title, action.text && action.text + ' view'].filter(Boolean).join(' / ')
      : name === 'none'
        ? ''
        : destinations[name];
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => {
      controller.abort();
    };
  }, [voice, workspaceId, scopeRoot, scopeReadOnly, workspaceAllowed]);

  useLayoutEffect(() => {
    liveAutomatic.current = autoAuthorized;
    liveHold.current = requiresReview;
  }, [autoAuthorized, requiresReview]);

  // Router observation and asynchronous writes share one completion and voice receipt.
  const done = useCallback(
    (outcome: Outcome, message: string, result?: string) => {
      if (finished.current || voice.signal.aborted) return;
      finished.current = true;
      if (result === undefined) request.respond(outcome);
      else request.respond(outcome, boundedCallResult(result));
      if (outcome === 'confirmed' || outcome === 'uncertain') voice.receipt(message);
      onDone(message);
      if (
        (action?.action === 'navigate' ||
          action?.action === 'open_item' ||
          action?.action === 'open_event') &&
        outcome === 'confirmed'
      )
        onGuided?.();
    },
    [onDone, request, voice, action, onGuided],
  );

  const origin = useRef(location.key);
  useLayoutEffect(() => {
    if ((opening || clicking) && (!canGuide || location.key !== origin.current) && !arrival) {
      lifetime.current?.abort();
      done('declined', 'The destination changed. Ask again in the current location.');
    }
  }, [opening, clicking, canGuide, location.key, arrival, done]);

  function markHeld() {
    if (heldCalls.has(voice)) return;
    heldCalls.add(voice);
    onHeld?.();
  }

  function operationSignal(): AbortSignal | undefined {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || voice.signal.aborted || finished.current || execution.current)
      return undefined;
    return AbortSignal.any([signal, voice.signal]);
  }

  async function takeClaim(signal: AbortSignal) {
    const claimed = await request.claim().catch(() => false);
    if (signal.aborted || !claimed) {
      done('declined', 'This request is no longer available.');
      return false;
    }
    return true;
  }

  async function invalidInput(signal: AbortSignal, correction: string) {
    execution.current = true;
    setExecuting(true);
    if (!(await takeClaim(signal))) return;
    done(
      'declined',
      'Nix could not validate the proposal. Nothing changed.',
      'Invalid request. Nothing changed. ' +
        correction +
        ' Correct the input once. Never repeat the same request.',
    );
  }

  async function prepareTask(itemId: string) {
    const ownSignal = lifetime.current?.signal;
    if (!action || !writeAllowed || !ownSignal || ownSignal.aborted || finished.current) return;
    discovery.current?.abort();
    const controller = new AbortController();
    discovery.current = controller;
    const signal = AbortSignal.any([ownSignal, voice.signal, controller.signal]);
    setPreparing(true);
    setError('');
    try {
      const { tools, ports } = await workspaceTools(client, signal);
      const scope = scopeRoot ? { rootItemId: scopeRoot, readOnly: scopeReadOnly } : undefined;
      const context = await tools.loadPreviewContext(
        ports,
        workspaceId,
        proposedWrite({ ...action, text: '' }, itemId),
        signal,
        scope,
      );
      if (!context.inheritedFields.some((field) => field.type === 'completion'))
        throw new Error('This list has no task completion field.');
      const due = context.inheritedFields.find((field) => field.type === 'due_date');
      const args = proposedWrite(action, itemId, due?.key);
      // The shared preview checks scope and withheld items. A protected schema read holds the
      // proposal for the owner even when this call began with unattended changes enabled.
      const underLock = await client
        .query(locks.getItemLock(itemId), { signal, forceRefresh: true })
        .then(
          (lock) => lock.locked,
          () => true,
        );
      if (!signal.aborted) setReview({ args, held: underLock, taskStructure: context.fingerprint });
    } catch {
      if (!signal.aborted)
        setError(
          'Choose an accessible task list. Dated tasks need a due date field and a valid date.',
        );
    } finally {
      if (!signal.aborted) setPreparing(false);
    }
  }

  async function guideToDestination(explicit: boolean) {
    const signal = operationSignal();
    if (!canGuide || !signal) return;
    execution.current = true;
    setExecuting(true);
    if (!(await takeClaim(signal))) return;
    if (!explicit && liveHold.current) {
      execution.current = false;
      setExecuting(false);
      return;
    }
    if (clicking) {
      onGuided?.();
      requestAnimationFrame(() => {
        if (signal.aborted || finished.current) return;
        if ((!explicit && liveHold.current) || !activateVoiceControl(action.title, action.text)) {
          done('declined', 'No unique, visible voice control matched. Try the exact label.');
          return;
        }
        done('confirmed', 'Activated ' + label + '.');
      });
      return;
    }
    if (action.action === 'highlight' && name !== 'none') {
      // The full-screen phone panel makes the workspace inert. Reveal the workspace
      // before hit testing and never report a pointer over a covered destination.
      onGuided?.();
      requestAnimationFrame(() => {
        if (signal.aborted || voice.signal.aborted || finished.current) return;
        if (!visibleTarget(name, workspaceId)) {
          done('declined', `Open the navigation to see ${label}.`);
          return;
        }
        onPoint(name);
        done('confirmed', `Highlighted ${label}.`);
      });
      return;
    }
    let path: string;
    if (opening) {
      const search = await (
        action.action === 'open_event'
          ? workspaceTools(client, signal).then(({ tools, ports }) =>
              eventNavigation(
                ports,
                tools.readView,
                workspaceId,
                action.title,
                action.text,
                currentParent,
                location.search,
                signal,
              ),
            )
          : itemNavigation(
              client,
              workspaceId,
              action.title,
              action.text,
              currentParent,
              location.search,
              signal,
            )
      ).catch(() => null);
      if (signal.aborted || finished.current) return;
      if (!explicit && liveHold.current) {
        execution.current = false;
        setExecuting(false);
        return;
      }
      if (!search) {
        done(
          'declined',
          action.action === 'open_event'
            ? 'Open the event’s calendar and try a unique, visible event title.'
            : 'Could not open a unique, available item or view. Try the exact name.',
        );
        return;
      }
      path = root + search;
    } else {
      if (name === 'none') return;
      if (opensDailyNote) {
        const current = await client
          .query(workspaces.workspaceById(workspaceId), { signal, forceRefresh: true })
          .catch(() => undefined);
        if (signal.aborted || finished.current) return;
        if (
          !explicit ||
          current?.id !== workspaceId ||
          current.lifecycleState !== 'active' ||
          !current.canUseDailyNotes
        ) {
          done(
            'declined',
            'Daily notes are unavailable here. Open your personal workspace and try again.',
          );
          return;
        }
      }
      path = destinationPath(name, workspaceId);
    }
    setArrival(path);
    function failed() {
      done('declined', 'Navigation is unavailable.');
    }
    try {
      void Promise.resolve(navigate(path)).catch(failed);
    } catch {
      failed();
    }
  }

  async function stageMemory(text: string) {
    const fact = text.trim();
    const allowed =
      inWorkspace &&
      !scopeReadOnly &&
      launch.memoryMode !== 'off' &&
      (!canonical || workspaceAllowed) &&
      fact.length > 0 &&
      fact.length <= 280 &&
      voice.spoken(fact);
    const signal = operationSignal();
    if (!allowed || !signal) {
      done('declined', 'No memory added.');
      return;
    }
    execution.current = true;
    if (!(await takeClaim(signal))) return;
    const pending = onFact(fact);
    done(
      pending ? 'pending_save' : 'declined',
      pending ? 'Memory pending until you save the call.' : 'No memory added.',
    );
  }

  async function readWorkspace(canvas?: CompanionCanvas) {
    const signal = operationSignal();
    if (!canonical || !reading || !workspaceAllowed || !signal) return;
    const args = canonical;
    execution.current = true;
    setExecuting(true);
    try {
      if (!(await takeClaim(signal))) return;
      const { tools, ports } = await workspaceTools(client, signal, canvas);
      const web = isWebRead(args);
      const scope = launch.scope;
      const outcome = await tools.runWorkspaceTool(
        ports,
        workspaceId,
        JSON.stringify(args),
        signal,
        {
          ...(scope ? { scope } : {}),
          boundedVoiceRead: true,
          ...(web ? { webApproved: true } : {}),
        },
      );
      signal.throwIfAborted();
      if (
        outcome.lockedContent ||
        outcome.unboundedSourceProvenance ||
        web ||
        args.operation === 'run_action'
      )
        markHeld();
      const readScopedItem = scope
        ? (id: string) => tools.checkNoteScopedItem(ports, workspaceId, id, signal, scope)
        : undefined;
      const currentView =
        action?.action === 'current_item' && selected && !outcome.lockedContent
          ? await checkedSelection(client, workspaceId, canonical.itemId, selected, signal)
          : undefined;
      if (!(await canShareRead(client, workspaceId, args, outcome, signal, readScopedItem))) {
        markHeld();
        done(
          'declined',
          'Nix could not share this protected or unverified result.',
          'Nix withheld this result. Ask for a specific unlocked source, or ask the caller to open it directly.',
        );
        return;
      }
      signal.throwIfAborted();
      const result =
        action?.action === 'current_item'
          ? JSON.stringify({
              itemId: canonical.itemId,
              ...(currentView ? { currentViewId: currentView.id } : {}),
            })
          : outcome.image
            ? outcome.text +
              '\nAn image is available in Nix. This call tool result contains text only.'
            : outcome.text;
      done('confirmed', 'Read completed.', result);
    } catch {
      done(
        'declined',
        'Nix could not read or share this result.',
        'Nix could not read or share this result. Check the selected item and workspace permissions.',
      );
    }
  }

  const initialize = useEffectEvent(() => {
    if (voice.signal.aborted || finished.current || skip) return;
    if (action?.action === 'current_item' && !canonical) {
      done('declined', 'Open one item or say its name.');
      return;
    }
    if (chatReview && spokenRequest !== undefined && writeAllowed) return;
    if (action?.action === 'review_in_chat') {
      done('declined', 'Chat review is unavailable for this call.');
      return;
    }
    if (canonical) {
      if (!workspaceAllowed) {
        done('declined', 'Workspace access is off for this call.');
        return;
      }
      if (canvasHandoff) {
        done(
          'declined',
          canonical.operation === 'edit_canvas'
            ? 'Open an AI chat draft to review the canvas edit. No change was made.'
            : 'Open AI chat to see a canvas picture. In this call you can read the canvas elements.',
        );
        return;
      }
      if (canonical.operation === 'remember') {
        void stageMemory(canonical.markdown);
        return;
      }
      if (reading) return;
      if (!writeAllowed) {
        done('declined', 'This conversation is read only.');
        return;
      }
      setReview({ args: canonical, held: false });
      return;
    }
    if (!action) {
      done('declined', 'This request is unsupported.');
      return;
    }
    if (action.action === 'remember') {
      void stageMemory(action.text);
      return;
    }
    if (guide) {
      if (!canGuide) done('declined', 'Workspace navigation is outside this conversation.');
      else if (!requiresReview) void guideToDestination(false);
      return;
    }
    if (!writeAllowed || !action.title) {
      done('declined', 'Changes require a title and write access in the conversation.');
      return;
    }
    if (action.action === 'add_task') {
      if (parent) void prepareTask(parent);
      else if (noPrompts && autoAuthorized) {
        const signal = operationSignal();
        if (signal)
          void invalidInput(
            signal,
            'No task list is selected. Find the requested list with nix_search, check its fields with nix_read_structure and use nix_create_entries. Ask for the list name if ambiguous.',
          );
      }
      return;
    }
    setReview({ args: proposedWrite(action, scopeRoot ?? null), held: false });
  });

  useEffect(() => {
    let current = true;
    queueMicrotask(() => {
      if (current) initialize();
    });
    return () => {
      current = false;
    };
  }, []);

  useEffect(() => {
    if (
      (!stale && (guide || (reading ? workspaceAllowed : writeAllowed))) ||
      action?.action === 'remember'
    )
      return;
    if (execution.current) return;
    done(
      'declined',
      stale
        ? 'The destination changed. Ask again in the current location.'
        : 'This conversation does not allow changes.',
    );
  }, [action, done, guide, reading, stale, workspaceAllowed, writeAllowed]);

  // Revoking automatic sharing during a read must also stop the result reaching the call.
  useLayoutEffect(() => {
    if (!skip || arrival || (executing && !reading)) return;
    lifetime.current?.abort();
    done('declined', 'Skipped a request that needs review.');
  }, [skip, executing, reading, arrival, done]);

  const navigationResult = useEffectEvent(done);
  useEffect(() => {
    if (!arrival) return;
    if (location.pathname + location.search === arrival && !location.hash) {
      navigationResult('confirmed', opensDailyNote ? 'Opening Daily notes.' : `Opened ${label}.`);
      return;
    }
    const timeout = setTimeout(() => {
      navigationResult('uncertain', 'Navigation could not be confirmed.');
    }, 3000);
    return () => {
      clearTimeout(timeout);
    };
  }, [arrival, location, label, opensDailyNote]);

  async function decide(decision: WriteDecision) {
    const signal = operationSignal();
    if (!signal) return;
    if (!decision.approved) {
      if (decision.locked) markHeld();
      if (decision.correction && !decision.locked && !requiresReview && review && writeAllowed) {
        await invalidInput(signal, decision.correction);
        return;
      }
      decline();
      return;
    }
    if (!writeAllowed || !review) return;
    // The approval card permits correction of a note's title and body.
    if (
      decision.args.operation !== review.args.operation ||
      decision.args.parentId !== review.args.parentId ||
      decision.args.itemId !== review.args.itemId
    ) {
      done('declined', 'The approved destination could not be confirmed.');
      return;
    }
    if (review.taskStructure !== undefined && decision.fence !== review.taskStructure) {
      done('declined', 'The task list changed. Ask again to review its current fields.');
      return;
    }
    const args = decision.args;
    const intent = writeIntent(workspaceId, args);
    execution.current = true;
    setExecuting(true);
    const previous = dispatched.get(voice) ?? new Map<string, WriteAssignment>();
    dispatched.set(voice, previous);
    let attempted = false;
    try {
      const { tools, ports } = await workspaceTools(client, signal);
      if (decision.withoutAsking && !liveAutomatic.current) {
        execution.current = false;
        setManual(true);
        setExecuting(false);
        return;
      }
      if (previous.has(intent)) {
        done('declined', 'This change was already attempted. Check the destination.');
        return;
      }
      if (!(await takeClaim(signal))) return;
      if (decision.withoutAsking && !liveAutomatic.current) {
        execution.current = false;
        setManual(true);
        setExecuting(false);
        return;
      }
      previous.set(intent, undefined);
      attempted = true;
      const outcome = await tools.runWorkspaceTool(
        ports,
        workspaceId,
        JSON.stringify(args),
        signal,
        { fence: decision.fence, ...(launch.scope ? { scope: launch.scope } : {}) },
      );
      afterWrite(client, workspaceId, args, outcome);
      signal.throwIfAborted();
      if (canonical) {
        const receipt = workspaceWriteReceipt(args, outcome, decision.ownerEdited === true);
        if (outcome.lockedContent || outcome.unboundedSourceProvenance) markHeld();
        if (receipt.outcome === 'confirmed') rememberAssignment(previous, intent, args);
        const message =
          receipt.progress ??
          (receipt.outcome === 'confirmed'
            ? 'Change applied.'
            : receipt.outcome === 'declined'
              ? 'No change was made.'
              : checkDestination);
        done(receipt.outcome, message, outcome.lockedContent ? undefined : receipt.result);
      } else if (!outcome.readOnly && confirmedWrite(args.operation, outcome.text))
        done(
          'confirmed',
          args.operation === 'create_entries' ? 'Task added.' : 'Note created.',
          workspaceWriteReceipt(args, outcome, JSON.stringify(args) !== JSON.stringify(review.args))
            .result,
        );
      else done('uncertain', checkDestination);
    } catch (reason) {
      if (reason instanceof WorkspaceToolRefusal) {
        previous.delete(intent);
        done(
          'declined',
          'Nix refused the change. Check the destination for an existing item or changed access.',
        );
      } else if (attempted) {
        client.invalidate(['items']);
        notifyItemChildrenChanged(workspaceId, args.parentId || null);
        done('uncertain', checkDestination);
      } else {
        done('declined', 'The change stopped before it was sent.');
      }
    }
  }

  if (skip) return null;
  const voiceApproval: VoiceApproval | undefined =
    verbal && !noPrompts
      ? (label, approve, decline) => (
          <VerbalDecision
            prompt={request.prompt}
            voice={voice}
            label={label}
            approve={approve}
            decline={decline}
          />
        )
      : undefined;
  if (executing) return <Text role="status">Checking the request with Nix…</Text>;
  if (canGuide && requiresReview && !arrival) {
    return (
      <div className="flex flex-wrap gap-2">
        {opensDailyNote && (
          <Text>Opening Daily notes creates today’s note if it does not exist.</Text>
        )}
        {voiceApproval?.(
          opensDailyNote
            ? 'Open or create today’s note'
            : clicking
              ? 'Activate a control'
              : 'Workspace navigation',
          () => {
            void guideToDestination(true);
          },
          decline,
        )}
        <Button
          variant="secondary"
          onClick={() => {
            done('declined', 'Request declined.');
          }}
        >
          Decline
        </Button>
        <Button
          variant="primary"
          onClick={() => {
            void guideToDestination(true);
          }}
        >
          {clicking ? 'Press ' : action.action === 'highlight' ? 'Highlight ' : 'Open '}
          {label}
        </Button>
      </div>
    );
  }
  async function requestChanges(feedback: string) {
    const signal = operationSignal();
    if (!signal || !workspaceAllowed) return;
    execution.current = true;
    setExecuting(true);
    if (!(await takeClaim(signal))) return;
    done('declined', 'Changes requested.', REVISION_FEEDBACK_PREFIX + feedback);
  }

  function decline() {
    done('declined', noPrompts ? 'Skipped a request that needs review.' : 'Request declined.');
  }

  if (chatReview && writeAllowed && spokenRequest !== undefined) {
    return (
      <ChatReview
        workspaceId={workspaceId}
        launch={launch}
        spoken={spokenRequest}
        onDismiss={decline}
        onContinue={(open) => {
          const signal = operationSignal();
          if (!signal) return;
          execution.current = true;
          setExecuting(true);
          void takeClaim(signal).then((claimed) => {
            if (!claimed || signal.aborted) return;
            open();
            done(
              canvasHandoff ? 'declined' : 'confirmed',
              'Chat opened. No message sent.',
              'The caller opened chat to review the request. Nothing was sent or executed. Do not retry.',
            );
            onGuided?.();
          });
        }}
      />
    );
  }
  if (reading && workspaceAllowed) {
    const ReadApproval =
      canonical.operation === 'read_canvas' ? CanvasReadApproval : WorkspaceReadApproval;
    return (
      <ReadApproval
        args={canonical}
        workspaceRoot={root}
        automatic={noPrompts || automaticRead}
        voiceApproval={!requiresReview && !isWebRead(canonical) ? voiceApproval : undefined}
        onApprove={(canvas) => {
          void readWorkspace(canvas);
        }}
        onDecline={decline}
        onRequestChanges={(feedback) => {
          void requestChanges(feedback);
        }}
      />
    );
  }
  if (!writeAllowed) return null;
  if (review) {
    return (
      <ApprovalCard
        client={client}
        workspaceId={workspaceId}
        args={review.args}
        applyWithoutAsking={canApplyAutomatically}
        skipReview={noPrompts}
        onReview={onReview}
        held={requiresReview}
        source="call"
        voiceApproval={voiceApproval}
        taskEntry={action?.action === 'add_task'}
        onRequestChanges={(feedback) => {
          void requestChanges(feedback);
        }}
        scope={launch.scope}
        onDecide={(decision) => {
          void decide(decision);
        }}
      />
    );
  }
  if (noPrompts || action?.action !== 'add_task') return null;
  return (
    <div className="flex flex-col gap-2">
      <Text variant="h5">Choose a list for {action.title}</Text>
      {error ? (
        <Text role="alert" variant="note">
          {error}
        </Text>
      ) : null}
      {preparing ? (
        <Text role="status" variant="note">
          Checking task list…
        </Text>
      ) : null}
      {scopeRoot ? null : (
        <ChatDestination
          workspaceId={workspaceId}
          parentId={parent}
          onChange={(next) => {
            discovery.current?.abort();
            setParent(next);
            setPreparing(false);
            setError('');
          }}
        />
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          onClick={() => {
            done('declined', 'Request declined.');
          }}
        >
          Decline
        </Button>
        <Button
          variant="primary"
          disabled={!parent || preparing}
          onClick={() => {
            if (parent) void prepareTask(parent);
          }}
        >
          Use this list
        </Button>
      </div>
    </div>
  );
}

interface ReadApprovalProps {
  readonly automatic: boolean;
  readonly voiceApproval?: VoiceApproval | undefined;
  readonly args: WorkspaceToolArgs;
  readonly workspaceRoot: string;
  readonly onApprove: (canvas?: CompanionCanvas) => void;
  readonly onDecline: () => void;
  readonly onRequestChanges: (feedback: string) => void;
}

function CanvasReadApproval({ onApprove, ...props }: ReadApprovalProps): ReactNode {
  const { getAccessToken } = useAuth();
  return (
    <WorkspaceReadApproval
      {...props}
      onApprove={() => {
        onApprove(createCallCanvas(getAccessToken));
      }}
    />
  );
}

function WorkspaceReadApproval({
  automatic,
  voiceApproval,
  args,
  workspaceRoot,
  onApprove,
  onDecline,
  onRequestChanges,
}: ReadApprovalProps): ReactNode {
  const read = useEffectEvent(onApprove);
  useEffect(() => {
    if (!automatic) return;
    let current = true;
    queueMicrotask(() => {
      if (current) read();
    });
    return () => {
      current = false;
    };
  }, [automatic]);
  if (automatic) return null;
  const target = args.itemId || args.parentId;
  return (
    <ApprovalFrame
      embedded
      heading={readRequestHeadline(args)}
      actions={(headingId) => (
        <ApprovalActions
          headingId={headingId}
          approveDisabled={false}
          approveLabel="Read and share"
          voiceApproval={voiceApproval}
          onApprove={onApprove}
          onDecline={onDecline}
          onRequestChanges={onRequestChanges}
        />
      )}
    >
      <Text variant="note">
        OpenAI can use the result in this call when Nix verifies it can be shared.
      </Text>
      {(args.operation === 'read_view' || args.operation === 'read_canvas') && args.query ? (
        <Text variant="note" className="whitespace-pre-wrap break-words">
          {args.query}
        </Text>
      ) : null}
      {args.operation === 'run_action' && args.specJson ? (
        <Text variant="note" className="whitespace-pre-wrap break-words">
          {args.specJson}
        </Text>
      ) : null}
      {target ? (
        <Link
          className={cn('underline', touchLink, focusRing)}
          to={workspaceRoot + '?item=' + target}
        >
          Inspect the item
        </Link>
      ) : null}
    </ApprovalFrame>
  );
}
