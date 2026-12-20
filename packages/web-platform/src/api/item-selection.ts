import { navigation, type ItemOpen, type NixClient } from '@nix/api-client';
import { createSelection } from './selection';

const items = createSelection(navigation.openItem);
export const beginItemSelection = items.begin;
export const cancelItemSelection = items.cancel;

// Once the editor is mounted its readers own cancellation together through
// ServerCache. This key shares only pending work and stores no response.
export async function readSelection(
  client: NixClient,
  id: string,
  signal: AbortSignal,
): Promise<ItemOpen> {
  const result = await client.cache.read(
    ['items', id, 'selection'],
    (shared) => items.read(client, id, shared),
    { signal, forceRefresh: true, retain: false },
  );
  return result.data;
}
