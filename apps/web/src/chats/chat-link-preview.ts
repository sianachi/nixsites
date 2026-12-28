import { itemLink } from '@nix/web-foundation/lib/item-link';

/** A snippet may stop partway through the item ID. Keep previews plain and never fetch a title here. */
export function chatLinkPreview(text: string, workspaceId: string): string {
  const prefix = itemLink(window.location.origin, workspaceId, '');
  if (!text.includes(prefix)) return text;
  return text
    .split(/(\s+)/)
    .map((part) =>
      part.startsWith(prefix) && /^[a-f0-9-]{0,36}…?$/i.test(part.slice(prefix.length))
        ? 'Workspace link'
        : part,
    )
    .join('');
}
