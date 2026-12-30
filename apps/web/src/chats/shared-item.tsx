import { collaboration, items } from '@nix/api-client';
import { Button, Icon, Text, focusRing } from '@nix/ui';
import { itemLink } from '@nix/web-foundation/lib/item-link';
import { useChatActions, type SharedChatItem } from '@nix/web-foundation/layout/chat-actions';
import { useCacheInvalidation } from '@nix/web-platform/api/use-cache-invalidation';
import { ArrowUpRight, FileText, Link2, LockKeyhole, X } from 'lucide-react';
import { type ReactElement, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { DirectDraft } from './use-direct-drafts';
import { useLoad } from './use-load';

/** Only a canonical signed-in address crosses the conversation boundary. No name, body or access grant. */
export function withLinks(
  text: string,
  workspace: string,
  links: readonly SharedChatItem[],
): string {
  return [text.trim(), ...links.map((link) => itemLink(window.location.origin, workspace, link.id))]
    .filter(Boolean)
    .join('\n');
}

function LinkAccess({
  itemId,
  recipient,
}: {
  itemId: string;
  recipient: string | null;
}): ReactNode {
  const { state } = useLoad('access:' + itemId + ':' + (recipient ?? 'group'), (api, signal) =>
    api.execute(
      collaboration.change(itemId, {
        action: 'checkAccess',
        targets: recipient ? [recipient] : [],
      }),
      { signal },
    ),
  );
  if (state.status === 'loading') return 'Checking link access…';
  if (state.status === 'error') return 'Access unconfirmed. Sending this link grants no access.';
  if (!state.data.hasAccess)
    return 'This link may need a password or workspace access. Sending it grants no access.';
  return recipient
    ? 'Recipient can open this link · Access stays the same'
    : 'Workspace members can open this link · Access stays the same';
}

export function PendingItem({
  item,
  remove,
  disabled,
  recipient,
}: {
  readonly recipient?: string | null;
  readonly item: SharedChatItem;
  readonly remove: () => void;
  readonly disabled?: boolean;
}): ReactElement {
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-lg border border-divider bg-view-row p-2">
      <span className="grid size-9 shrink-0 place-items-center rounded-md bg-accent/15 text-accent-text">
        <Icon icon={Link2} size="sm" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <Text variant="bodySmall" className="font-semibold" title={item.title} truncate>
          {item.title || 'Untitled'}
        </Text>
        <Text variant="note" tone="muted">
          {recipient === undefined ? (
            'Link only · Access stays the same'
          ) : (
            <LinkAccess itemId={item.id} recipient={recipient} />
          )}
        </Text>
      </div>
      <Button
        variant="icon"
        disabled={disabled}
        aria-label={`Remove link to ${item.title}`}
        onClick={remove}
      >
        <Icon icon={X} size="sm" />
      </Button>
    </div>
  );
}

export function DraftLinks({
  draft,
  recipient = null,
}: {
  readonly draft: DirectDraft;
  readonly recipient?: string | null;
}): ReactNode {
  if (!draft.value.links.length) return null;
  return (
    <div
      aria-label="Workspace links"
      className="flex min-w-0 max-h-36 flex-col gap-1 overflow-y-auto"
    >
      {draft.value.links.map((item) => (
        <PendingItem
          key={item.id}
          item={item}
          recipient={recipient}
          disabled={draft.value.busy}
          remove={() => {
            draft.update((current) => ({
              ...current,
              links: current.links.filter((link) => link.id !== item.id),
            }));
          }}
        />
      ))}
    </div>
  );
}

function ItemLink({
  id,
  workspace,
}: {
  readonly id: string;
  readonly workspace: string;
}): ReactElement {
  const actions = useChatActions();
  const item = useLoad(`preview:${workspace}:${id}`, (api, signal) =>
    api.query(items.itemById(id), { forceRefresh: true, signal }),
  );
  useCacheInvalidation((key) => key[0] === 'items' && key[1] === id, item.reload);
  const visible =
    item.state.status === 'ready' &&
    item.state.data.workspaceId === workspace &&
    item.state.data.id === id &&
    item.state.data.lifecycleState === 'active'
      ? item.state.data
      : null;
  const unavailable = item.state.status === 'error' && item.state.forbidden;
  const title = visible ? visible.title || 'Untitled' : 'Workspace item';
  const description = unavailable ? 'Unavailable' : 'Open in workspace';
  return (
    <Link
      aria-label={`${title}, ${description}`}
      to={itemLink('', workspace, id)}
      onClick={(event) => {
        if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey)
          actions?.dismiss();
      }}
      className={`my-1 flex min-w-0 items-center gap-2 rounded-md bg-background/60 p-2 text-left hover:bg-background/90 ${focusRing}`}
    >
      <span className="grid size-9 shrink-0 place-items-center rounded-md bg-accent/15 text-accent-text">
        <Icon icon={unavailable ? LockKeyhole : FileText} size="sm" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <Text as="span" variant="bodySmall" className="max-w-60 font-semibold" truncate>
          {title}
        </Text>
        <Text as="span" variant="note" tone="muted">
          {description}
        </Text>
      </span>
      <Icon icon={ArrowUpRight} size="sm" />
    </Link>
  );
}

/** Preview only our own exact item links. Leave external URLs, fragments and arbitrary query strings as text. */
export function SharedMessage({
  workspace,
  text,
  renderText,
}: {
  readonly workspace: string;
  readonly text: string;
  readonly renderText: (text: string) => ReactNode;
}): ReactNode {
  const lines = text.split('\n');
  const ids: string[] = [];
  const prefix = itemLink(window.location.origin, workspace, '');
  // Bound client lookups even for hand-written messages with many URLs.
  while (lines.length && ids.length < 4) {
    const line = lines.at(-1) ?? '';
    const id = line.slice(prefix.length);
    if (!line.startsWith(prefix) || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) break;
    lines.pop();
    if (!ids.includes(id)) ids.unshift(id);
  }
  if (!ids.length) return renderText(text);
  return (
    <>
      {lines.length ? renderText(lines.join('\n')) : null}
      {ids.map((id) => (
        <ItemLink key={id} workspace={workspace} id={id} />
      ))}
    </>
  );
}
