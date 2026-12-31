import type { ChatAddress, NixClient } from '@nix/api-client';
import { createNote } from '@nix/web-workspaces/launch/create-note';
import { messageHref } from './message-target';

export type WorkKind = 'task' | 'note';

export interface MessageWork {
  readonly kind: WorkKind;
  readonly workspaceId: string;
  readonly parentId: string | null;
  readonly title: string;
  readonly text: string;
  readonly due: string;
  readonly assignee: string;
  readonly source: { readonly target: ChatAddress; readonly position?: number | undefined } | null;
}

/** Only the reviewed fields cross the workspace boundary. No source metadata, file capabilities or Markdown. */
export function createMessageWork(
  client: NixClient,
  getAccessToken: () => Promise<string | null>,
  work: MessageWork,
  idempotencyKey: string,
): ReturnType<typeof createNote> {
  const { kind, workspaceId, due, assignee } = work;
  const title = work.title.trim();
  const doc = messageWorkDocument(work);

  return createNote({
    client,
    getAccessToken,
    workspaceId,
    parentId: work.parentId,
    title,
    idempotencyKey,
    ...(kind === 'task'
      ? {
          properties: {
            completion: false,
            ...(due ? { due_date: due } : {}),
            ...(assignee ? { assignee } : {}),
          },
        }
      : {}),
    ...(doc ? { body: { doc } } : {}),
  });
}

/** Reuse the exact reviewed details for recovery, without issuing another create. */
export function messageWorkDocument({
  source,
  text,
}: MessageWork): { type: 'doc'; content: unknown[] } | null {
  const url = source
    ? new URL(messageHref(source.target, source.position), window.location.origin).href
    : null;
  const content: unknown[] = text.trim()
    ? text
        .split(/\r?\n/u)
        .map((line) =>
          line === ''
            ? { type: 'paragraph' }
            : { type: 'paragraph', content: [{ type: 'text', text: line }] },
        )
    : [];
  if (url)
    content.push({
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: 'View original message in Chats',
          marks: [{ type: 'link', attrs: { href: url } }],
        },
      ],
    });
  return content.length ? { type: 'doc', content } : null;
}
