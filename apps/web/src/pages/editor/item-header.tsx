import { Button, Icon, Text, focusRing, useFlash, useUndo } from '@nix/ui';
import { Pencil } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { noteColumn } from '@nix/web-foundation/layout/regions';
import { useNarrowViewport } from '@nix/web-foundation/layout/viewport';
import { undoTreeChange } from '../../items/undo-tree-change';
import type { ShellContext } from '../../shell/shell-context';
import { useZenActive } from '@nix/web-foundation/lib/zen-mode';

interface ItemHeaderProps {
  readonly reading: boolean;
  readonly titleInBody?: boolean;
  readonly trailing: ReactNode;
  readonly tree: ShellContext['tree'];
  readonly itemId: string;
  readonly title: string;
  readonly bodyKind: string;
  readonly onNavigate: (itemId: string) => void;

  /** The AI title control and its hint (`useTitleAi`); absent where there is none to offer. */
  readonly titleAi?: { readonly control: ReactNode; readonly hint: ReactNode } | undefined;

  /** Editing the title is a commitment to this document. */
  readonly onCommit: () => void;
}

export function ItemHeader({
  tree,
  itemId,
  title,
  bodyKind,
  onNavigate,
  onCommit,
  reading,
  titleInBody = false,
  titleAi,
  trailing,
}: ItemHeaderProps): ReactNode {
  const narrow = useNarrowViewport();
  const zen = useZenActive();
  const trail = tree.breadcrumbs(itemId);
  const parent = trail.at(-2);
  // Keyed on the item by its caller, so the draft is rebuilt rather than carried. A title held in
  // state and not reset is the classic mirrored-prop bug: navigating from one note to another would
  // leave the previous note's name in the field, and the next blur would save it onto the new one.
  const [draft, setDraft] = useState(title);
  const [serverTitle, setServerTitle] = useState(title);
  const [editingTitle, setEditingTitle] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const cancelled = useRef(false);
  const [needsTitle, setNeedsTitle] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [savingTitle, setSavingTitle] = useState(false);
  const renameButton = useRef<HTMLButtonElement>(null);
  const undo = useUndo();
  const flash = useFlash(title);

  if (serverTitle !== title) {
    setServerTitle(title);
    if ((!editingTitle && !savingTitle && renameError === null) || draft === serverTitle)
      setDraft(title);
  }

  async function commitTitle(): Promise<void> {
    if (savingTitle) return;
    if (cancelled.current) {
      cancelled.current = false;
      setRenaming(false);
      setRenameError(null);
      setNeedsTitle(false);
      return;
    }
    const next = draft.trim();
    if (!next) {
      // An empty name would leave the item unfindable: keep the old one and say why.
      setDraft(title);
      setNeedsTitle(true);
      return;
    }
    setRenameError(null);
    if (next === title) {
      setDraft(title);
      setRenaming(false);
      return;
    }
    setSavingTitle(true);
    const result = await tree.rename(itemId, next);
    setSavingTitle(false);
    if (result.refusal !== null) {
      setRenameError(result.refusal);
      if (document.activeElement === document.body) titleRef.current?.focus();
      return;
    }
    setDraft(next);
    setRenaming(false);
    undo.push(`Renamed "${title}" to "${next}"`, () => undoTreeChange(tree.rename(itemId, title)));
  }

  // A freshly created item arrives called "Untitled note" and the next thing anybody does is name
  // it. Selecting the placeholder means that is one keystroke rather than a click, a select-all and
  // a keystroke - and because the text is selected rather than cleared, somebody who came here to
  // read instead of rename loses nothing by clicking away.
  useEffect(() => {
    if (title.startsWith('Untitled')) {
      titleRef.current?.focus();
      titleRef.current?.select();
    }
  }, [itemId, title]);
  useEffect(() => {
    if (renaming) {
      titleRef.current?.focus();
      titleRef.current?.select();
    }
  }, [renaming]);

  return (
    <header className={`min-w-0 flex-1 px-3 py-2 sm:px-5 sm:py-3 ${zen ? 'pr-16 sm:pr-16' : ''}`}>
      <div className={reading ? noteColumn : undefined}>
        {narrow && !zen ? (
          <div className="flex items-center gap-2">
            {/* No Back button: browser history here can lead back out to the sign-in redirect.
              Going up is the parent's own button, which always stays inside the workspace. */}
            {parent ? (
              <Button
                variant="ghost"
                className="min-w-0"
                onClick={() => {
                  onNavigate(parent.id);
                }}
              >
                <Text as="span" variant="caption" className="truncate">
                  {parent.title || 'Untitled'}
                </Text>
              </Button>
            ) : null}
          </div>
        ) : null}
        {!narrow && !zen && trail.length > 1 ? (
          <nav
            aria-label="Breadcrumb"
            className="mb-1 hidden flex-wrap items-center text-xs sm:flex"
          >
            {trail.slice(0, -1).map((ancestor) => (
              <span key={ancestor.id} className="flex items-center">
                {/* Navigable, not decorative. A trail that shows where you are and cannot take you
                  there is a label pretending to be a control, and everybody tries to click it. */}
                <button
                  type="button"
                  onClick={() => {
                    onNavigate(ancestor.id);
                  }}
                  className={`text-muted underline-offset-2 hover:text-foreground hover:underline ${focusRing}`}
                >
                  {ancestor.title || 'Untitled'}
                </button>
                <span aria-hidden="true" className="px-1 text-muted">
                  /
                </span>
              </span>
            ))}
          </nav>
        ) : null}

        <div className="group/title flex items-center gap-2">
          <div className="flex min-w-0 flex-1 flex-col" {...flash}>
            {titleInBody && !renaming && !needsTitle ? (
              <Button
                ref={renameButton}
                variant="icon"
                className="self-start"
                aria-label="Rename note"
                title="Rename note"
                onClick={() => {
                  setRenaming(true);
                }}
              >
                <Icon icon={Pencil} size="sm" />
              </Button>
            ) : (
              <input
                ref={titleRef}
                aria-label={`${bodyKind === 'canvas' ? 'Canvas' : bodyKind === 'spreadsheet' ? 'Spreadsheet' : 'Note'} title`}
                value={draft}
                readOnly={savingTitle}
                aria-busy={savingTitle}
                aria-invalid={renameError !== null || needsTitle}
                placeholder="Untitled"
                title="Rename"
                onFocus={() => {
                  setEditingTitle(true);
                }}
                onChange={(event) => {
                  setDraft(event.target.value);
                  setRenameError(null);
                  setNeedsTitle(false);
                  onCommit();
                }}
                onKeyDown={(event) => {
                  if (savingTitle) return;
                  if (event.key === 'Enter') {
                    event.currentTarget.blur();
                  } else if (event.key === 'Escape') {
                    event.stopPropagation();
                    cancelled.current = true;
                    setDraft(title);
                    event.currentTarget.blur();
                    if (titleInBody) requestAnimationFrame(() => renameButton.current?.focus());
                  }
                }}
                // On blur rather than on every keystroke: a rename is a write to the item row, and one
                // per character would be a request per character.
                onBlur={() => {
                  void commitTitle();
                  setEditingTitle(false);
                }}
                // No `outline-none` beside the ring. In Tailwind v4 that utility sets `--tw-outline-style:
                // none` on the element, and `focus-visible:outline-2` resolves its style through the same
                // variable - so the two together left the field that renames an item with no visible focus
                // at all. `focusRing` replaces the UA outline rather than removing it, which is the whole
                // point of the primitive.
                className={`min-h-(--control-sm) min-w-0 flex-1 bg-transparent font-heading text-lg font-semibold leading-snug sm:text-xl ${focusRing}`}
              />
            )}
            {renameError ? (
              <Text as="span" role="alert" variant="caption" className="text-danger">
                {renameError}
              </Text>
            ) : null}
            {needsTitle ? (
              <span role="status">
                <Text as="span" variant="caption" className="text-danger">
                  A note needs a title
                </Text>
              </span>
            ) : null}
            {titleAi?.hint}
          </div>
          {titleAi?.control}
          {trailing}
        </div>
      </div>
    </header>
  );
}
