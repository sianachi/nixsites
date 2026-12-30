import type { ActivityEntry } from '@nix/api-client';
import { Icon, Text, cn, focusRing } from '@nix/ui';
import { ClipboardCheck, Globe, MessageSquareText } from 'lucide-react';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { collaborationHref } from './use-collaboration';

export function count(value: number, noun: string): string {
  return String(value) + ' ' + noun + (value === 1 ? '' : 's');
}

/** Preserve the first visible event and fold repetitive updates into it. A direct
 * mention, a decision or a review is always its own action. */
interface ActivityGroup {
  first: ActivityEntry;
  earlier: ActivityEntry[];
}

export function groupActivity(entries: readonly ActivityEntry[]): ActivityGroup[] {
  const groups: ActivityGroup[] = [];
  const replies = new Map<string, ActivityEntry[]>();
  for (const entry of entries) {
    const previous = groups.at(-1);
    if (
      entry.kind === 'edit' &&
      previous?.first.kind === 'edit' &&
      previous.first.itemId === entry.itemId &&
      Math.abs(Date.parse(previous.first.createdAt) - Date.parse(entry.createdAt)) <= 5 * 60_000
    ) {
      previous.earlier.push(entry);
      continue;
    }
    const key =
      entry.kind === 'reply' && entry.threadId && !entry.mentioned
        ? entry.itemId + '/' + entry.threadId
        : null;
    const existing = key ? replies.get(key) : undefined;
    if (existing) {
      existing.push(entry);
      continue;
    }
    const earlier: ActivityEntry[] = [];
    groups.push({ first: entry, earlier });
    if (key) replies.set(key, earlier);
  }
  return groups;
}

/** Summarize only the visible window. A past request is evidence of a request, never of current approval. */
export function summarize(entries: readonly ActivityEntry[]): string {
  const authors = new Set(entries.map((entry) => entry.actorId));
  const kinds = new Map<string, number>();
  for (const entry of entries) kinds.set(entry.kind, (kinds.get(entry.kind) ?? 0) + 1);
  const total = (...names: string[]) => names.reduce((n, name) => n + (kinds.get(name) ?? 0), 0);
  const parts: [number, string][] = [
    [groupActivity(entries).filter(({ first }) => first.kind === 'edit').length, 'editing session'],
    [total('comment', 'reply'), 'comment'],
    [total('assign'), 'assignment change'],
    [total('task'), 'linked task'],
    [total('review'), 'review request'],
    [total('changes'), 'revision request'],
    [total('approve'), 'approval'],
    [total('decision'), 'decision'],
    [total('resolve'), 'resolution'],
    [total('reopen'), 'reopened discussion'],
    [total('withdraw'), 'withdrawn review'],
    [total('invite'), 'invitation'],
    [total('publish'), 'publication'],
    [total('rollback'), 'rollback'],
    [total('unpublish'), 'site removal'],
    [total('acknowledge', 'unacknowledge'), 'acknowledgement change'],
  ];
  const visible = parts.filter(([n]) => n > 0);
  if (visible.length > 3) {
    const other = visible.splice(2).reduce((sum, [n]) => sum + n, 0);
    visible.push([other, 'other update']);
  }
  return [count(authors.size, 'contributor'), ...visible.map(([n, noun]) => count(n, noun))].join(
    ' · ',
  );
}

export function ActivityDigest({
  entries,
  more,
  onOpen,
}: {
  entries: ActivityEntry[];
  more: boolean;
  onOpen: (() => void) | undefined;
}): ReactNode {
  const { workspaceId } = useWorkspace();
  const groups = new Map<string, ActivityEntry[]>();
  for (const entry of entries) {
    const group = groups.get(entry.itemId) ?? [];
    group.push(entry);
    groups.set(entry.itemId, group);
  }
  return (
    <div className="min-w-0 space-y-2 rounded-lg border border-divider bg-surface-raised bg-linear-to-br from-series-4/10 to-surface-raised p-3 shadow-sm">
      <Text as="h3" variant="bodySmall" className="font-semibold">
        Highlights
      </Text>
      <Text variant="note" tone="muted" role="status">
        {more ? 'Loaded so far · ' : ''}
        {summarize(entries)}
      </Text>
      {groups.size === 1 && entries.length > 1 ? (
        <Highlights events={entries} />
      ) : groups.size > 1 ? (
        <details className="text-sm">
          <summary
            className={cn(
              'cursor-pointer rounded-sm py-2 font-medium text-accent-text hover:underline any-pointer-coarse:min-h-(--control-lg)',
              focusRing,
            )}
          >
            Summary by note
          </summary>
          <ul className="flex flex-col gap-3 py-2">
            {Array.from(groups, ([id, group]) => {
              const event = group[0];
              if (!event) return null;
              const authors = new Set(group.map((entry) => entry.actor));
              return (
                <li key={id} className="min-w-0 space-y-1 wrap-anywhere">
                  <Link
                    className={cn(
                      'rounded-sm font-medium text-accent-text hover:underline',
                      focusRing,
                    )}
                    to={collaborationHref(workspaceId, id)}
                    onClick={onOpen}
                  >
                    {event.title || 'Untitled'}
                  </Link>
                  <Text variant="note" tone="muted">
                    {Array.from(authors).slice(0, 3).join(', ')}
                    {authors.size > 3 ? ' and ' + String(authors.size - 3) + ' more' : ''}
                  </Text>
                  <Highlights events={group} />
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

/** Events arrive newest first. Name the exact revision so a past approval never
 * reads like a decision on a later edit. */
function Highlights({ events }: { events: ActivityEntry[] }): ReactNode {
  const publication = events.find((entry) =>
    ['publish', 'rollback', 'unpublish'].includes(entry.kind),
  );
  const review = events.find((entry) =>
    ['approve', 'changes', 'withdraw', 'review'].includes(entry.kind),
  );
  const decision = events.find((entry) => entry.kind === 'decision');
  if (!publication && !decision && !review) return null;
  return (
    <div className="space-y-3 pt-1 wrap-anywhere">
      {publication ? (
        <div className="flex items-start gap-2">
          <Icon icon={Globe} size="sm" className="mt-0.5 shrink-0 text-accent-text" />
          <Text variant="bodySmall">
            {publication.actor}{' '}
            {publication.kind === 'unpublish'
              ? 'unpublished the site'
              : publication.kind === 'rollback'
                ? 'restored a previous publication'
                : publication.headSeq !== null
                  ? 'published revision ' + String(publication.headSeq)
                  : 'published the site'}
            .
          </Text>
        </div>
      ) : null}
      {review ? (
        <div className="flex items-start gap-2">
          <Icon icon={ClipboardCheck} size="sm" className="mt-0.5 shrink-0 text-accent-text" />
          <Text variant="bodySmall">
            {review.actor}{' '}
            {review.kind === 'approve'
              ? 'approved'
              : review.kind === 'changes'
                ? 'requested changes to'
                : review.kind === 'withdraw'
                  ? 'withdrew the review of'
                  : 'requested a review of'}{' '}
            {review.headSeq !== null ? 'revision ' + String(review.headSeq) : 'a version'}.
          </Text>
        </div>
      ) : null}
      {decision ? (
        <div className="flex items-start gap-2">
          <Icon icon={MessageSquareText} size="sm" className="mt-0.5 shrink-0 text-accent-text" />
          <Text variant="bodySmall">
            {decision.actor} recorded a decision.{decision.detail ? ' ' + decision.detail : ''}
          </Text>
        </div>
      ) : null}
    </div>
  );
}
