import type { ReactNode } from 'react';
import type { CollaborationInfo } from '@nix/api-client';
import { Icon, Text, cn, focusRing } from '@nix/ui';
import {
  CalendarDays,
  CheckCircle2,
  CircleDashed,
  CircleHelp,
  Clock3,
  FilePenLine,
  MessageCircle,
} from 'lucide-react';
import { formatCalendarDay } from '@nix/web-foundation/lib/date-format';
import { PersonAvatar } from '../chats/chat-details';

const statusLabel = {
  draft: 'Draft',
  pending: 'In review',
  stale: 'Changed since review',
  changes: 'Changes requested',
  approved: 'Approved',
};

export function ReviewSummary({
  info,
  statusId,
}: {
  info: CollaborationInfo;
  statusId: string;
}): ReactNode {
  const { review, status } = info;
  const stale = status === 'stale';
  const StateIcon = {
    draft: FilePenLine,
    pending: Clock3,
    approved: CheckCircle2,
    changes: MessageCircle,
    stale: CircleHelp,
  }[status];
  return (
    <>
      <div
        id={statusId}
        role="status"
        aria-label="Review status"
        tabIndex={-1}
        className={cn('flex flex-wrap items-center justify-between gap-2 rounded-sm', focusRing)}
      >
        <div className="flex items-center gap-2">
          <span
            className={cn(
              'grid size-8 shrink-0 place-items-center rounded-md',
              status === 'approved'
                ? 'bg-series-3/20 text-series-3'
                : stale || status === 'changes'
                  ? 'bg-series-4/20 text-series-4'
                  : 'bg-accent/15 text-accent-text',
            )}
          >
            <Icon icon={StateIcon} />
          </span>
          <Text as="h3" variant="h5">
            {statusLabel[status]}
          </Text>
        </div>
        {review && !stale ? (
          <Text
            as="span"
            variant="note"
            className="rounded-full bg-accent/10 px-2 py-1 font-semibold tabular-nums"
          >
            {review.approved.length} of {review.reviewers.length} approved
          </Text>
        ) : null}
      </div>
      {review ? (
        <>
          <Text variant="note" tone="muted" className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {review.headSeq !== null ? (
              <span>
                {stale ? 'Reviewed revision' : 'Revision'} {review.headSeq}
              </span>
            ) : null}
            {review.dueAt ? (
              <span className="inline-flex items-center gap-1">
                <Icon icon={CalendarDays} size="sm" /> Due{' '}
                {formatCalendarDay(review.dueAt.slice(0, 10))}
              </span>
            ) : null}
          </Text>
          {review.detail ? (
            <Text variant="bodySmall" className="whitespace-pre-wrap wrap-anywhere">
              {review.detail}
            </Text>
          ) : null}
          <ul
            aria-label={stale ? 'Previous reviewers' : 'Reviewers'}
            className="space-y-3 border-t border-divider pt-3"
          >
            {review.reviewers.map((id, index) => {
              const name = review.reviewerNames[index] ?? 'Former member';
              const approved = review.approved.includes(id);
              const requested = review.changes.includes(id);
              const label = approved
                ? stale
                  ? 'Approved earlier version'
                  : 'Approved'
                : requested
                  ? 'Requested changes'
                  : status === 'pending'
                    ? 'Waiting'
                    : 'No response';
              const note = review.reviewerNotes[index];
              return (
                <li key={id} className="flex min-w-0 items-start gap-2">
                  <PersonAvatar id={id} name={name} small />
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex min-h-9 flex-wrap items-center justify-between gap-x-2">
                      <Text as="span" variant="bodySmall" className="font-semibold wrap-anywhere">
                        {name}
                      </Text>
                      <Text
                        as="span"
                        variant="note"
                        className={cn(
                          'inline-flex items-center gap-1 rounded-full px-2 py-1',
                          approved && !stale
                            ? 'bg-series-3/15'
                            : requested
                              ? 'bg-series-4/15'
                              : 'bg-foreground/5',
                        )}
                      >
                        <Icon
                          icon={approved ? CheckCircle2 : requested ? MessageCircle : CircleDashed}
                          size="sm"
                        />
                        {label}
                      </Text>
                    </div>
                    {note ? (
                      <Text
                        variant="bodySmall"
                        tone="muted"
                        className="whitespace-pre-wrap wrap-anywhere"
                      >
                        {note}
                      </Text>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
          <Text variant="note" tone="muted">
            {stale
              ? 'Earlier approvals do not cover the current version. Request a new review before publishing.'
              : status === 'approved'
                ? 'This version has all requested approvals.'
                : status === 'changes'
                  ? 'Review the feedback and start a new review after editing.'
                  : 'Publishing requires approval from every reviewer.'}
          </Text>
        </>
      ) : (
        <Text variant="bodySmall" tone="muted">
          {info.canEdit
            ? 'Choose reviewers to approve this version before publishing.'
            : 'No review has been requested.'}
        </Text>
      )}
    </>
  );
}
