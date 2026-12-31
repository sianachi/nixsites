import {
  Button,
  Checkbox,
  ContextMenu,
  Dialog,
  Icon,
  Input,
  Menu,
  Text,
  UndoRefusal,
  useUndo,
  type MenuEntry,
} from '@nix/ui';
import { MoreHorizontal, RotateCcw } from 'lucide-react';
import { isNixApiError, items as coreItems, type Item } from '@nix/api-client';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type Ref,
} from 'react';

const LEAVE_MS = 150;
const nameOf = (item: Item): string => item.title || 'Untitled';
const describe = (list: readonly Item[]): string => {
  const [only] = list;
  return list.length === 1 && only !== undefined
    ? `“${nameOf(only)}”`
    : `${String(list.length)} items`;
};

import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import {
  EmptyPanel,
  ErrorPanel,
  LoadingPanel,
} from '@nix/web-foundation/components/states/status-panels';
import { paneScroller } from '@nix/web-foundation/layout/regions';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { useDocumentTitle } from '@nix/web-foundation/lib/use-document-title';
import { notifyItemChildrenChanged } from '@nix/web-foundation/lib/item-children-changed';
import { formatRelativeTime } from '@nix/web-foundation/lib/date-format';
import { itemPresentation } from '../items/item-presentation';
import { useInRouteDialog } from '@nix/web-foundation/layout/route-dialog-context';

function Frame({
  children,
  ref,
}: {
  readonly children: ReactNode;
  readonly ref?: Ref<HTMLDivElement>;
}): ReactElement {
  const inDialog = useInRouteDialog();
  return (
    <div
      ref={ref}
      tabIndex={-1}
      className={`flex h-full min-h-0 flex-col gap-3 break-words outline-none ${inDialog ? '' : 'px-3 pt-3 sm:px-4 sm:pt-4'}`}
    >
      {inDialog ? null : (
        <Text variant="h3" as="h1">
          Trash
        </Text>
      )}
      {children}
    </div>
  );
}

function Notice({ children }: { readonly children: ReactNode }): ReactElement {
  return (
    <div role="status" className="rounded-md border border-divider p-3">
      <Text variant="note" as="p">
        {children}
      </Text>
    </div>
  );
}

export function TrashPage(): ReactElement {
  const client = useApiClient();
  const { workspaceId, workspace } = useWorkspace();
  useDocumentTitle('Trash', workspace.name);
  const undo = useUndo();
  const [state, setState] = useState<{
    items: readonly Item[];
    error: string | null;
    loading: boolean;
  }>({ items: [], error: null, loading: true });
  /** What is running now: the ids and the kind, with how many have finished. */
  const [busy, setBusy] = useState<{
    ids: ReadonlySet<string>;
    kind: 'restore' | 'purge';
    done: number;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [filter, setFilter] = useState('');
  /** Rows fading out, and rows just put back by an undo. */
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());
  const [entering, setEntering] = useState<ReadonlySet<string>>(new Set());

  /** The items awaiting the permanent-delete confirmation. Null when the dialog is closed. */
  const [purgeTarget, setPurgeTarget] = useState<readonly Item[] | null>(null);
  const purgeCancelRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const load = useCallback(async (): Promise<void> => {
    setState((current) => ({ ...current, loading: true, error: null }));
    try {
      const found: Item[] = [];
      for await (const item of client.paginate(coreItems.listTrash(workspaceId, 200)))
        found.push(item);
      setState({ items: found, error: null, loading: false });
    } catch {
      setState({ items: [], loading: false, error: 'Trash could not be loaded.' });
    }
  }, [client, workspaceId]);

  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load]);

  /** The row the keyboard goes to once the buttons work again; '' is the search box. */
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    if (focusNext.current === null || busy !== null) return;
    const row = listRef.current?.querySelector<HTMLElement>(
      `[data-restore="${focusNext.current}"]`,
    );
    focusNext.current = null;
    (row ?? searchRef.current ?? frameRef.current)?.focus();
  }, [busy]);

  const needle = filter.trim().toLowerCase();
  const visible = state.items.filter((item) => nameOf(item).toLowerCase().includes(needle));
  // Hidden rows are never acted on: the selection is read through the filter.
  const chosen = visible.filter((item) => selected.has(item.id));
  const working = busy !== null;

  /** Fade the rows out, close the gap, then drop them. */
  const dropRows = async (list: readonly Item[]): Promise<void> => {
    const ids = new Set(list.map((item) => item.id));
    // The rows take the pressed button with them, so the keyboard moves on to the next row left.
    const last = visible.findLastIndex((item) => ids.has(item.id));
    const next = [
      ...visible.slice(last + 1),
      ...visible.slice(0, Math.max(last, 0)).reverse(),
    ].find((item) => !ids.has(item.id));
    setLeaving(ids);
    await new Promise((resolve) => setTimeout(resolve, LEAVE_MS));
    setLeaving(new Set());
    setSelected((current) => new Set([...current].filter((id) => !ids.has(id))));
    setState((current) => ({
      ...current,
      items: current.items.filter((candidate) => !ids.has(candidate.id)),
    }));
    focusNext.current = ids.size > 0 ? (next?.id ?? '') : null;
  };

  /** Put rows back where they were, from the current list. */
  const putBack = (list: readonly (readonly [Item, number])[]): void => {
    setEntering(new Set(list.map(([item]) => item.id)));
    setState((current) => {
      const next = [...current.items];
      for (const [item, index] of list)
        if (!next.some((candidate) => candidate.id === item.id))
          next.splice(Math.min(index, next.length), 0, item);
      return { ...current, items: next };
    });
  };

  const restore = async (list: readonly Item[]): Promise<void> => {
    if (working || list.length === 0) return;
    const positions = list.map((item) => [item, state.items.indexOf(item)] as const);
    setNotice(null);
    const done: Item[] = [];
    const hidden: Item[] = [];
    let failed = 0;
    setBusy({ ids: new Set(list.map((item) => item.id)), kind: 'restore', done: 0 });
    for (const item of list) {
      try {
        const restored = await client.execute(coreItems.restoreItem(workspaceId, item.id));
        notifyItemChildrenChanged(workspaceId, restored.parentId, { restoredItemIds: [item.id] });
        done.push(item);
        try {
          await client.query(coreItems.itemById(item.id), { forceRefresh: true });
        } catch (reason) {
          if (isNixApiError(reason) && reason.status === 404) hidden.push(item);
        }
      } catch {
        failed += 1;
      }
      setBusy((current) => (current === null ? null : { ...current, done: current.done + 1 }));
    }
    await dropRows(done);
    setBusy(null);
    // The undo message already says what was restored; this names only what needs attention.
    const parts = [
      hidden.length > 0
        ? `${describe(hidden)} stays hidden because ${hidden.length === 1 ? 'its' : 'their'} parent is still in Trash.`
        : '',
      failed > 0
        ? `${failed === 1 ? '1 item' : `${String(failed)} items`} could not be restored.`
        : '',
    ];
    setNotice(parts.filter(Boolean).join(' ') || null);
    if (done.length === 0) return;
    const remaining = new Set(done);
    undo.push(`Restored ${describe(done)}`, async () => {
      const back: (readonly [Item, number])[] = [];
      let missingBefore = 0;
      for (const [item, index] of positions) {
        if (!remaining.has(item)) continue;
        try {
          await client.execute(coreItems.deleteItem(workspaceId, item.id));
          notifyItemChildrenChanged(workspaceId, item.parentId, { removedItemIds: [item.id] });
          // A refused row still lives outside Trash, so leave no gap for it.
          back.push([item, index - missingBefore]);
          remaining.delete(item);
        } catch {
          missingBefore += 1;
        }
      }
      putBack(back);
      if (remaining.size > 0) {
        throw new UndoRefusal(`${describe([...remaining])} could not be put back in Trash.`);
      }
    });
  };

  const purge = async (list: readonly Item[]): Promise<void> => {
    setPurgeTarget(null);
    if (working || list.length === 0) return;
    setNotice(null);
    const done: Item[] = [];
    setBusy({ ids: new Set(list.map((item) => item.id)), kind: 'purge', done: 0 });
    for (const item of list) {
      try {
        await client.execute(coreItems.purgeItem(workspaceId, item.id));
        done.push(item);
      } catch {
        // Counted below.
      }
      setBusy((current) => (current === null ? null : { ...current, done: current.done + 1 }));
    }
    await dropRows(done);
    setBusy(null);
    const failed = list.length - done.length;
    setNotice(
      [
        done.length > 0 ? `Permanently deleted ${describe(done)}.` : '',
        failed > 0
          ? `${failed === 1 ? '1 item' : `${String(failed)} items`} could not be permanently deleted.`
          : '',
      ]
        .filter(Boolean)
        .join(' '),
    );
  };

  const progress = (kind: 'restore' | 'purge', idle: string): string =>
    busy !== null && busy.kind === kind
      ? `${kind === 'restore' ? 'Restoring' : 'Deleting'} ${String(busy.done)} of ${String(busy.ids.size)}…`
      : idle;

  if (state.loading)
    return (
      <Frame>
        <LoadingPanel label="trash" />
      </Frame>
    );
  if (state.error)
    return (
      <Frame>
        <ErrorPanel
          title="Trash could not be loaded"
          detail={state.error}
          action={
            <Button
              onClick={() => {
                void load();
              }}
            >
              Try again
            </Button>
          }
        />
      </Frame>
    );
  if (state.items.length === 0)
    return (
      <Frame ref={frameRef}>
        {notice ? <Notice>{notice}</Notice> : null}
        <EmptyPanel
          title="Trash is empty"
          detail="Items you delete stay here until you restore them or delete them permanently."
        />
      </Frame>
    );
  return (
    <Frame>
      {notice ? <Notice>{notice}</Notice> : null}
      <div
        className="flex shrink-0 flex-col gap-2 border-b border-divider pb-2" // spacing-role-exempt: Frame supplies the gutters. Select all aligns with the row checkboxes.
      >
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <Input
              ref={searchRef}
              type="search"
              aria-label="Search Trash"
              placeholder="Search Trash"
              value={filter}
              onChange={(event) => {
                setFilter(event.target.value);
              }}
            />
          </div>
          <Button
            variant="danger"
            className="shrink-0"
            disabled={working}
            onClick={() => {
              setPurgeTarget(state.items);
            }}
          >
            {chosen.length === 0
              ? progress('purge', `Empty Trash (${String(state.items.length)})`)
              : `Empty Trash (${String(state.items.length)})`}
          </Button>
        </div>
        {/* As tall as its buttons, so ticking the first row does not move the list. */}
        <div className="flex min-h-(--control-md) flex-wrap items-center gap-2 px-2 any-pointer-coarse:min-h-(--control-lg)">
          <Checkbox
            label={
              chosen.length > 0
                ? `${String(chosen.length)} selected`
                : `Select all (${String(visible.length)})`
            }
            checked={chosen.length > 0 && chosen.length === visible.length}
            indeterminate={chosen.length > 0 && chosen.length < visible.length}
            disabled={working || visible.length === 0}
            onChange={(event) => {
              setSelected(
                event.target.checked ? new Set(visible.map((item) => item.id)) : new Set(),
              );
            }}
          />
          {chosen.length > 0 ? (
            <div className="ml-auto flex flex-wrap gap-2">
              {/* Short on a phone, where both must share the line with the checkbox. */}
              <Button
                variant="secondary"
                aria-label={progress('restore', `Restore ${String(chosen.length)}`)}
                disabled={working}
                onClick={() => {
                  void restore(chosen);
                }}
              >
                <Icon icon={RotateCcw} size="sm" className="max-sm:hidden" />
                {progress('restore', 'Restore')}
              </Button>
              <Button
                variant="danger"
                aria-label={progress('purge', `Delete ${String(chosen.length)} permanently`)}
                disabled={working}
                onClick={() => {
                  setPurgeTarget(chosen);
                }}
              >
                <span className="sm:hidden">{progress('purge', 'Delete')}</span>
                <span className="max-sm:hidden">{progress('purge', 'Delete permanently')}</span>
              </Button>
            </div>
          ) : null}
        </div>
      </div>
      {visible.length === 0 ? (
        <EmptyPanel title="No matches" detail={`Nothing in Trash matches “${filter.trim()}”.`} />
      ) : (
        <ul
          ref={listRef}
          aria-label="Trash"
          className={`${paneScroller} flex flex-col gap-px pb-3`}
        >
          {visible.map((item) => {
            const { icon, label: kind } = itemPresentation(item);
            const label = `Actions for ${nameOf(item)}`;
            const deleteAction = {
              label: 'Delete permanently',
              disabled: working,
              destructive: true,
              onSelect: () => {
                setPurgeTarget([item]);
              },
            } satisfies MenuEntry;
            return (
              <ContextMenu
                key={item.id}
                label={label}
                items={[
                  {
                    label: 'Restore',
                    disabled: working,
                    onSelect: () => {
                      void restore([item]);
                    },
                  },
                  deleteAction,
                ]}
              >
                {(target) => (
                  <li
                    {...target}
                    {...(leaving.has(item.id) ? { 'data-leave': '' } : {})}
                    {...(entering.has(item.id) ? { 'data-enter': '', 'data-flash': 'a' } : {})}
                    className={`flex shrink-0 items-center gap-2 rounded-sm px-2 py-1 hover:bg-surface sm:gap-3 ${selected.has(item.id) ? 'bg-surface' : ''}`}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <Checkbox
                        aria-label={`Select ${nameOf(item)}`}
                        checked={selected.has(item.id)}
                        disabled={working}
                        onChange={(event) => {
                          const on = event.target.checked;
                          setSelected((current) => {
                            const next = new Set(current);
                            if (on) next.add(item.id);
                            else next.delete(item.id);
                            return next;
                          });
                        }}
                      />
                      <Icon icon={icon} size="sm" className="shrink-0 text-muted" />
                      <div className="flex min-w-0 flex-1 flex-col">
                        <Text
                          variant="bodySmall"
                          as="span"
                          className="line-clamp-2 sm:line-clamp-1"
                          title={nameOf(item)}
                        >
                          {nameOf(item)}
                        </Text>
                        <Text variant="caption" as="span" tone="muted">
                          {kind} · Deleted {formatRelativeTime(new Date(item.updatedAt))}
                        </Text>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1 sm:gap-2">
                      <Button
                        className="max-sm:px-3"
                        variant="secondary"
                        data-restore={item.id}
                        aria-label={`Restore ${nameOf(item)}`}
                        title="Restore"
                        disabled={working}
                        onClick={() => {
                          void restore([item]);
                        }}
                      >
                        <Icon icon={RotateCcw} size="sm" />
                        <span className="max-sm:hidden">
                          {busy?.kind === 'restore' && busy.ids.has(item.id)
                            ? 'Restoring…'
                            : 'Restore'}
                        </span>
                      </Button>
                      <Menu label={label} items={[deleteAction]}>
                        {(trigger) => (
                          <Button {...trigger} variant="subtle" aria-label={label} title={label}>
                            <Icon icon={MoreHorizontal} size="sm" />
                          </Button>
                        )}
                      </Menu>
                    </div>
                  </li>
                )}
              </ContextMenu>
            );
          })}
        </ul>
      )}
      <Dialog
        open={purgeTarget !== null}
        title={purgeTarget === null ? '' : `Delete ${describe(purgeTarget)} permanently?`}
        onClose={() => {
          setPurgeTarget(null);
        }}
        initialFocus={purgeCancelRef}
        actions={
          <>
            <Button
              ref={purgeCancelRef}
              variant="secondary"
              onClick={() => {
                setPurgeTarget(null);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                if (purgeTarget !== null) void purge(purgeTarget);
              }}
            >
              Delete permanently
            </Button>
          </>
        }
      >
        {purgeTarget !== null && purgeTarget.length > 1 ? (
          <ul className="mb-2 list-disc pl-5">
            {purgeTarget.slice(0, 5).map((item) => (
              <li key={item.id}>
                <Text variant="bodySmall">{nameOf(item)}</Text>
              </li>
            ))}
            {purgeTarget.length > 5 ? (
              <li>
                <Text variant="bodySmall">{`and ${String(purgeTarget.length - 5)} more`}</Text>
              </li>
            ) : null}
          </ul>
        ) : null}
        {purgeTarget?.some((item) => item.type === 'chat') ? (
          <Text variant="bodySmall">
            Deleting a group chat also removes its messages and everything saved inside it for all
            members.
          </Text>
        ) : null}
        <Text variant="bodySmall">This can’t be undone.</Text>
      </Dialog>
    </Frame>
  );
}
