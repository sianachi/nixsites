import { Button, Field, Input, Select, Text } from '@nix/ui';
import { useMemo, useState, type ReactNode } from 'react';
import { HabitTrackerView } from '@nix/web-views/habit-tracker/habit-tracker-view';
import { useHiddenItems } from '@nix/web-collections/items/use-hidden-items';
import { ErrorPanel, LoadingPanel } from '@nix/web-foundation/components/states/status-panels';
import { useOpenItem } from '../tabs/use-open-item';
import { useProductivityItems } from './use-productivity-items';

export function WorkspaceHabits({ today = false }: { readonly today?: boolean }): ReactNode {
  const state = useProductivityItems('habits');
  const { openPreview } = useOpenItem();
  const { hiddenSet } = useHiddenItems();
  const [search, setSearch] = useState('');
  const [source, setSource] = useState('all');
  const available = useMemo(
    () => (state.results?.results ?? []).filter((row) => !hiddenSet.has(row.id)),
    [state.results, hiddenSet],
  );
  const sources = new Map(
    available.map((row) => [row.containerId ?? 'root', row.containerTitle ?? 'Workspace root']),
  );
  // The tracker loads a new range when its input changes. A sibling task edit
  // must not recreate this list and reload the same habits.
  const children = useMemo(
    () =>
      available
        .filter(
          (row) =>
            (source === 'all' || (row.containerId ?? 'root') === source) &&
            (row.title ?? '').toLocaleLowerCase().includes(search.toLocaleLowerCase()),
        )
        .map((row) => ({
          id: row.id,
          title: row.title ?? '',
          sourceTitle: row.containerTitle ?? 'Workspace root',
        })),
    [available, search, source],
  );

  if (state.results === null) {
    return state.error === null ? (
      <LoadingPanel label="habits" />
    ) : (
      <ErrorPanel
        title="Habits could not be loaded"
        detail={state.error}
        action={
          <Button
            onClick={() => {
              void state.reload();
            }}
          >
            Retry
          </Button>
        }
      />
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-4" aria-busy={state.pending}>
      {today ? null : (
        <div className="flex flex-wrap gap-3">
          <Field label="Find a habit">
            {(control) => (
              <Input
                {...control}
                type="search"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                }}
              />
            )}
          </Field>
          <Field label="Source">
            {(control) => (
              <Select
                {...control}
                value={source}
                onChange={(event) => {
                  setSource(event.target.value);
                }}
              >
                <option value="all">All sources</option>
                {[...sources].map(([id, title]) => (
                  <option key={id} value={id}>
                    {title}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
      )}
      {state.error === null ? null : (
        <ErrorPanel
          title="Habits could not be refreshed"
          detail={state.error}
          action={
            <Button
              onClick={() => {
                void state.reload();
              }}
            >
              Retry
            </Button>
          }
        />
      )}
      {available.length > 0 && children.length === 0 ? (
        <Text variant="body" role="status">
          No habits match these filters.
        </Text>
      ) : null}
      {available.length > 0 && children.length === 0 ? null : (
        <HabitTrackerView
          presentation={today ? 'today' : 'full'}
          container={{
            itemId: null,
            children,
            reload: state.reload,
            truncated: state.results.truncated,
          }}
          onOpen={openPreview}
        />
      )}
    </div>
  );
}
