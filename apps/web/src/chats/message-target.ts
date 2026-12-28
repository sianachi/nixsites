import { isUuid, type ChatAddress } from '@nix/api-client';

export function messageKey(target: ChatAddress): string {
  return [target.workspaceId, target.kind, target.conversationId, target.messageId].join('/');
}

/** This is a location only. Core checks the reader again when it is opened. */
export function messageParams(target: ChatAddress, position?: number | null): URLSearchParams {
  const params = new URLSearchParams();
  if (target.kind === 'pet') {
    params.set('pet', '1');
    params.set('profile', target.conversationId);
  } else {
    params.set(target.kind, target.conversationId);
  }
  params.set('at', target.messageId);
  if (target.kind === 'direct' && position != null) params.set('position', String(position));
  return params;
}

export function messageHref(target: ChatAddress, position?: number | null): string {
  return `/w/${target.workspaceId}/chats?${messageParams(target, position).toString()}`;
}

/** Only the links we issue can open Chats from an editable note. Never forward arbitrary parameters. */
export function parseMessageHref(
  href: string,
  origin: string,
): { workspaceId: string; params: URLSearchParams } | null {
  let url: URL;
  try {
    url = new URL(href, origin);
  } catch {
    return null;
  }
  if (url.origin !== origin || url.username || url.password || url.hash) return null;
  const workspaceId = /^\/w\/([^/]+)\/chats$/u.exec(url.pathname)?.[1] ?? '';
  const query = url.searchParams;
  const kind = (['direct', 'group', 'thread', 'pet'] as const).find((name) => query.has(name));
  const messageId = query.get('at') ?? '';
  if (!kind || !isUuid(workspaceId)) return null;
  const conversationId = query.get(kind === 'pet' ? 'profile' : kind) ?? '';
  if (!isUuid(conversationId)) return null;
  if (kind === 'pet' ? !/^[A-Za-z0-9_.:-]{1,80}$/u.test(messageId) : !isUuid(messageId))
    return null;
  const position = query.has('position') ? Number(query.get('position')) : null;
  if (position != null && (!Number.isSafeInteger(position) || position < 1)) return null;
  const params = messageParams({ workspaceId, kind, conversationId, messageId }, position);
  return params.toString() === query.toString() ? { workspaceId, params } : null;
}

export function reminderTime(value: string): string {
  return new Date(value).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}
