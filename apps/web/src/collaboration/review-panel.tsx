import type { Dispatch, ReactNode, SetStateAction } from 'react';
import type { CollaborationInfo } from '@nix/api-client';
import {
  Button,
  Dialog,
  Field,
  Icon,
  Input,
  Menu,
  Text,
  Textarea,
  cn,
  focusRing,
  useUndo,
  type MenuAction,
} from '@nix/ui';
import {
  Bell,
  BellOff,
  Check,
  ChevronRight,
  GitCompare,
  Globe,
  Link2,
  MessageCircle,
  MessageSquarePlus,
  MoreHorizontal,
  Send,
  Settings2,
  ShieldX,
  Users,
  UserPlus,
} from 'lucide-react';
import { ReviewSummary } from './review-summary';
import { watchBodyChanges } from '@nix/web-editor/editor/body-changes';
import { useItemComments } from '@nix/web-editor/editor/comment-anchors';
import { flushPendingWork } from '@nix/web-foundation/lib/pending-work';
import { useAuth } from '@nix/web-platform/auth/auth-provider';
import { useCapabilities } from '@nix/web-platform/session/capabilities-context';
import { SharePublicLinkDialog } from '../items/share-public-link-dialog';
import { useCurrentPrincipal } from '@nix/web-platform/session/use-current-principal';
import { InviteSection } from '@nix/web-workspaces/workspaces/settings/invite-section';
import { useWorkspaceAdministration } from '@nix/web-workspaces/workspaces/use-workspace-administration';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { useEffect, useEffectEvent, useId, useState } from 'react';
import { blockTexts, diffBlocks, type DiffEntry } from '../history/block-diff';
import { fetchStateAt } from '../history/history-api';
import { BlockDiffList } from '../history/history-sidebar';
import { EnableDiscussionTool } from '../panel/comments-pane';
import { Activity } from './activity';
import { useVisit } from './visit-banner';
import { PeoplePicker, type Person } from './people-picker';
import { collaborationHref, useCollaboration, useCollaborationWrite } from './use-collaboration';

type ReviewDraft = { reviewId: string; reviewerId: string; text: string } | null;
type ReviewDraftState = readonly [ReviewDraft, Dispatch<SetStateAction<ReviewDraft>>];

// The item panel owns the draft across tool switches. A new review or a different
// reviewer must never inherit another response.
export function useReviewDraft(): ReviewDraftState {
  return useState<ReviewDraft>(null);
}

export function ReviewPanel({
  itemId,
  draft,
  title = 'Untitled',
  openComments,
  textNote = true,
  enableComments,
  enableSuggestions,
}: {
  itemId: string;
  draft?: ReviewDraftState;
  title?: string;
  openComments?: (() => void) | undefined;
  textNote?: boolean;
  enableComments?: (() => Promise<string | null>) | undefined;
  enableSuggestions?: (() => Promise<string | null>) | undefined;
}): ReactNode {
  const localDraft = useReviewDraft();
  const { info, error, retry } = useCollaboration(itemId);
  const { publicLinks } = useCapabilities();
  const [sharingPublicly, setSharingPublicly] = useState(false);
  const refresh = useEffectEvent(retry);
  useEffect(
    () =>
      watchBodyChanges(itemId, () => {
        refresh();
      }),
    [itemId],
  );
  const visit = useVisit(itemId);
  if (error)
    return (
      <>
        <Text role="alert">{error}</Text>
        <Button onClick={retry}>Try again</Button>
      </>
    );
  if (!info) return <Text role="status">Loading review…</Text>;
  const showPublicLink = publicLinks && textNote && info.canEdit;
  return (
    <div className="grid min-w-0 grid-cols-1 items-start gap-4 @2xl/settings:grid-cols-2 @2xl/settings:gap-6">
      <div className="flex min-w-0 flex-col gap-3">
        <ReviewActions
          key={info.review?.id ?? itemId}
          itemId={itemId}
          info={info}
          draft={draft ?? localDraft}
          onPublicLink={
            showPublicLink
              ? () => {
                  setSharingPublicly(true);
                }
              : undefined
          }
          openComments={openComments}
          textNote={textNote}
        />
        {showPublicLink && sharingPublicly ? (
          <SharePublicLinkDialog
            itemId={itemId}
            title={title}
            onClose={() => {
              setSharingPublicly(false);
            }}
          />
        ) : null}
        {textNote && info.canEdit ? (
          <details className="min-w-0">
            <summary
              className={cn(
                'group flex min-h-(--control-md) cursor-pointer list-none items-center gap-2 rounded-md text-muted hover:text-foreground any-pointer-coarse:min-h-(--control-lg)',
                focusRing,
              )}
            >
              <Icon icon={Settings2} size="sm" />
              <Text as="span" variant="bodySmall" className="flex-1 font-medium">
                Discussion settings
              </Text>
              <Icon icon={ChevronRight} size="sm" className="group-open:rotate-90" />
            </summary>
            <div className="flex flex-col gap-3 py-2">
              {enableComments ? (
                <EnableDiscussionTool onTurnOn={enableComments} />
              ) : (
                <Text variant="note" tone="muted">
                  Comments are on for this note.
                </Text>
              )}
              {enableSuggestions ? (
                <EnableDiscussionTool feature="suggestions" onTurnOn={enableSuggestions} />
              ) : (
                <Text variant="note" tone="muted">
                  To propose an edit, select Suggesting in the writing tools.
                </Text>
              )}
            </div>
          </details>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-col gap-3 border-t border-divider pt-3 @2xl/settings:border-t-0 @2xl/settings:border-l @2xl/settings:pt-0 @2xl/settings:pl-6">
        <Text as="h3" variant="h5">
          Activity
        </Text>
        <Activity itemId={itemId} initialFilter={visit ? 'unseen' : 'activity'} />
      </div>
    </div>
  );
}

function ReviewActions({
  itemId,
  draft: [draft, setDraft],
  onPublicLink,
  openComments,
  info,
  textNote,
}: {
  itemId: string;
  info: CollaborationInfo;
  draft: ReviewDraftState;
  onPublicLink: (() => void) | undefined;
  openComments: (() => void) | undefined;
  textNote: boolean;
}) {
  const { principal } = useCurrentPrincipal();
  const { workspaceId, workspace } = useWorkspace();
  const undo = useUndo();
  const [inviting, setInviting] = useState(false);
  const [panel, setPanel] = useState<'review' | 'invite' | 'decision' | 'compare' | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [due, setDue] = useState('');
  const [detail, setDetail] = useState('');
  const statusId = useId();
  const response =
    draft && draft.reviewId === info.review?.id && draft.reviewerId === principal?.id
      ? draft.text
      : '';
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { save, busy, error } = useCollaborationWrite(itemId);
  const { review, status, following, canEdit, canManage, canComment, version, headSeq } = info;
  const current = useItemComments(itemId);
  const open = current.threads.filter((t) => !t.resolvedAt).length;
  const reviewer =
    principal &&
    review?.reviewers.includes(principal.id) &&
    !review.approved.includes(principal.id);
  const pending = busy || checking;
  const show = (next: typeof panel) => {
    setPanel(next);
    setPeople([]);
    setDue('');
    setDetail('');
    setProblem(null);
  };
  const submit = async (
    action: 'review' | 'approve' | 'changes' | 'withdraw' | 'invite' | 'decision',
  ) => {
    if (pending) return;
    const trigger = document.activeElement;
    setProblem(null);
    setChecking(true);
    try {
      if (action === 'review' || action === 'approve' || action === 'changes')
        await flushPendingWork();
      const messages = {
        review: 'Review requested',
        approve: 'Version approved',
        changes: 'Changes requested',
        withdraw: 'Review withdrawn',
        invite: 'Sent to collaborators',
        decision: 'Decision recorded',
      };
      const result = await save(
        {
          action,
          version,
          reviewId: review?.id ?? null,
          detail: action === 'approve' || action === 'changes' ? response : detail,
          ...(action === 'review' || action === 'invite'
            ? { targets: people.map((p) => p.id) }
            : {}),
          ...(action === 'review' && due
            ? { dueAt: new Date(due + 'T23:59:59Z').toISOString() }
            : {}),
        },
        messages[action],
      );
      if (result) {
        show(null);
        if (
          action === 'approve' ||
          action === 'changes' ||
          action === 'withdraw' ||
          action === 'review'
        ) {
          setDraft((current) => (current === draft ? null : current));
          // The response buttons disappear. Keep the result in view unless focus moved on.
          if (document.activeElement === trigger || document.activeElement === document.body) {
            const resultHeading = document.getElementById(statusId);
            resultHeading?.focus({ preventScroll: true });
            resultHeading?.scrollIntoView({ block: 'nearest' });
          }
        }
      }
    } catch {
      setProblem('Finish saving your edits before reviewing this version.');
    } finally {
      setChecking(false);
    }
  };
  const link = async () => {
    try {
      await navigator.clipboard.writeText(
        new URL(collaborationHref(workspaceId, itemId), window.location.origin).href,
      );
      undo.notify(textNote ? 'Copied note link' : 'Copied page link');
    } catch {
      setProblem('Could not copy the link. Check clipboard permissions.');
    }
  };
  const mayRequest = canEdit && (!review || review.requesterId === principal?.id || canManage);
  const respond = reviewer && canComment && status === 'pending';
  const earlier = review?.headSeq ?? null;
  const canCompare = textNote && earlier !== null && headSeq !== null && headSeq !== earlier;
  const startLabel = review ? 'Start new review' : 'Request review';
  const followLabel = `${following ? 'Unfollow' : 'Follow'} ${textNote ? 'note' : 'page'}`;
  const copyLabel = textNote ? 'Copy note link' : 'Copy page link';
  const canInvite = canManage && workspace.canManageMembers && !workspace.membershipLocked;
  const sharing: MenuAction[] = [];
  if (canEdit)
    sharing.push({
      label: 'Send to members',
      icon: Send,
      onSelect: () => {
        show('invite');
      },
    });
  if (canInvite)
    sharing.push({
      label: 'Invite to workspace',
      icon: Users,
      onSelect: () => {
        setInviting(true);
      },
    });
  if (onPublicLink)
    sharing.push({ label: 'Share public link…', icon: Globe, onSelect: onPublicLink });
  const more: MenuAction[] = [];
  if (canEdit)
    more.push({
      label: 'Record decision',
      icon: MessageSquarePlus,
      onSelect: () => {
        show('decision');
      },
    });
  if (mayRequest && review && status !== 'stale')
    more.push({
      label: startLabel,
      icon: Send,
      onSelect: () => {
        show('review');
      },
    });
  if (canManage && review)
    more.push({
      label: 'Withdraw review requirement',
      icon: ShieldX,
      destructive: true,
      disabled: pending,
      onSelect: () => void submit('withdraw'),
    });
  return (
    <section aria-label="Review and share" className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-col gap-3 rounded-lg border border-divider bg-surface-raised bg-linear-to-br from-accent/5 to-surface-raised p-3 shadow-sm">
        <ReviewSummary statusId={statusId} info={info} />
        {canCompare ? (
          <>
            <Button
              variant="ghost"
              className="self-start"
              aria-expanded={panel === 'compare'}
              onClick={() => {
                show(panel === 'compare' ? null : 'compare');
              }}
            >
              <Icon icon={GitCompare} size="sm" /> Compare with revision {earlier}
            </Button>
            {panel === 'compare' ? (
              <Compare key={version} itemId={itemId} before={earlier} after={headSeq} />
            ) : null}
          </>
        ) : null}
        {respond && !panel ? (
          <>
            <Textarea
              aria-label="Review notes"
              placeholder="Add review notes…"
              rows={1}
              autoGrow
              className="max-h-36"
              maxLength={2000}
              value={response}
              onChange={(e) => {
                if (review)
                  setDraft({ reviewId: review.id, reviewerId: principal.id, text: e.target.value });
              }}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                aria-label="Approve version"
                className="grow whitespace-nowrap"
                disabled={pending}
                onClick={() => void submit('approve')}
              >
                <Icon icon={Check} size="sm" />
                Approve
              </Button>
              <Button
                className="grow whitespace-nowrap"
                disabled={pending}
                variant="secondary"
                onClick={() => void submit('changes')}
              >
                Request changes
              </Button>
            </div>
          </>
        ) : null}
        {mayRequest && (!review || status === 'stale') && !panel ? (
          <Button
            disabled={pending}
            onClick={() => {
              show('review');
            }}
          >
            <Icon icon={Send} size="sm" />
            {startLabel}
          </Button>
        ) : null}
      </div>
      {current.status === 'ready' && open > 0 ? (
        openComments ? (
          <Button variant="subtle" className="justify-start" onClick={openComments}>
            <Icon icon={MessageCircle} size="sm" />
            {open} open {open === 1 ? 'discussion' : 'discussions'}
            <Icon icon={ChevronRight} className="ml-auto" size="sm" />
          </Button>
        ) : (
          <Text variant="note" tone="muted">
            {open} open {open === 1 ? 'discussion' : 'discussions'}
          </Text>
        )
      ) : null}
      {!panel || panel === 'compare' ? (
        <div
          role="group"
          aria-label="Sharing and updates"
          className="flex min-w-0 flex-wrap items-center gap-1"
        >
          {sharing.length ? (
            <Menu label="Sharing options" items={sharing}>
              {(trigger) => (
                <Button {...trigger} variant="secondary" className="mr-auto" disabled={pending}>
                  <Icon icon={UserPlus} size="sm" /> Share
                </Button>
              )}
            </Menu>
          ) : null}
          <Button
            variant="subtle"
            className="w-(--control-md)"
            aria-label={copyLabel}
            title={copyLabel}
            onClick={() => void link()}
          >
            <Icon icon={Link2} />
          </Button>
          <Button
            variant={following ? 'ghost' : 'subtle'}
            className="w-(--control-md)"
            title={followLabel}
            aria-label={followLabel}
            onClick={() =>
              void save(
                { action: following ? 'unfollow' : 'follow' },
                following ? 'Stopped following' : 'Following',
                () => ({ action: following ? 'follow' : 'unfollow' }),
              )
            }
            disabled={pending}
          >
            <Icon icon={following ? BellOff : Bell} />
          </Button>
          {more.length ? (
            <Menu label="Review actions" items={more}>
              {(trigger) => (
                <Button
                  {...trigger}
                  variant="subtle"
                  className="w-(--control-md)"
                  aria-label="Review actions"
                  title="Review actions"
                  disabled={pending}
                >
                  <Icon icon={MoreHorizontal} />
                </Button>
              )}
            </Menu>
          ) : null}
        </div>
      ) : null}
      {canInvite && inviting ? (
        <InviteWorkspace
          close={() => {
            setInviting(false);
          }}
        />
      ) : null}
      {panel === 'review' || panel === 'invite' || panel === 'decision' ? (
        <form
          ref={focusReviewForm}
          className="flex min-w-0 flex-col gap-3 rounded-lg border border-divider bg-surface-raised p-3 shadow-sm"
          onSubmit={(event) => {
            event.preventDefault();
            void submit(panel);
          }}
        >
          <Text as="h3" variant="h5">
            {panel === 'decision'
              ? 'Record decision'
              : panel === 'review'
                ? startLabel
                : 'Share with members'}
          </Text>
          {panel === 'invite' ? (
            <Text variant="note" tone="muted">
              Send a link to people who already have access to this workspace.
            </Text>
          ) : null}
          {panel === 'decision' ? null : (
            <PeoplePicker people={people} exclude={principal?.id} onChange={setPeople} />
          )}
          {panel === 'review' ? (
            <>
              <Field label="Review deadline (optional)">
                {(control) => (
                  <Input
                    {...control}
                    type="date"
                    value={due}
                    onChange={(e) => {
                      setDue(e.target.value);
                    }}
                  />
                )}
              </Field>
              <Text variant="note" tone="muted">
                Everyone you select must approve{' '}
                {headSeq === null ? 'this version' : `revision ${String(headSeq)}`} before
                publishing.
              </Text>
            </>
          ) : null}
          <Field label={panel === 'decision' ? 'Decision and reason' : 'Message (optional)'}>
            {(control) => (
              <Textarea
                {...control}
                rows={2}
                autoGrow
                className="max-h-36"
                maxLength={2000}
                value={detail}
                onChange={(e) => {
                  setDetail(e.target.value);
                }}
              />
            )}
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              disabled={pending || (panel === 'decision' ? !detail.trim() : !people.length)}
            >
              {panel === 'review'
                ? 'Send review request'
                : panel === 'invite'
                  ? textNote
                    ? 'Send note link'
                    : 'Send page link'
                  : 'Save decision'}
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                show(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : null}
      {pending ? (
        <Text role="status" variant="note">
          Saving…
        </Text>
      ) : null}
      {error || problem ? (
        <Text role="alert" variant="note">
          {error ?? problem}
        </Text>
      ) : null}
    </section>
  );
}

function focusReviewForm(node: HTMLFormElement | null): void {
  node?.querySelector<HTMLElement>('input, textarea')?.focus({ preventScroll: true });
  node?.scrollIntoView({ block: 'nearest' });
}

function InviteWorkspace({ close }: { close: () => void }) {
  const { workspace } = useWorkspace();
  const [query, setQuery] = useState('');
  const administration = useWorkspaceAdministration(query);
  return (
    <Dialog
      open
      titleIcon={UserPlus}
      title={`Invite to ${workspace.name}`}
      closeDisabled={administration.working}
      onClose={() => {
        if (!administration.working) close();
      }}
    >
      <div className="flex min-w-0 flex-col gap-3">
        <Text variant="bodySmall">
          This grants access to the entire workspace after acceptance. Locked notes still need their
          password.
        </Text>
        <InviteSection
          workspace={workspace}
          administration={administration}
          query={query}
          onInviteeQueryChange={setQuery}
          onInvited={close}
        />
      </div>
    </Dialog>
  );
}

function Compare({ itemId, before, after }: { itemId: string; before: number; after: number }) {
  const { getAccessToken } = useAuth();
  const [diff, setDiff] = useState<readonly DiffEntry[] | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const run = async () => {
      const token = await getAccessToken();
      if (!token) throw new Error('Sign in again.');
      const config = { itemId, token, signal: controller.signal };
      const [first, last] = await Promise.all([
        fetchStateAt(config, before),
        fetchStateAt(config, after),
      ]);
      if (!first.ok || !last.ok || !first.value || !last.value)
        throw new Error('Unavailable revision');
      if (controller.signal.aborted) return;
      const left = blockTexts(first.value.document);
      const right = blockTexts(last.value.document);
      if (left.length * right.length > 4000000) throw new Error('Use history for large notes');
      setDiff(diffBlocks(left, right));
    };
    void run().catch(() => {
      if (!controller.signal.aborted) setError(true);
    });
    return () => {
      controller.abort();
    };
  }, [before, after, getAccessToken, itemId]);
  return error ? (
    <Text role="alert">Cannot compare these revisions. Check the document history.</Text>
  ) : diff ? (
    <BlockDiffList entries={diff} />
  ) : (
    <Text role="status">Comparing revisions…</Text>
  );
}
