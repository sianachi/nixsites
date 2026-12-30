import { views, type NixClient } from '@nix/api-client';
import { useSessionStore } from '@nix/web-foundation/lib/session-store';
import { hiddenItemsKey, readHiddenItems } from '@nix/web-foundation/lib/view-hidden-items';
import { useDisplayedView } from '@nix/web-platform/panes/displayed-view';
import { paneParam, VIEW_PARAM } from '@nix/web-platform/panes/pane-params';

/** The address is untrusted. No free text, sort, search, event or filter travels with a turn. */
export function selectedViewId(search: URLSearchParams, pane = 0): string | null {
  const [id, ...others] = search.getAll(paneParam(VIEW_PARAM, pane));
  return !others.length && id && id !== 'document' && /^[a-zA-Z0-9_-]{1,128}$/.test(id) ? id : null;
}

// A saved default often has no view parameter. Share only what this editor
// is displaying. An explicit, malformed or stale selection must not fall back.
export function useSelectedViewId(
  workspaceId: string,
  itemId: string | null,
  search: URLSearchParams,
  pane = 0,
): string | null {
  const shown = useDisplayedView(workspaceId, itemId, pane);
  if (!itemId) return null;
  if (!search.has(paneParam(VIEW_PARAM, pane))) return shown ?? null;
  const requested = selectedViewId(search, pane);
  return shown === undefined || requested === shown ? requested : null;
}

export function hiddenViews(workspaceId: string, itemId: string): readonly string[] {
  const subject = useSessionStore.getState().profile?.subject;
  return subject ? readHiddenItems(hiddenItemsKey(subject, workspaceId) + ':views:' + itemId) : [];
}

/** Called only after checking the page. The name is for the removable chip, never the provider. */
export async function checkedSelection(
  client: NixClient,
  workspaceId: string,
  itemId: string,
  id: string,
  signal: AbortSignal,
): Promise<{ id: string; name: string } | undefined> {
  if (hiddenViews(workspaceId, itemId).includes(id)) return undefined;
  const result = await client.query(views.containerViews(itemId), { signal, forceRefresh: true });
  if (result.unrenderable.includes(id)) return undefined;
  return result.views.find((view) => view.id === id);
}
