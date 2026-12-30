import { agentRecords } from '@nix/api-client';
import { Button, Checkbox, Dialog, Icon, Text, useUndo } from '@nix/ui';
import { Sparkles } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';

import type { ContainerData } from '@nix/web-collections/core/use-container';
import { useOptionalItemCommands } from '@nix/web-collections/items/item-commands-context';
import {
  BULK_CLEANUP_INSTRUCTION,
  askInline,
  numberTitles,
  parseNumberedTitles,
  suggestionFailure,
  useOnline,
} from '@nix/web-editor/editor/inline-ai/inline-suggestion';
import { useInlineAiAvailable } from '@nix/web-editor/editor/inline-ai/use-inline-ai-available';
import { useNarrowViewport } from '@nix/web-foundation/layout/viewport';
import { publishNotice } from '@nix/web-foundation/lib/notices';
import { useApiClient, useOptionalApiClient } from '@nix/web-platform/api/api-client-provider';
import { useOptionalWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';

/** The most titles one clean-up looks at; the batch endpoint takes up to 100 rows. */
const MAX_ROWS = 100;

interface Change {
  readonly id: string;
  readonly from: string;
  readonly to: string;
}

interface Review {
  readonly changes: readonly Change[];
  /** How many titles were sent, of how many the action could have acted on. */
  readonly checked: number;
  readonly eligible: number;
}

/**
 * "Clean up titles" for whatever a view shows: the selected rows when there are any, otherwise the
 * rows on screen, up to 100. One request returns every title tidied; the person reviews the
 * changes and presses one button, and one Undo puts every title back. Nothing is renamed before
 * that press.
 *
 * One quiet control for the view's tools row (`ContainerView` places it there), so it adds no row
 * of its own: an icon whose label shows on keyboard focus, and a labelled button on a phone,
 * where there is no hover to explain an icon.
 *
 * Absent when inline AI is unavailable, the browser is offline, or there is nothing to act on.
 */
export function CleanUpTitles(props: CleanUpTitlesProps): ReactNode {
  // A view drawn without Core behind it (a story, a preview) has no clean-up to offer.
  const client = useOptionalApiClient();
  const commands = useOptionalItemCommands();
  const workspace = useOptionalWorkspace();
  if (client === null || commands === null || workspace === null) return null;
  return <CleanUp {...props} commands={commands} workspaceId={workspace.workspaceId} />;
}

interface CleanUpTitlesProps {
  readonly container: ContainerData;
  readonly shown: readonly string[];
  readonly selected: ReadonlySet<string>;
}

function CleanUp({
  container,
  shown,
  selected,
  commands,
  workspaceId,
}: CleanUpTitlesProps & {
  readonly commands: NonNullable<ReturnType<typeof useOptionalItemCommands>>;
  readonly workspaceId: string;
}): ReactNode {
  const client = useApiClient();
  const undo = useUndo();
  const available = useInlineAiAvailable();
  const online = useOnline();
  const narrow = useNarrowViewport();
  const [working, setWorking] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [applying, setApplying] = useState(false);
  const abort = useRef<AbortController | null>(null);

  const containerId = container.itemId;
  // shortcut: a workspace root has no parent for the batch endpoint to name, so it gets no
  // clean-up; upgrade by renaming one by one through the tree if roots are asked for.
  if (
    !available ||
    !online ||
    containerId === null ||
    container.locked ||
    container.status !== 'ready'
  )
    return null;

  const byId = new Map(container.children.map((child) => [child.id, child]));
  const acted =
    selected.size > 0
      ? container.children.filter((child) => selected.has(child.id))
      : shown.flatMap((id) => byId.get(id) ?? []);
  // Messages, chats and a linked calendar's items cannot be renamed here, and the title of an
  // item withheld from pets is never sent to a model.
  const renameable = acted.filter(
    (row) =>
      row.type !== 'message' &&
      row.type !== 'chat' &&
      row.managedBy == null &&
      row.settings?.withholdFromPets !== true,
  );
  if (renameable.length === 0) return null;
  const skipped = acted.length - renameable.length;

  const reload = (): Promise<unknown> => Promise.all([commands.tree.reload(), container.reload()]);

  async function start(): Promise<void> {
    const rows = renameable.slice(0, MAX_ROWS);
    const sent = numberTitles(rows.map((row) => row.title));
    const checkedRows = rows.slice(0, sent.count);
    const controller = new AbortController();
    abort.current = controller;
    setWorking(true);
    try {
      const answer = await askInline(
        client,
        {
          workspaceId,
          itemId: container.itemId ?? '',
          instruction: BULK_CLEANUP_INSTRUCTION,
          material: sent.text,
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      const changed = parseNumberedTitles(
        answer,
        checkedRows.map((row) => row.title),
      );
      const changes = [...changed].flatMap(([index, to]) => {
        const row = checkedRows[index];
        return row === undefined ? [] : [{ id: row.id, from: row.title, to }];
      });
      const outcome = { checked: checkedRows.length, eligible: renameable.length };
      if (changes.length === 0) {
        publishNotice({
          key: 'clean-up-titles',
          message: `${limitNote(outcome, skipped)}The titles already look fine.`,
        });
      } else {
        setTicked(new Set(changes.map((change) => change.id)));
        setReview({ changes, ...outcome });
      }
    } catch (cause) {
      if (!controller.signal.aborted)
        publishNotice({ key: 'clean-up-titles', message: suggestionFailure(cause) });
    } finally {
      if (abort.current === controller) abort.current = null;
      setWorking(false);
    }
  }

  async function renameAll(
    pairs: readonly { readonly id: string; readonly title: string }[],
  ): Promise<readonly { readonly id: string; readonly refusal: string | null }[]> {
    const result = await client.execute(
      agentRecords.batchRecords(
        workspaceId,
        pairs.map((pair) => ({ parentId: containerId ?? '', itemId: pair.id, title: pair.title })),
      ),
    );
    await reload();
    return pairs.map((pair, index) => {
      const row = result.rows.find((candidate) => candidate.index === index);
      return {
        id: pair.id,
        refusal: row?.status === 'error' ? (row.error?.message ?? 'It was refused.') : null,
      };
    });
  }

  async function apply(current: Review): Promise<void> {
    const ticks = current.changes.filter((change) => ticked.has(change.id));
    // A title somebody changed while the review was open is theirs: it is left alone and said.
    const chosen = ticks.filter((change) => byId.get(change.id)?.title === change.from);
    const moved = ticks.length - chosen.length;
    if (chosen.length === 0) {
      setReview(null);
      if (moved > 0) publishNotice({ key: 'clean-up-titles', message: movedNote(moved) });
      return;
    }
    setApplying(true);
    try {
      const outcome = await renameAll(
        chosen.map((change) => ({ id: change.id, title: change.to })),
      );
      const done = chosen.filter((change) =>
        outcome.some((entry) => entry.id === change.id && entry.refusal === null),
      );
      const refused = outcome.filter((entry) => entry.refusal !== null);
      setReview(null);
      if (done.length > 0) {
        undo.push(
          `Renamed ${String(done.length)} ${done.length === 1 ? 'title' : 'titles'}`,
          async () => {
            await renameAll(done.map((change) => ({ id: change.id, title: change.from })));
          },
        );
      }
      if (refused.length > 0 || moved > 0) {
        publishNotice({
          key: 'clean-up-titles',
          message: [
            refused.length === 0
              ? ''
              : `${String(refused.length)} ${refused.length === 1 ? 'title was' : 'titles were'} not renamed: ${refused[0]?.refusal ?? ''}`,
            moved === 0 ? '' : movedNote(moved),
          ]
            .filter(Boolean)
            .join(' '),
        });
      }
    } catch {
      publishNotice({
        key: 'clean-up-titles',
        message: 'The titles could not be renamed. Check your connection and try again.',
      });
    } finally {
      setApplying(false);
    }
  }

  const scope = selected.size > 0 ? 'selected' : 'shown';
  return (
    <>
      {working ? (
        <span className="flex items-center gap-2" role="status">
          <Text as="span" variant="caption" tone="muted">
            Checking titles…
          </Text>
          <Button
            variant="ghost"
            onClick={() => {
              abort.current?.abort();
              setWorking(false);
            }}
          >
            Cancel
          </Button>
        </span>
      ) : (
        <Button
          variant={narrow ? 'secondary' : 'icon'}
          aria-label="Clean up titles"
          title={`Clean up the ${scope} titles`}
          className={
            narrow ? 'min-h-(--control-lg) shrink-0 gap-1.5 px-2' : 'group/tidy w-auto gap-1 px-2'
          }
          onClick={() => {
            void start();
          }}
        >
          <Icon icon={Sparkles} size="sm" />
          {narrow ? (
            'Clean up titles'
          ) : (
            <Text
              as="span"
              variant="caption"
              className="sr-only group-focus-visible/tidy:not-sr-only"
            >
              Clean up titles
            </Text>
          )}
        </Button>
      )}
      {review === null ? null : (
        <Dialog
          open
          title="Clean up titles"
          onClose={() => {
            if (!applying) setReview(null);
          }}
          actions={
            <>
              <Button
                variant="ghost"
                disabled={applying}
                onClick={() => {
                  setReview(null);
                }}
              >
                Cancel
              </Button>
              <Button
                disabled={applying || ticked.size === 0}
                onClick={() => {
                  void apply(review);
                }}
              >
                {applying
                  ? 'Renaming…'
                  : `Rename ${String(ticked.size)} ${ticked.size === 1 ? 'item' : 'items'}`}
              </Button>
            </>
          }
        >
          <Text variant="note" tone="muted">
            {`${limitNote(review, skipped)}Nothing is renamed until you press Rename.`}
          </Text>
          <ul className="flex flex-col gap-1">
            {review.changes.map((change) => (
              <li key={change.id}>
                <Checkbox
                  checked={ticked.has(change.id)}
                  label={`${change.from || 'Untitled'} → ${change.to}`}
                  onChange={(event) => {
                    const on = event.currentTarget.checked;
                    setTicked((previous) => {
                      const next = new Set(previous);
                      if (on) next.add(change.id);
                      else next.delete(change.id);
                      return next;
                    });
                  }}
                />
              </li>
            ))}
          </ul>
        </Dialog>
      )}
    </>
  );
}

function movedNote(moved: number): string {
  return `${String(moved)} ${moved === 1 ? 'title was' : 'titles were'} left alone because ${moved === 1 ? 'it' : 'they'} changed while you were reviewing.`;
}

/** What was and was not looked at, as a sentence that ends with a space, or nothing. */
function limitNote(
  { checked, eligible }: { readonly checked: number; readonly eligible: number },
  skipped: number,
): string {
  return [
    checked < eligible
      ? `Checked the first ${String(checked)} of ${String(eligible)} titles. `
      : '',
    skipped > 0
      ? `${String(skipped)} ${skipped === 1 ? 'item was' : 'items were'} skipped: ${skipped === 1 ? 'it' : 'they'} cannot be renamed here or ${skipped === 1 ? 'is' : 'are'} withheld from companions. `
      : '',
  ].join('');
}
