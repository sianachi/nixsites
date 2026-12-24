import {
  itemGraph,
  workspaceQuery,
  type ItemGraph,
  type WorkspaceQueryResults,
} from '@nix/api-client';
import { Text, Icon } from '@nix/ui';
import { ArrowRight, Check, Minus } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Item, PropertyDefinition, View } from '@nix/web-collections/core/container-model';
import { readerToday } from '@nix/web-collections/core/timestamps';
import { useOptionalApiClient } from '@nix/web-platform/api/api-client-provider';
import { useOptionalWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { ruleWords } from '../query/rule-words';
import { habitDone, habitScheduled, weekWindow } from '../habit-tracker/habit-days';
import { useHabits } from '../habit-tracker/use-habits';

interface PreviewProps {
  readonly view: View;
  readonly fields: readonly PropertyDefinition[];
  readonly itemId?: string | null | undefined;
  readonly limit: number;
}

// Remount on a changed query so results from a previous set of rules are never
// described as matches. Debounce typing, but clear stale matches immediately.
export function RemotePreview(props: PreviewProps): ReactNode {
  const workspace = useOptionalWorkspace();
  const id = workspace?.workspaceId;
  const { view, itemId, fields } = props;
  const requestKey = JSON.stringify([id, itemId, view.kind, view.filters, view.graph]);
  return (
    <div className="grid min-w-0 gap-2">
      {view.kind === 'query' &&
        view.filters.map((rule, index) => (
          <Text variant="caption" key={index}>
            {ruleWords(rule, fields)}
          </Text>
        ))}
      <Results key={requestKey} {...props} workspaceId={id} />
    </div>
  );
}

function Results({
  workspaceId,
  view,
  itemId,
  limit,
}: PreviewProps & { readonly workspaceId: string | undefined }): ReactNode {
  const client = useOptionalApiClient();
  const [answer, setAnswer] = useState<WorkspaceQueryResults | ItemGraph | 'error' | null>(null);
  const { kind, filters, graph } = view;
  useEffect(() => {
    if (!client || !workspaceId || (kind === 'graph' && !itemId)) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => {
      const request =
        kind === 'graph' && itemId
          ? client.query(
              itemGraph.itemGraph(itemId, {
                depth: graph?.depth == null ? undefined : Number(graph.depth),
                neighbours: graph?.includeNeighbours ?? false,
              }),
              { signal },
            )
          : client.execute(
              workspaceQuery.runWorkspaceQuery(workspaceId, {
                filters,
                today: readerToday(),
                limit: 6,
              }),
              { signal },
            );
      void request.then(
        (value) => {
          if (!signal.aborted) setAnswer(value);
        },
        () => {
          if (!signal.aborted) setAnswer('error');
        },
      );
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [client, workspaceId, kind, itemId, graph, filters]);
  if (kind === 'graph' && !itemId)
    return <Text variant="note">Links appear when items reference each other.</Text>;
  if (!client || !workspaceId || answer === 'error')
    return (
      <Text variant="note" role="status">
        Could not preview {kind === 'graph' ? 'links' : 'workspace matches'}.
      </Text>
    );
  if (!answer)
    return (
      <Text variant="note" role="status">
        Loading preview…
      </Text>
    );
  if ('results' in answer)
    return (
      <>
        <Text variant="note" role="status">
          {answer.truncated
            ? 'First ' + String(Math.min(limit, answer.results.length)) + ' workspace matches'
            : String(answer.results.length) +
              (answer.results.length === 1 ? ' workspace match' : ' workspace matches')}
        </Text>
        {answer.results.slice(0, limit).map((row) => (
          <div className="grid rounded-md bg-background p-2" key={row.id}>
            <Text variant="bodySmall">{(row.title ?? '').trim() || 'Untitled'}</Text>
            <Text variant="caption" tone="muted">
              {(row.containerTitle ?? '').trim() || 'Workspace root'}
            </Text>
          </div>
        ))}
        {answer.results.length > limit && !answer.truncated ? (
          <Text variant="caption">Showing the first {limit}.</Text>
        ) : null}
      </>
    );
  const nodes = new Map(
    answer.nodes
      .filter((n) => !graph?.types?.length || graph.types.includes(n.type))
      .map((n) => [n.id, (n.title ?? '').trim() || 'Untitled']),
  );
  const links = answer.links.filter((l) => nodes.has(l.sourceId) && nodes.has(l.targetId));
  return (
    <>
      <Text variant="note" role="status">
        {nodes.size} items · {links.length} links{' '}
        {answer.nodesTruncated || answer.linksTruncated ? '· Partial graph' : ''}
      </Text>
      {links.slice(0, limit).map((link, i) => (
        <div key={i} className="flex items-center gap-2 rounded-md bg-background p-2">
          <Text variant="bodySmall">{nodes.get(link.sourceId)}</Text>
          <Icon icon={ArrowRight} size="sm" />
          <Text variant="bodySmall">{nodes.get(link.targetId)}</Text>
        </div>
      ))}
      {links.length === 0 ? (
        <Text variant="caption">{[...nodes.values()].slice(0, limit).join(' · ')}</Text>
      ) : null}
    </>
  );
}

export function HabitPreview({
  rows,
  sample,
}: {
  readonly rows: readonly Item[];
  readonly sample: boolean;
}): ReactNode {
  const workspace = useOptionalWorkspace();
  const client = useOptionalApiClient();
  if (sample) return <HabitWeek rows={rows} />;
  if (!workspace || !client) return <Text variant="note">Habit check-ins are unavailable.</Text>;
  return <SavedHabits rows={rows} />;
}

function SavedHabits({ rows }: { readonly rows: readonly Item[] }): ReactNode {
  const { from, to } = weekWindow();
  // The tracker hook starts its read again for a new array of ids.
  const ids = useMemo(() => rows.map((row) => row.id), [rows]);
  const state = useHabits(ids, from, to);
  if (state.status === 'loading') return <Text variant="note">Loading check-ins…</Text>;
  if (state.status === 'error') return <Text variant="note">Could not load check-ins.</Text>;
  const active = rows.filter((row) => state.trackers.get(row.id)?.status === 'active');
  return (
    <>
      {state.status === 'partial' ? (
        <Text variant="note">Some check-ins are unavailable.</Text>
      ) : null}
      {active.length === 0 ? (
        <Text variant="note">No active habits in this sample.</Text>
      ) : (
        <HabitWeek rows={active} trackers={state.trackers} />
      )}
    </>
  );
}
function HabitWeek({
  rows,
  trackers,
}: {
  readonly rows: readonly Item[];
  readonly trackers?: ReturnType<typeof useHabits>['trackers'];
}): ReactNode {
  const { days } = weekWindow();
  return (
    <div className="grid gap-2">
      {rows.map((row, i) => (
        <div key={row.id}>
          <Text variant="bodySmall">{row.title}</Text>
          <div className="grid grid-cols-7 gap-1">
            {days.map((day, j) => {
              const tracker = trackers?.get(row.id);
              const done = tracker ? habitDone(tracker, day) : (i + j) % 3 !== 0;
              const scheduled = !tracker || habitScheduled(tracker, day);
              return (
                <div
                  key={day}
                  className="flex flex-col items-center gap-1 rounded-sm bg-background p-1"
                >
                  <Text variant="caption">{day.slice(-2)}</Text>
                  <Icon icon={done ? Check : Minus} size="sm" />
                  <span className="sr-only">{done ? 'Done' : scheduled ? 'Open' : 'Rest day'}</span>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
