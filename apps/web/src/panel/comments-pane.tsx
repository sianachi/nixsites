import { useCollaboration } from '../collaboration/use-collaboration';
import type { CommentThread } from '@nix/api-client';
import { Button, Text } from '@nix/ui';
import { useEffect, useState, type ReactNode } from 'react';

import { patchComments, useItemComments } from '@nix/web-editor/editor/comment-anchors';
import { useCommentFeed } from '@nix/web-editor/editor/use-comment-sync';
import { useCurrentPrincipal } from '@nix/web-platform/session/use-current-principal';
import { formatRelativeTime } from '@nix/web-foundation/lib/date-format';
import type { CommentsEditorHandle } from '@nix/web-editor/editor/comment-anchors';
import type { SuggestionEntry } from '@nix/web-editor/editor/suggesting';
import { ERRORS, Composer, ThreadCard, useCommentWrites } from './comment-thread-card';

/**
 * An overview of the comments on the open note: its threads, a box for page-level comments, and the
 * suggestions made in suggestion mode. Comments and suggestions are read and decided at the text
 * (see `inline-comment-card.tsx`); choosing one here scrolls to its text and opens its card there.
 *
 * The pane and editor share one comment feed through `useCommentFeed`. The pane can load threads
 * on its own when a note shows a view or is locked. In that case, anchored threads appear by their
 * quote. Suggestions and the editor handle come from a mounted editor. When access is denied, the
 * pane shows Core's explanation.
 */

const KIND_LABELS: Readonly<Record<SuggestionEntry['kind'], string>> = {
  insert: 'Insertion',
  delete: 'Deletion',
  format: 'Formatting',
  block: 'Block change',
};

export function EnableDiscussionTool({
  onTurnOn,
  feature = 'comments',
}: {
  readonly feature?: 'comments' | 'suggestions';
  readonly onTurnOn: () => Promise<string | null>;
}): ReactNode {
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const enable = async () => {
    setSaving(true);
    try {
      setProblem(await onTurnOn());
    } catch {
      setProblem('Could not save the setting. Try again.');
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="flex flex-col items-start gap-3">
      <Text variant="note" tone="muted">
        {feature === 'comments'
          ? 'Comments are off for this item.'
          : 'Let editors propose changes for review in this note.'}
      </Text>
      <Button variant="secondary" disabled={saving} onClick={() => void enable()}>
        {saving ? 'Saving…' : feature === 'comments' ? 'Turn on comments' : 'Allow suggestions'}
      </Button>
      {problem === null ? null : (
        <Text variant="note" role="alert">
          {problem}
        </Text>
      )}
    </div>
  );
}

export function CommentsPane({
  itemId,
  conversation = false,
  focusThreadId = null,
  onReturnToNote,
}: {
  readonly itemId: string;
  readonly conversation?: boolean;
  readonly focusThreadId?: string | null;
  readonly onReturnToNote?: (jump: () => void) => void;
}): ReactNode {
  useCommentFeed(itemId);
  const state = useItemComments(itemId);
  const workflow = useCollaboration(itemId, state.revision);
  const { principal } = useCurrentPrincipal();
  const [resolvedVisibility, setResolvedVisibility] = useState<boolean | null>(null);
  const { problem, act, addThread } = useCommentWrites(itemId);

  const open = state.threads.filter((thread) => thread.resolvedAt === null);
  const resolved = state.threads.filter((thread) => thread.resolvedAt !== null);
  const focusId = state.threads.find(
    (thread) =>
      thread.id === focusThreadId ||
      thread.comments.some((comment) => comment.id === focusThreadId),
  )?.id;
  const showResolved = resolvedVisibility ?? resolved.some((thread) => thread.id === focusId);
  useEffect(() => {
    if (!state.ready || !state.editor || !focusId) return;
    const editor = state.editor;
    const frame = requestAnimationFrame(() => {
      editor.revealThread?.(focusId);
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [focusId, state.ready, state.editor]);
  const me = principal?.id ?? null;

  // Resolved threads are never in `detached`, so one renderer serves both lists.
  const card = (thread: CommentThread): ReactNode => (
    <ThreadCard
      workflow={workflow.info}
      key={thread.id}
      itemId={itemId}
      thread={thread}
      me={me}
      active={state.activeThreadId === thread.id || focusId === thread.id}
      focusOnMount={focusId === thread.id}
      detached={state.detached.includes(thread.id)}
      canComment={state.canComment === true}
      act={act}
      conversation={conversation}
      canJump={state.editor !== null}
      onReturnToNote={onReturnToNote}
    />
  );
  const composer =
    state.canComment === true ? (
      <Composer
        compact={!conversation}
        label={conversation ? 'Write a comment' : 'New comment'}
        submitLabel={conversation ? 'Post' : 'Comment'}
        onSubmit={(body, mentionIds) => addThread(body, mentionIds, null)}
      />
    ) : null;

  return (
    <div className="flex flex-col gap-4">
      {problem === null ? null : (
        <Text variant="note" role="alert">
          {problem}
        </Text>
      )}

      {workflow.error ? (
        <div role="alert">
          <Text variant="note">{workflow.error}</Text>
          <Button variant="ghost" onClick={workflow.retry}>
            Retry discussion actions
          </Button>
        </div>
      ) : null}
      {conversation && composer ? (
        <div className="border-b border-divider pb-3">{composer}</div>
      ) : null}

      <section aria-label="Comment threads" className="flex flex-col gap-3">
        {state.status === 'error' ? (
          <Text variant="note" tone="muted" role="status">
            {(state.errorCode === null ? null : ERRORS[state.errorCode]) ??
              state.errorDetail ??
              'Comments could not be loaded.'}
          </Text>
        ) : state.status === 'loading' ? (
          <Text variant="note" tone="muted" role="status">
            Loading comments…
          </Text>
        ) : null}

        {conversation ? null : composer}

        {open.length === 0 && state.status === 'ready' ? (
          <Text variant="note" tone="muted">
            {conversation && resolved.length === 0 ? 'No comments yet.' : 'No open comments.'}
          </Text>
        ) : null}
        {conversation && state.status === 'ready' && state.canComment === false ? (
          <Text variant="note" tone="muted">
            {ERRORS['comments.forbidden']}
          </Text>
        ) : null}
        {open.map(card)}

        {resolved.length === 0 ? null : (
          <>
            <Button
              variant="ghost"
              aria-expanded={showResolved}
              onClick={() => {
                setResolvedVisibility(!showResolved);
              }}
            >
              {showResolved ? 'Hide' : 'Show'} resolved ({resolved.length})
            </Button>
            {showResolved ? resolved.map(card) : null}
          </>
        )}
      </section>

      {conversation ? null : (
        <section aria-label="Suggestions" className="flex flex-col gap-2">
          <Text variant="h5" as="h3" className="border-t border-divider pt-3">
            Suggestions
          </Text>
          {state.suggestions.length === 0 ? (
            <Text variant="note" tone="muted">
              No suggestions.
              {state.editor?.editable === true
                ? ' Turn on suggestion mode in the toolbar to propose edits.'
                : ''}
            </Text>
          ) : (
            state.suggestions.map((suggestion) => (
              <SuggestionRow
                key={suggestion.id}
                itemId={itemId}
                suggestion={suggestion}
                editor={state.editor}
                onReturnToNote={onReturnToNote}
              />
            ))
          )}
        </section>
      )}
    </div>
  );
}

function SuggestionRow({
  itemId,
  suggestion,
  editor,
  onReturnToNote,
}: {
  readonly itemId: string;
  readonly suggestion: SuggestionEntry;
  readonly editor: CommentsEditorHandle | null;
  readonly onReturnToNote: ((jump: () => void) => void) | undefined;
}): ReactNode {
  const [conflict, setConflict] = useState(false);
  return (
    <div className="flex flex-col gap-2 rounded-card bg-background p-3 wrap-anywhere">
      <Text variant="caption" tone="muted">
        {KIND_LABELS[suggestion.kind]}
        {suggestion.createdAt === ''
          ? ''
          : `, ${formatRelativeTime(new Date(suggestion.createdAt))}`}
      </Text>
      {conflict ? (
        <Text role="alert" variant="note">
          The blocks changed. Review the current layout before rejecting.
        </Text>
      ) : null}
      <Text variant="bodySmall">{suggestion.excerpt || 'No text'}</Text>
      {editor === null ? null : (
        <div className="flex flex-wrap gap-1">
          <Button
            variant="ghost"
            onClick={() => {
              const show = () => {
                editor.jumpTo(suggestion.from);
                patchComments(itemId, { card: { kind: 'suggestions', ids: [suggestion.id] } });
              };
              if (onReturnToNote) onReturnToNote(show);
              else show();
            }}
          >
            Jump
          </Button>
          {editor.editable ? (
            <>
              <Button
                variant="secondary"
                onClick={() => {
                  editor.accept(suggestion.id);
                }}
              >
                Accept
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setConflict(!editor.reject(suggestion.id));
                }}
              >
                Reject
              </Button>
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}
