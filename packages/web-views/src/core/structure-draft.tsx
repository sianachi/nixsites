import {
  createContext,
  useContext,
  useState,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
  type SetStateAction,
} from 'react';
import { isNixApiError, structure, type NixClient } from '@nix/api-client';
import { Button, Text, useUndo } from '@nix/ui';
import { useOptionalApiClient } from '@nix/web-platform/api/api-client-provider';
import type { ContainerData } from '@nix/web-collections/core/use-container';
import type { PropertyDefinition } from '@nix/web-collections/core/container-model';
import { describePlan, settingsOf, type DraftData } from './structure-plan';

export type FieldMigration = structure.FieldMigration;
export type StructureImpact = structure.StructureImpact;
interface Session {
  readonly base: DraftData;
  readonly draft: DraftData;
  readonly version: string | null;
}
interface Checked {
  readonly request: structure.StructurePlan;
  readonly impact: StructureImpact | null;
  readonly failure: string | null;
}
// Unfinished edits belong to this authenticated client. Never persist previews, item values or undo tokens.
const sessions = new WeakMap<NixClient, Map<string, Session>>();
type RemovedFields = readonly PropertyDefinition[];
const removed = new WeakMap<NixClient, Map<string, RemovedFields>>();
function rememberRemoved(client: NixClient, itemId: string, fields: RemovedFields) {
  const byItem = removed.get(client) ?? new Map<string, RemovedFields>();
  if (fields.length) byItem.set(itemId, fields);
  else byItem.delete(itemId);
  removed.set(client, byItem);
}
function start(c: ContainerData, client: NixClient | null): Session {
  const saved = client && c.itemId ? sessions.get(client)?.get(c.itemId) : undefined;
  if (saved) return saved;
  const base = settingsOf(c);
  return { base, draft: base, version: c.views?.version ?? null };
}
function message(reason: unknown): string {
  return isNixApiError(reason)
    ? (reason.detail ?? reason.message)
    : 'Could not check these changes. Check your connection and retry.';
}
function useDraftState(container: ContainerData, enabled: boolean, shared: boolean) {
  const api = useOptionalApiClient();
  const client = enabled ? api : null;
  const itemId = container.itemId;
  const undo = useUndo();
  const [session, setSession] = useState(() => start(container, shared ? client : null));
  const { base, draft, version } = session;
  const removedFields = client && itemId ? (removed.get(client)?.get(itemId) ?? []) : [];
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [attempt, setAttempt] = useState(0);
  const running = useRef(false);
  const schema = container.schema;
  // Identity binds a response to the exact draft that requested it, including during debounce.
  const plan = useMemo(() => {
    const inherited = (schema?.properties ?? []).filter(
      (f) => !base.fields.some((b) => b.key === f.key),
    );
    return describePlan(base, draft, inherited, version);
  }, [schema, base, draft, version]);
  const { request, changes } = plan;
  const dirty = changes.length > 0;
  const stale = dirty && version !== (container.views?.version ?? null);
  const problem = stale
    ? 'Views changed while you were editing. Discard this draft to load the new settings.'
    : plan.refusal;
  const shouldCheck = dirty && !!client && !!itemId && !problem;
  const result = checked?.request === request ? checked : null;
  const impact = result?.impact ?? null;
  const checking = shouldCheck && !result;
  const error =
    failure ??
    problem ??
    result?.failure ??
    impact?.issues[0] ??
    impact?.items.find((i) => i.issues.length)?.issues[0] ??
    null;
  useEffect(() => {
    if (!shared || !client || !itemId) return;
    const drafts = sessions.get(client) ?? new Map<string, Session>();
    if (dirty) drafts.set(itemId, session);
    else drafts.delete(itemId);
    sessions.set(client, drafts);
  }, [shared, client, itemId, session, dirty]);
  useEffect(() => {
    if (!client || !itemId || !shouldCheck) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void client
        .execute(structure.changeStructure(itemId, { ...request, apply: false }), {
          signal: controller.signal,
        })
        .then(
          (impact) => {
            if (!controller.signal.aborted) setChecked({ request, impact, failure: null });
          },
          (reason: unknown) => {
            if (!controller.signal.aborted)
              setChecked({ request, impact: null, failure: message(reason) });
          },
        );
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [client, itemId, request, shouldCheck, attempt]);
  function setter<K extends keyof DraftData>(key: K) {
    return (next: SetStateAction<DraftData[K]>): void => {
      if (running.current) return;
      setFailure(null);
      setSession((s) => ({
        ...s,
        draft: { ...s.draft, [key]: typeof next === 'function' ? next(s.draft[key]) : next },
      }));
    };
  }
  function discard(): void {
    if (client && itemId) sessions.get(client)?.delete(itemId);
    setSession(start(container, null));
    setChecked(null);
    setFailure(null);
  }
  function retry(): void {
    setFailure(null);
    setChecked(null);
    setAttempt((n) => n + 1);
  }
  async function save(): Promise<string | null> {
    if (running.current) return 'Already saving changes.';
    if (error) return error;
    if (checking) return 'Wait for the preview to finish.';
    if (!client || !itemId) {
      // Standalone component hosts use the injected container writer for a single edit.
      if (
        draft.views !== base.views ||
        base.defaultView !== draft.defaultView ||
        base.hideDocument !== draft.hideDocument
      ) {
        return container.setViews(plan.resolvedViews, draft.defaultView);
      }
      return container.setSchema({ properties: draft.fields, inherit: draft.inherit });
    }
    if (!dirty) return null;
    if (!impact) return 'Review the preview before applying changes.';
    running.current = true;
    setSaving(true);
    try {
      const applied = await client.execute(
        structure.changeStructure(itemId, {
          ...request,
          apply: true,
          expectedPreview: impact.version,
        }),
      );
      const refusal = applied.issues[0] ?? applied.items.find((i) => i.issues.length)?.issues[0];
      if (refusal) {
        setFailure(refusal);
        return refusal;
      }
      sessions.get(client)?.delete(itemId);
      const kept = new Set(draft.fields.map((field) => field.key));
      const hidden = new Map([...removedFields, ...base.fields].map((field) => [field.key, field]));
      rememberRemoved(
        client,
        itemId,
        [...hidden.values()].filter((field) => !kept.has(field.key)),
      );
      const token = applied.undoToken;
      if (token)
        undo.push('Updated fields and views', async () => {
          try {
            const response = await client.execute(
              structure.changeStructure(itemId, { undoToken: token }),
            );
            if (response.issues.length) {
              undo.notify(response.issues[0] ?? 'Could not undo.');
              return;
            }
            rememberRemoved(client, itemId, removedFields);
            await container.reload();
          } catch (reason) {
            undo.notify(message(reason));
          }
        });
      else undo.notify('Updated fields and views');
      await container.reload();
      return null;
    } catch (reason) {
      const detail = message(reason);
      setFailure(detail);
      return detail;
    } finally {
      setSaving(false);
      running.current = false;
    }
  }
  return {
    ...draft,
    ...plan,
    base,
    removedFields,
    checking,
    impact,
    error,
    dirty,
    save,
    discard,
    retry,
    saving,
    canRetry: !!(failure ?? result?.failure),
    setFields: setter('fields'),
    setViews: setter('views'),
    setMigrations: setter('migrations'),
    setFills: setter('fills'),
    setInherit: setter('inherit'),
    setDefaultView: setter('defaultView'),
    setHideDocument: setter('hideDocument'),
  };
}
type StructureDraft = ReturnType<typeof useDraftState>;
const DraftContext = createContext<StructureDraft | null>(null);
export function useStructureDraft(container: ContainerData): StructureDraft {
  const shared = useContext(DraftContext);
  const local = useDraftState(container, shared === null, false);
  return shared ?? local;
}

interface ProviderProps {
  readonly container: ContainerData;
  readonly children: ReactNode;
}
export function StructureDraftProvider({ container, children }: ProviderProps): ReactNode {
  if (container.status === 'loading')
    return (
      <Text variant="note" role="status">
        Loading settings…
      </Text>
    );
  if (container.status === 'error' || container.status === 'partial' || container.locked)
    return (
      <Text variant="note" role="alert">
        {container.error ??
          (container.locked
            ? 'Unlock the item to change settings.'
            : 'Reload this item to get all fields and views before editing.')}
      </Text>
    );
  return (
    <LoadedDraft key={container.itemId} container={container}>
      {children}
    </LoadedDraft>
  );
}
function LoadedDraft({ container, children }: ProviderProps): ReactNode {
  const draft = useDraftState(container, true, true);
  return <DraftContext.Provider value={draft}>{children}</DraftContext.Provider>;
}
export function StructureActions({
  onClose,
  show = true,
}: {
  readonly onClose: () => void;
  readonly show?: boolean;
}): ReactNode {
  const d = useContext(DraftContext);
  const [review, setReview] = useState(false);
  // The host toggles the dialog. A save finishing after dismissal must never reopen it.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  if (!d || (!d.dirty && !show)) return null;
  return (
    <div className="flex min-w-0 shrink-0 flex-col gap-1 border-t border-divider bg-background py-1 @sm/settings:px-3 @sm/settings:py-2">
      {review && d.dirty ? (
        <ul aria-label="Pending changes" className="max-h-32 overflow-y-auto">
          {d.changes.map((change, i) => (
            <li key={i}>
              <Text variant="bodySmall">{change}</Text>
            </li>
          ))}
        </ul>
      ) : null}
      {d.dirty && d.error ? (
        <Text variant="note" role="alert">
          {d.error}
        </Text>
      ) : null}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <Text variant="note" role="status" tone="muted">
          {d.checking
            ? 'Checking impact…'
            : !d.dirty
              ? 'No pending changes'
              : String(d.changes.length) +
                (d.changes.length === 1 ? ' pending change' : ' pending changes') +
                (d.impact?.truncated ? ' · Partial preview' : '')}
        </Text>
        <div className="flex flex-wrap items-center gap-1 @max-sm/settings:[&_button]:px-1">
          {d.dirty ? (
            <>
              <Button
                variant="ghost"
                disabled={d.saving}
                onClick={() => {
                  d.discard();
                  setReview(false);
                }}
              >
                Discard
              </Button>
              <Button
                variant="secondary"
                aria-expanded={review}
                onClick={() => {
                  setReview((r) => !r);
                }}
              >
                {review ? 'Hide review' : 'Review'}
              </Button>
            </>
          ) : null}
          {d.canRetry ? (
            <Button onClick={d.retry}>Retry</Button>
          ) : (
            <Button
              disabled={!d.dirty || d.checking || d.saving || !!d.error}
              onClick={() => {
                void d.save().then((problem) => {
                  if (problem === null && mounted.current) onClose();
                });
              }}
            >
              {d.saving ? 'Applying…' : 'Apply changes'}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
