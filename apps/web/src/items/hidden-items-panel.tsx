import { isCanceledError, isNixApiError, navigation } from '@nix/api-client';
import { Dialog, type MenuEntry } from '@nix/ui';
import { EyeOff } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';

import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useHiddenItems } from '@nix/web-collections/items/use-hidden-items';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { HiddenItemsList, type HiddenEntry } from './hidden-items-list';

/**
 * Hidden items as an entry for the profile menu, plus the dialog it opens. The menu sits outside
 * the panes, so an item opens through its address, as any link into the workspace does.
 */
export function useHiddenItemsEntry(): {
  readonly entry: MenuEntry | null;
  readonly dialog: ReactNode;
} {
  const visibility = useHiddenItems();
  const navigate = useNavigate();
  const { workspaceId } = useWorkspace();
  const [open, setOpen] = useState(false);
  if (!visibility.enabled) return { entry: null, dialog: null };
  return {
    entry: {
      kind: 'action',
      icon: EyeOff,
      label:
        visibility.hiddenIds.length === 0
          ? 'Hidden items'
          : `Hidden items (${String(visibility.hiddenIds.length)})`,
      onSelect: () => {
        setOpen(true);
      },
    },
    dialog: open ? (
      <Dialog
        open
        title="Hidden items"
        onClose={() => {
          setOpen(false);
        }}
      >
        <HiddenEntries
          key={visibility.scope}
          onOpen={(itemId) => {
            setOpen(false);
            void navigate(`/w/${workspaceId}?item=${encodeURIComponent(itemId)}`);
          }}
        />
      </Dialog>
    ) : null,
  };
}

function HiddenEntries({ onOpen }: { readonly onOpen: (itemId: string) => void }): ReactNode {
  const client = useApiClient();
  const { workspaceId } = useWorkspace();
  // Only this dialog can reuse completed pages. A retry or access change starts afresh.
  const prior = useRef<{
    ids: readonly string[];
    entries: readonly HiddenEntry[];
    generation: number;
  } | null>(null);
  const visibility = useHiddenItems();
  const [loaded, setLoaded] = useState<{
    readonly ids: readonly string[];
    readonly entries: readonly HiddenEntry[];
  } | null>(null);
  const [retry, setRetry] = useState(0);
  const [limit, setLimit] = useState(50);

  useEffect(() => {
    return client.cache.subscribeInvalidation((key) => {
      if (!key.length || key[0] === 'workspaces' || key[0] === 'items') {
        prior.current = null;
        setLoaded(null);
        setRetry((value) => value + 1);
      }
    });
  }, [client]);

  useEffect(() => {
    const controller = new AbortController();
    const ids = visibility.hiddenIds;
    const page = ids.slice(0, limit);
    async function load(): Promise<void> {
      const last = prior.current;
      const entries = last?.ids === ids && last.generation === retry ? [...last.entries] : [];
      for (let offset = entries.length; offset < page.length; offset += 50) {
        const chunk = page.slice(offset, offset + 50);
        const valid = chunk.filter(
          (id) =>
            /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id) &&
            id !== '00000000-0000-0000-0000-000000000000',
        );
        const titles = new Map<string, HiddenEntry>();
        if (valid.length) {
          try {
            const result = await client.query(navigation.hiddenItemTitles(workspaceId, valid), {
              signal: controller.signal,
              forceRefresh: true,
            });
            for (const row of result.entries) {
              titles.set(row.id, {
                id: row.id,
                title: row.title === null ? null : row.title || 'Untitled',
                failed: row.retryable,
              });
            }
          } catch (reason) {
            if (controller.signal.aborted || isCanceledError(reason)) return;
            const failed =
              !isNixApiError(reason) || (reason.status !== 403 && reason.status !== 404);
            for (const id of valid) titles.set(id.toLowerCase(), { id, title: null, failed });
          }
        }
        if (controller.signal.aborted) return;
        for (const id of chunk) {
          const row = titles.get(id.toLowerCase());
          entries.push(row ? { ...row, id } : { id, title: null, failed: false });
        }
        prior.current = { ids, entries: [...entries], generation: retry };
        setLoaded({ ids, entries: [...entries] });
      }
    }
    void load();
    return () => {
      controller.abort();
    };
  }, [client, visibility.hiddenIds, retry, limit, workspaceId]);

  const current = loaded?.ids === visibility.hiddenIds ? loaded.entries : [];
  const loading = current.length < Math.min(limit, visibility.hiddenIds.length);
  return (
    <HiddenItemsList
      entries={current}
      count={visibility.hiddenIds.length}
      loading={loading}
      hasMore={limit < visibility.hiddenIds.length}
      saveFailed={visibility.saveFailed}
      onOpen={onOpen}
      onShow={visibility.show}
      onShowAll={visibility.showAll}
      onRetry={() => {
        setLoaded(null);
        setRetry(retry + 1);
      }}
      onMore={() => {
        setLimit(limit + 50);
      }}
    />
  );
}
