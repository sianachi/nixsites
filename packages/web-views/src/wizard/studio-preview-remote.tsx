import { itemGraph, type ItemGraph } from '@nix/api-client';
import { Text, Icon } from '@nix/ui';
import { ArrowRight, Check, Minus } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Item, View } from '@nix/web-collections/core/container-model';
import { useOptionalApiClient } from '@nix/web-platform/api/api-client-provider';
import { useOptionalWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { habitDone, habitScheduled, weekWindow } from '../habit-tracker/habit-days';
import { useHabits } from '../habit-tracker/use-habits';

interface PreviewProps {
  readonly view: View;
  readonly itemId?: string | null | undefined;
  readonly limit: number;
}

// Remount as soon as a graph setting changes so stale links never appear in the preview.
export function GraphPreview(props: PreviewProps): ReactNode {
  const { itemId, view } = props;
  return <GraphResults key={JSON.stringify([itemId, view.graph])} {...props} />;
}

function GraphResults({ view, itemId, limit }: PreviewProps): ReactNode {
  const client = useOptionalApiClient();
  const [answer, setAnswer] = useState<ItemGraph | 'error' | null>(null);
  const { graph } = view;
  useEffect(() => {
    if (!client || !itemId) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => {
      const request = client.query(
        itemGraph.itemGraph(itemId, {
          depth: graph?.depth == null ? undefined : Number(graph.depth),
          neighbours: graph?.includeNeighbours ?? false,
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
  }, [client, itemId, graph]);
  if (!itemId) return <Text variant="note">Links appear when items reference each other.</Text>;
  if (!client || answer === 'error')
    return (
      <Text variant="note" role="status">
        Could not preview links.
      </Text>
    );
  if (!answer)
    return (
      <Text variant="note" role="status">
        Loading preview…
      </Text>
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
