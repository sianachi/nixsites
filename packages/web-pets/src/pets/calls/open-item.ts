import { items, locks, search, views, type NixClient } from '@nix/api-client';
import { DOCUMENT_VIEW } from '@nix/web-collections/core/container-model';
import { useSessionStore } from '@nix/web-foundation/lib/session-store';
import { hiddenItemsKey, readHiddenItems } from '@nix/web-foundation/lib/view-hidden-items';
import { clearViewState } from '@nix/web-platform/panes/pane-params';
import { z } from 'zod';

function normalize(value: string) {
  return value.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

/** Resolve spoken labels locally. Never turn provider text into a URL, selector or item ID. */
export async function itemNavigation(
  client: NixClient,
  workspaceId: string,
  title: string,
  view: string,
  currentItem: string | null,
  currentSearch: string,
  signal: AbortSignal,
): Promise<string | null> {
  const options = { signal, forceRefresh: true };
  let id = currentItem;
  if (title) {
    const hits = await client.query(search.searchItems(title, 100, workspaceId), options);
    const matches = hits.results.filter(
      (hit) => hit.workspaceId === workspaceId && normalize(hit.title ?? '') === normalize(title),
    );
    if (hits.truncated || matches.length !== 1 || !matches[0] || matches[0].locked) return null;
    id = matches[0].id;
  }
  if (!id || !z.uuid().safeParse(id).success) return null;
  const [item, lock] = await Promise.all([
    client.query(items.itemById(id), options),
    client.query(locks.getItemLock(id), options),
  ]);
  if (
    item.workspaceId !== workspaceId ||
    item.id !== id ||
    lock.locked ||
    item.withheldFromPets ||
    item.settings.withholdFromPets ||
    (title && normalize(item.title) !== normalize(title))
  )
    return null;

  const params = new URLSearchParams(title ? { item: id } : currentSearch);
  if (view) {
    const stored = await client.query(views.containerViews(id), options);
    const subject = useSessionStore.getState().profile?.subject;
    const hidden = subject
      ? readHiddenItems(hiddenItemsKey(subject, workspaceId) + ':views:' + id)
      : [];
    const available = stored.views.filter((entry) => !stored.unrenderable.includes(entry.id));
    if (!stored.hideDocument || !available.length)
      available.push({ id: DOCUMENT_VIEW, name: 'Document', kind: DOCUMENT_VIEW });
    const visible = available.filter((entry) => !hidden.includes(entry.id));
    const wanted = normalize(view);
    const named = visible.filter((entry) => normalize(entry.name) === wanted);
    const matches = named.length
      ? named
      : visible.filter((entry) => normalize(entry.kind) === wanted);
    if (matches.length !== 1 || !matches[0]?.id) return null;
    clearViewState(params, 0);
    params.set('view', matches[0].id);
  }
  return '?' + params.toString();
}
