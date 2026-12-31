import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { X } from 'lucide-react';
import { createPortal } from 'react-dom';

import { Button } from './Button';
import { Icon } from '../primitives/Icon';
import { Text } from '../primitives/Text';

/**
 * Undo history shared by every screen. An action calls `push(label, undo)` the moment it happens;
 * `undo` must reverse only that action from the *current* state (re-read it, do not restore a
 * snapshot), so later edits survive - the contract `useUndoRemove` already follows. Several steps
 * deep (newest first); Ctrl/Cmd+Z undoes the latest unless focus is in a text field.
 * Without a provider (a unit test, a story) `push` is a no-op.
 */
export interface UndoApi {
  /** Record an action just taken. `label` is past tense and names the thing: "Removed Q3 roadmap". */
  readonly push: (label: string, undo: () => void | Promise<void>) => void;
  /** Undo the newest entry; resolves once it has run. Nothing happens when history is empty. */
  readonly undoLatest: () => Promise<void>;
  /** Steps available. */
  readonly depth: number;
  /** Say something on the status line that is not an undoable action: "Link copied". */
  readonly notify: (text: string, action?: StatusAction) => void;
}

// Only explicit, user-facing refusals are safe to put on the status line.
export class UndoRefusal extends Error {}

interface Entry {
  readonly id: number;
  readonly label: string;
  readonly undo: () => void | Promise<void>;
}

interface UndoState {
  readonly api: UndoApi;
  readonly busy: boolean;
  /** What the status line says: the newest action or notice, or "Undid ..." right after an undo. */
  readonly message: {
    readonly id: number;
    readonly text: string;
    /** From the undo history, so the line offers Undo while there is history. */
    readonly undoable?: true;
    readonly state?: 'pending' | 'failed';
    readonly action?: StatusAction;
  } | null;
}

const MAX_DEPTH = 20;
/** A notice this soon after an undo entry is taken to report the same action. */
const SAME_ACTION_MS = 1000;
const idle: UndoState = {
  busy: false,
  api: {
    push: () => undefined,
    undoLatest: () => Promise.resolve(),
    depth: 0,
    notify: () => undefined,
  },
  message: null,
};
const UndoContext = createContext<UndoState>(idle);

function inTextField(target: EventTarget | null): boolean {
  // A checklist tick uses app Undo even while the native checkbox still has focus.
  if (target instanceof HTMLInputElement && target.type === 'checkbox') return false;
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
  );
}

export function UndoProvider({ children }: { readonly children: ReactNode }): ReactNode {
  // The ref is the source of truth (callbacks and the key handler read it); `depth` mirrors it.
  const entriesRef = useRef<readonly Entry[]>([]);
  const [depth, setDepth] = useState(0);
  const [message, setMessage] = useState<UndoState['message']>(null);
  const pendingRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const counter = useRef(0);
  const lastPushAt = useRef(0);

  const push = useCallback((label: string, undo: Entry['undo']) => {
    const id = ++counter.current;
    entriesRef.current = [{ id, label, undo }, ...entriesRef.current].slice(0, MAX_DEPTH);
    setDepth(entriesRef.current.length);
    lastPushAt.current = Date.now();
    setMessage({ id, text: label, undoable: true });
  }, []);

  const notify = useCallback((text: string, action?: StatusAction) => {
    // A "saved" notice from the same action as an undo entry must not take its Undo away.
    const sameAction = Date.now() - lastPushAt.current < SAME_ACTION_MS;
    setMessage({
      id: ++counter.current,
      text,
      ...(action === undefined ? (sameAction ? { undoable: true as const } : {}) : { action }),
    });
  }, []);

  const undoLatest = useCallback(async () => {
    const [latest] = entriesRef.current;
    if (latest === undefined || pendingRef.current) return;
    pendingRef.current = true;
    setBusy(true);
    const id = ++counter.current;
    setMessage({ id, text: `Undoing: ${latest.label}`, undoable: true, state: 'pending' });
    try {
      const result = latest.undo();
      if (result !== undefined) await result;
      // The user may have taken another action while the request was in flight.
      entriesRef.current = entriesRef.current.filter((entry) => entry.id !== latest.id);
      setDepth(entriesRef.current.length);
      if (counter.current === id) {
        setMessage({ id: ++counter.current, text: `Undid: ${latest.label}`, undoable: true });
      }
    } catch (reason) {
      if (entriesRef.current[0]?.id === latest.id) {
        setMessage({
          id: ++counter.current,
          text: reason instanceof UndoRefusal ? reason.message : `Could not undo: ${latest.label}`,
          undoable: true,
          state: 'failed',
        });
      }
    } finally {
      pendingRef.current = false;
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (
        event.key.toLowerCase() === 'z' &&
        (event.metaKey || event.ctrlKey) &&
        !event.shiftKey &&
        !event.altKey &&
        !event.defaultPrevented &&
        !inTextField(event.target) &&
        entriesRef.current.length > 0
      ) {
        event.preventDefault();
        void undoLatest();
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [undoLatest]);

  const value = useMemo<UndoState>(
    () => ({ api: { push, undoLatest, depth, notify }, message, busy }),
    [push, undoLatest, depth, notify, message, busy],
  );
  return <UndoContext.Provider value={value}>{children}</UndoContext.Provider>;
}

export function useUndo(): UndoApi {
  return useContext(UndoContext).api;
}

/** How long a status message stays; shared by every caller so they all feel the same. */
export const UNDO_VISIBLE_MS = 3000;
/** How soon a held message goes once the mouse or keyboard leaves it. */
const RELEASE_CHECK_MS = 500;

/** The one thing to do about a status message ("Open", "Undo"). */
export interface StatusAction {
  readonly label: string;
  readonly onAction: () => void;
  /** Shown but inert (`aria-disabled`, so it keeps focus): Undo with nothing left to undo. */
  readonly unavailable?: true;
}

/**
 * One quiet line of text with at most one text button, and a close button. It calls `onExpire` when
 * closed or after a few seconds, but not while a mouse is over it or the keyboard is on it. It never
 * takes focus. The caller owns the `role="status"` region around it, kept mounted so a new message
 * is announced.
 */
export function StatusMessage({
  id,
  text,
  action,
  persistent = false,
  onExpire,
}: {
  /** A new id restarts the timer without remounting, so a focused button keeps focus. */
  readonly id: number | string;
  readonly text: string;
  readonly action?: StatusAction | undefined;
  readonly persistent?: boolean;
  readonly onExpire: () => void;
}): ReactNode {
  const lineRef = useRef<HTMLDivElement>(null);
  const mouseOverRef = useRef(false);
  const onExpireRef = useRef(onExpire);
  useEffect(() => {
    onExpireRef.current = onExpire;
  });

  useEffect(() => {
    if (persistent) return;
    let timer: ReturnType<typeof setTimeout>;
    function expire(): void {
      // Asked at expiry rather than tracked: focus left by a mouse click or a touch must not hold it.
      if (mouseOverRef.current || lineRef.current?.querySelector(':focus-visible')) {
        timer = setTimeout(expire, RELEASE_CHECK_MS);
        return;
      }
      onExpireRef.current();
    }
    timer = setTimeout(expire, UNDO_VISIBLE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [id, persistent]);

  return (
    <div
      ref={lineRef}
      data-enter=""
      onPointerEnter={(event) => {
        // Touch has no hover: a tap would otherwise count as a mouse that never left.
        mouseOverRef.current = event.pointerType === 'mouse';
      }}
      onPointerLeave={() => {
        mouseOverRef.current = false;
      }}
      className="flex w-fit max-w-full items-center gap-3 rounded-md bg-background px-2"
    >
      <Text variant="bodySmall" as="p" className="min-w-0">
        {text}
      </Text>
      {action === undefined ? null : (
        <Button
          variant="ghost"
          {...(action.unavailable === true
            ? { 'aria-disabled': true, className: 'opacity-50' }
            : {
                onClick: () => {
                  // A mouse still resting here after the click must not hold the "Undid" line open.
                  mouseOverRef.current = false;
                  action.onAction();
                },
              })}
        >
          {action.label}
        </Button>
      )}
      <Button
        variant="subtle"
        aria-label="Dismiss message"
        title="Dismiss message"
        className="shrink-0"
        onClick={onExpire}
      >
        <Icon icon={X} size="sm" />
      </Button>
    </div>
  );
}

/**
 * The app's one status line: the newest message from the undo history or from `notify`, with Undo
 * (or the notice's own action). The next message replaces it; it goes away on its own and the
 * history stays, so Ctrl/Cmd+Z keeps working. Mount once per surface that is not inert (the shell,
 * a dialog that makes the shell inert).
 */
export function StatusLine({
  portalTarget,
}: {
  /** Move the live region into a modal without replaying notices when it closes. */
  readonly portalTarget?: HTMLElement | null;
}): ReactNode {
  const { api, message, busy } = useContext(UndoContext);
  const [expiredId, setExpiredId] = useState<number | undefined>(undefined);
  let action: StatusAction | undefined;
  if (message?.action !== undefined) {
    const own = message.action;
    action = {
      label: own.label,
      onAction: () => {
        setExpiredId(message.id);
        own.onAction();
      },
    };
  } else if (message?.undoable === true) {
    // Stays (unavailable) once history is empty, so a focused Undo never vanishes under the reader.
    action = {
      label:
        message.state === 'failed'
          ? 'Retry Undo'
          : api.depth > 1
            ? `Undo (${String(api.depth)})`
            : 'Undo',
      ...(busy || api.depth === 0 ? { unavailable: true } : {}),
      onAction: () => {
        void api.undoLatest();
      },
    };
  }

  // The live region stays mounted so a later message is announced rather than appearing with it.
  const line = (
    <div role="status" className="contents">
      {message === null || expiredId === message.id ? null : (
        <StatusMessage
          id={message.id}
          text={message.text}
          persistent={message.state !== undefined}
          action={action}
          onExpire={() => {
            setExpiredId(message.id);
          }}
        />
      )}
    </div>
  );
  return portalTarget ? createPortal(line, portalTarget) : line;
}
