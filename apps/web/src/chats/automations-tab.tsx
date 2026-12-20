import {
  automations,
  isNixApiError,
  type AutomationRuleResponse,
  type AutomationRunResponse,
} from '@nix/api-client';
import { Button, Tag, Text, focusRing, useUndo } from '@nix/ui';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Link } from 'react-router';
import {
  EmptyPanel,
  ErrorPanel,
  LoadingPanel,
} from '@nix/web-foundation/components/states/status-panels';
import { formatRelativeTime } from '@nix/web-foundation/lib/date-format';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useAiConfigured } from '@nix/web-platform/api/use-ai-configured';
import { usePetSettings } from '@nix/web-platform/api/use-pet-settings';
import { useMutedContainerTitles } from '@nix/web-settings/settings/notifications/use-muted-container-titles';
import {
  actionTexts,
  originText,
  outcomeText,
  pausedText,
  reasonText,
  triggerText,
} from './automation-wording';
import { useLoad, type Load } from './use-load';

type Rule = AutomationRuleResponse;

/** What an update body carries: the rule as Core stored it, with one field changed. */
function ruleInput(rule: Rule, enabled: boolean) {
  return {
    name: rule.name,
    enabled,
    scopeItemId: rule.scopeItemId,
    trigger: rule.trigger,
    conditions: rule.conditions,
    actions: rule.actions,
  };
}

function Runs({
  ruleId,
  version,
}: {
  readonly ruleId: string;
  readonly version: number;
}): ReactElement {
  const client = useApiClient();
  const first = useLoad(`runs:${ruleId}:${String(version)}`, (api, signal) =>
    api.query(automations.runs(ruleId), { signal, forceRefresh: true }),
  );
  const [more, setMore] = useState<{
    items: AutomationRunResponse[];
    cursor: string | null;
  } | null>(null);
  const [moreFailed, setMoreFailed] = useState(false);
  if (first.state.status === 'loading') return <Text role="status">Loading runs…</Text>;
  if (first.state.status === 'error') {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Text role="alert">Runs could not be loaded.</Text>
        <Button variant="secondary" onClick={first.reload}>
          Try again
        </Button>
      </div>
    );
  }
  const items = [...first.state.data.items, ...(more?.items ?? [])];
  const cursor = more === null ? first.state.data.nextCursor : more.cursor;
  if (items.length === 0) return <Text tone="muted">It has not run yet.</Text>;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <ul aria-label="Recent runs" className="flex min-w-0 flex-col divide-y divide-divider">
        {items.map((run) => {
          const reason = reasonText(run.reason);
          return (
            <li key={run.id} className="flex min-w-0 flex-col gap-0.5 py-1.5">
              <Text variant="bodySmall" className="wrap-anywhere">
                {outcomeText(run.status)} · {originText(run.origin)} ·{' '}
                <time dateTime={run.createdAt} title={new Date(run.createdAt).toLocaleString()}>
                  {formatRelativeTime(new Date(run.createdAt))}
                </time>
              </Text>
              {reason === null ? null : (
                <Text variant="note" tone="muted" className="wrap-anywhere">
                  {reason}
                </Text>
              )}
            </li>
          );
        })}
      </ul>
      {moreFailed ? <Text role="alert">More runs could not be loaded.</Text> : null}
      {cursor === null ? null : (
        <Button
          variant="secondary"
          className="self-start"
          onClick={() => {
            setMoreFailed(false);
            client
              .query(automations.runs(ruleId, cursor), { forceRefresh: true })
              .then((page) => {
                setMore((current) => ({
                  items: [...(current?.items ?? []), ...page.items],
                  cursor: page.nextCursor,
                }));
              })
              .catch(() => {
                setMoreFailed(true);
              });
          }}
        >
          Show more
        </Button>
      )}
    </div>
  );
}

function RuleRow({
  rule,
  workspaceId,
  petName,
  scopeTitle,
  readOnly,
  onSaved,
  onRemoved,
  onRefused,
}: {
  readonly rule: Rule;
  readonly workspaceId: string;
  readonly petName: string;
  readonly scopeTitle: string | null;
  readonly readOnly: boolean;
  readonly onSaved: (rule: Rule) => void;
  readonly onRemoved: (ruleId: string) => void;
  readonly onRefused: () => void;
}): ReactElement {
  const client = useApiClient();
  const undo = useUndo();
  const [open, setOpen] = useState(false);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState<'toggle' | 'run' | 'delete' | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [asked, setAsked] = useState(false);
  const keepButton = useRef<HTMLButtonElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  // The question replaces the Delete button and the answer replaces the question, so focus is
  // carried across: to "Keep it" (the default) when asked, back to Delete when it is kept.
  useEffect(() => {
    if (confirming) keepButton.current?.focus();
    else if (asked) deleteButton.current?.focus();
  }, [confirming, asked]);
  const [note, setNote] = useState('');
  const [failure, setFailure] = useState('');

  const refused = (cause: unknown): string => {
    if (isNixApiError(cause) && cause.status === 403) {
      onRefused();
      return 'You can see this automation but not change it.';
    }
    return 'That did not work. Try again.';
  };

  async function toggle(): Promise<void> {
    if (busy !== null) return;
    setBusy('toggle');
    setFailure('');
    const enabled = !rule.enabled;
    try {
      const saved = await client.execute(
        automations.update(rule.id, rule.revision, ruleInput(rule, enabled)),
      );
      onSaved(saved);
      setNote(enabled ? `${rule.name} is on.` : `${rule.name} is off.`);
      // The undo reads the rule again, so edits made since stay.
      undo.push(`${enabled ? 'Turned on' : 'Turned off'} ${rule.name}`, async () => {
        const current = await client.query(automations.get(rule.id), { forceRefresh: true });
        onSaved(
          await client.execute(
            automations.update(current.id, current.revision, ruleInput(current, !enabled)),
          ),
        );
      });
    } catch (cause) {
      setFailure(refused(cause));
    } finally {
      setBusy(null);
    }
  }

  async function runNow(): Promise<void> {
    if (busy !== null) return;
    setBusy('run');
    setFailure('');
    try {
      const run = await client.execute(automations.run(rule.id));
      setNote(
        `Ran ${rule.name}: ${outcomeText(run.status).toLowerCase()}. ${reasonText(run.reason) ?? ''}`.trim(),
      );
      setVersion((count) => count + 1);
    } catch (cause) {
      setFailure(refused(cause));
    } finally {
      setBusy(null);
    }
  }

  async function remove(): Promise<void> {
    if (busy !== null) return;
    setBusy('delete');
    setFailure('');
    try {
      await client.execute(automations.remove(rule.id));
      onRemoved(rule.id);
    } catch (cause) {
      setFailure(refused(cause));
      setBusy(null);
    }
  }

  const trigger = rule.trigger;
  const paused = rule.disabledReason !== null;
  return (
    <li className="flex min-w-0 flex-col gap-2 border-b border-divider p-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <Text as="h3" variant="h5" className="min-w-0 wrap-anywhere">
          {rule.name}
        </Text>
        <Tag tone={rule.enabled ? 'neutral' : 'muted'}>{rule.enabled ? 'On' : 'Off'}</Tag>
      </div>
      <dl className="grid min-w-0 grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <Text as="dt" variant="note" tone="muted">
          When
        </Text>
        <Text as="dd" className="wrap-anywhere">
          {triggerText(trigger, scopeTitle)}
        </Text>
        <Text as="dt" variant="note" tone="muted">
          Does
        </Text>
        <Text as="dd" className="wrap-anywhere">
          {actionTexts(rule.actions, trigger, scopeTitle, petName).join('; then ')}
        </Text>
        {rule.scopeItemId === null ? null : (
          <>
            <Text as="dt" variant="note" tone="muted">
              On
            </Text>
            <Text as="dd" className="wrap-anywhere">
              <Link
                to={`/w/${workspaceId}?item=${rule.scopeItemId}`}
                className={`underline ${focusRing}`}
              >
                {scopeTitle ?? 'Open the item'}
              </Link>
            </Text>
          </>
        )}
        <Text as="dt" variant="note" tone="muted">
          Last ran
        </Text>
        <Text as="dd">
          {rule.lastRunAt === null ? (
            'Not yet'
          ) : (
            <time dateTime={rule.lastRunAt} title={new Date(rule.lastRunAt).toLocaleString()}>
              {formatRelativeTime(new Date(rule.lastRunAt))}
            </time>
          )}
        </Text>
      </dl>
      {paused || rule.consecutiveFailures > 0 ? (
        <Text role="status" tone="accent">
          {[
            rule.disabledReason === null ? '' : `${pausedText(rule.disabledReason)}.`,
            rule.consecutiveFailures > 0
              ? `Failed ${String(rule.consecutiveFailures)} time${rule.consecutiveFailures === 1 ? '' : 's'} in a row.`
              : '',
          ]
            .filter(Boolean)
            .join(' ')}
        </Text>
      ) : null}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          aria-expanded={open}
          onClick={() => {
            setOpen((value) => !value);
          }}
        >
          {open ? 'Hide runs' : 'Show runs'}
          <Text as="span" className="sr-only">
            {' '}
            of {rule.name}
          </Text>
        </Button>
        {readOnly ? null : (
          <>
            <Button
              variant="secondary"
              disabled={busy !== null}
              aria-label={`${rule.enabled ? 'Turn off' : 'Turn on'} ${rule.name}`}
              onClick={() => void toggle()}
            >
              {busy === 'toggle' ? 'Saving…' : rule.enabled ? 'Turn off' : 'Turn on'}
            </Button>
            <Button
              variant="secondary"
              disabled={busy !== null}
              aria-label={`Run ${rule.name} now`}
              onClick={() => void runNow()}
            >
              {busy === 'run' ? 'Running…' : 'Run now'}
            </Button>
            {confirming ? (
              <>
                <Text as="span" role="alert" className="wrap-anywhere">
                  Delete {rule.name}? Its run history goes with it and this cannot be undone.
                </Text>
                <Button variant="danger" disabled={busy !== null} onClick={() => void remove()}>
                  {busy === 'delete' ? 'Deleting…' : `Delete ${rule.name}`}
                </Button>
                <Button
                  ref={keepButton}
                  variant="ghost"
                  disabled={busy !== null}
                  onClick={() => {
                    setConfirming(false);
                    setAsked(true);
                  }}
                >
                  Keep it
                </Button>
              </>
            ) : (
              <Button
                variant="ghost"
                ref={deleteButton}
                disabled={busy !== null}
                aria-label={`Delete ${rule.name}`}
                onClick={() => {
                  setConfirming(true);
                }}
              >
                Delete
              </Button>
            )}
          </>
        )}
      </div>
      {note === '' ? null : (
        <Text role="status" variant="note" tone="muted" className="wrap-anywhere">
          {note}
        </Text>
      )}
      {failure === '' ? null : <Text role="alert">{failure}</Text>}
      {open ? <Runs ruleId={rule.id} version={version} /> : null}
    </li>
  );
}

export function AutomationsTab({
  workspaceId,
  rules,
}: {
  readonly workspaceId: string;
  readonly rules: {
    readonly state: Load<Rule[]>;
    readonly reload: () => void;
    readonly set: (rules: Rule[]) => void;
  };
}): ReactElement {
  const aiConfigured = useAiConfigured();
  const { saved } = usePetSettings();
  const pet = saved?.settings.profiles.find((entry) => entry.id === saved.settings.activePetId);
  const [readOnly, setReadOnly] = useState(false);
  const list = rules.state.status === 'ready' ? rules.state.data : [];
  const scopeIds = [
    ...new Set(list.flatMap((rule) => (rule.scopeItemId === null ? [] : [rule.scopeItemId]))),
  ];
  const { containers } = useMutedContainerTitles(scopeIds);
  const titles = new Map(containers.map((entry) => [entry.id, entry.title]));
  const state = rules.state;
  if (state.status === 'loading') return <LoadingPanel label="automations" />;
  if (state.status === 'error') {
    return state.forbidden ? (
      <EmptyPanel
        title="Automations are not available to you"
        detail="You cannot see the automations of this workspace."
      />
    ) : (
      <ErrorPanel
        title="Automations could not be loaded"
        detail="Check your connection and try again."
        action={<Button onClick={rules.reload}>Try again</Button>}
      />
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Text variant="note" tone="muted">
        These are your automations in this workspace.
        {aiConfigured
          ? ' Create or change a pet routine from the pet dialog on a task; each one appears here.'
          : ''}
      </Text>
      {readOnly ? (
        <Text role="status">You can see these automations but not change them.</Text>
      ) : null}
      {list.length === 0 ? (
        <EmptyPanel
          title="No automations yet"
          detail={
            aiConfigured
              ? 'Open a task, choose the pet dialog and add a routine to run on a schedule or when something changes.'
              : 'Automations you create appear here.'
          }
        />
      ) : (
        <ul aria-label="Automations" className="flex min-w-0 flex-col">
          {list.map((rule) => (
            <RuleRow
              key={rule.id}
              rule={rule}
              workspaceId={workspaceId}
              petName={pet?.name ?? 'your pet'}
              scopeTitle={rule.scopeItemId === null ? null : (titles.get(rule.scopeItemId) ?? null)}
              readOnly={readOnly}
              onSaved={(saved) => {
                rules.set(state.data.map((entry) => (entry.id === saved.id ? saved : entry)));
              }}
              onRemoved={(ruleId) => {
                rules.set(state.data.filter((entry) => entry.id !== ruleId));
              }}
              onRefused={() => {
                setReadOnly(true);
              }}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
