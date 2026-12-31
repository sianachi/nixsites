import { Button, Dialog, Listbox, Text, useListbox } from '@nix/ui';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type * as Y from 'yjs';

import { announce } from '@nix/web-foundation/a11y/announcer';
import { editIndent, type IndentHistory } from './markdown-indent';
import { useNoteLinkSearch } from './markdown-link-search';
import {
  applyMarkdown,
  insertNoteLink,
  snapshotMarkdown,
  watchRemoteChanges,
  type MarkdownSnapshot,
} from './markdown-mode';
import { findTrigger } from './reference-menu';

/** The highlighter is its own chunk; until it arrives, and whenever it is behind the text, the
 * layer shows the plain text so the two never disagree. */
function useHighlighted(code: string): string | null {
  const [html, setHtml] = useState<{ readonly code: string; readonly html: string } | null>(null);
  useEffect(() => {
    let live = true;
    void import('@nix/site-render/highlight').then((module) => {
      if (live) setHtml({ code, html: module.highlightCode(code, 'markdown') });
    });
    return () => {
      live = false;
    };
  }, [code]);
  return html?.code === code ? html.html : null;
}

// Touch sizing on the textarea must also apply to the highlighted copy behind it.
const TEXT_LAYER =
  'absolute inset-0 m-0 box-border whitespace-pre-wrap break-words p-2 font-mono text-sm leading-5 any-pointer-coarse:text-lg any-pointer-coarse:leading-7 [tab-size:2]';

export interface MarkdownModePanelProps {
  readonly doc: Y.Doc;
  readonly fragment: Y.XmlFragment;
  /** Taken when the person asked for the mode, so the dialog and the textarea agree on the text. */
  readonly snapshot: MarkdownSnapshot;
  readonly onClose: () => void;
}

/**
 * The textarea a note is edited as Markdown in, with the two honesty devices the mode needs: a
 * banner when a colleague changes the note underneath, and a report when the text cannot be read
 * back. Nothing is written until Apply; closing discards the text, and the banner says so.
 *
 * The textarea sits over a highlighted copy of its text (its own text is transparent), so the
 * caret, selection and undo stay the browser's.
 *
 * shortcut: no autocomplete, bracket matching or find; add a code-editor library if people ask.
 */
export function MarkdownModePanel({
  doc,
  fragment,
  snapshot,
  onClose,
}: MarkdownModePanelProps): ReactNode {
  const [text, setText] = useState(snapshot.markdown);
  const [remoteChanged, setRemoteChanged] = useState(false);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hintId = useId();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const layerRef = useRef<HTMLPreElement>(null);
  const tabReleased = useRef(false);
  const indentHistory = useRef<IndentHistory>({ undo: [], redo: [] });
  function changeText(next: string) {
    indentHistory.current = { undo: [], redo: [] };
    setText(next);
  }
  const highlighted = useHighlighted(text);
  // Where the caret is; null while a range is selected, which never opens the picker.
  const [caret, setCaret] = useState<number | null>(0);
  const [dismissed, setDismissed] = useState<number | null>(null);

  // `[[query` before the caret opens the note-link picker; `@` (people) is not offered here.
  const found = caret === null ? null : findTrigger(text.slice(0, caret));
  const itemTrigger = found?.kind === 'item' ? found : null;
  const trigger = itemTrigger !== null && itemTrigger.start !== dismissed ? itemTrigger : null;
  // Escape dismisses one trigger, not the feature: once it is gone, typing `[[` again reopens.
  if (itemTrigger === null && dismissed !== null) setDismissed(null);

  const { options, emptyMessage } = useNoteLinkSearch(trigger?.query ?? null);
  const listbox = useListbox(options, (option) => {
    if (trigger === null || caret === null) return;
    const next = insertNoteLink(text, caret, trigger.start, {
      id: option.id,
      title: option.label,
    });
    changeText(next.text);
    setCaret(next.caret);
    requestAnimationFrame(() => {
      textareaRef.current?.setSelectionRange(next.caret, next.caret);
    });
  });

  useEffect(
    () =>
      watchRemoteChanges(fragment, () => {
        setRemoteChanged(true);
      }),
    [fragment],
  );

  function apply(): void {
    const outcome = applyMarkdown(doc, fragment, text, snapshot.markdown);
    if (outcome.kind === 'invalid') {
      setError(outcome.reason);
      return;
    }
    announce(outcome.kind === 'applied' ? 'Markdown applied to the note.' : 'No changes to apply.');
    onClose();
  }

  function submit(): void {
    if (remoteChanged && text !== snapshot.markdown) setConfirmOverwrite(true);
    else apply();
  }

  return (
    <section aria-label="Markdown editing" className="flex min-h-0 flex-1 flex-col gap-3">
      {remoteChanged ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-divider bg-surface px-3 py-2"
        >
          <Text variant="note">
            Someone changed this note while you were editing its Markdown. Applying will replace
            their change with your text.
          </Text>
          <Button
            variant="secondary"
            onClick={() => {
              changeText(snapshotMarkdown(fragment).markdown);
              setRemoteChanged(false);
            }}
          >
            Reload their text
          </Button>
        </div>
      ) : null}
      <Text as="p" id={hintId} variant="caption" tone="muted">
        Nothing is saved until you apply. Closing without applying discards this text. Tab indents;
        press Escape then Tab to leave the text. Ctrl or Command with Enter applies.
      </Text>
      <div className="flex min-h-0 flex-1 flex-col gap-1">
        <div className="relative min-h-96 flex-1 rounded-sm border border-divider bg-surface focus-within:border-foreground">
          <pre ref={layerRef} aria-hidden className={`${TEXT_LAYER} overflow-hidden`}>
            {highlighted === null ? (
              text
            ) : (
              <code dangerouslySetInnerHTML={{ __html: highlighted }} />
            )}
            {'\n'}
          </pre>
          <textarea
            ref={textareaRef}
            aria-label="Note as Markdown"
            aria-describedby={hintId}
            aria-controls={trigger === null ? undefined : listbox.id}
            aria-activedescendant={trigger === null ? undefined : listbox.activeOptionId}
            value={text}
            spellCheck={false}
            className={`${TEXT_LAYER} resize-none overflow-auto bg-transparent text-transparent caret-foreground outline-none selection:bg-accent/30`}
            onScroll={(event) => {
              if (layerRef.current) layerRef.current.scrollTop = event.currentTarget.scrollTop;
            }}
            onChange={(event) => {
              changeText(event.currentTarget.value);
              setCaret(event.currentTarget.selectionStart);
              setError(null);
            }}
            onSelect={(event) => {
              const { selectionStart, selectionEnd } = event.currentTarget;
              // A range selection is not a caret, so it never opens the picker.
              setCaret(selectionStart === selectionEnd ? selectionStart : null);
            }}
            onBlur={() => {
              if (trigger !== null) setDismissed(trigger.start);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              const key = event.key.toLowerCase();
              const mod = (event.metaKey || event.ctrlKey) && !event.altKey;
              const history = indentHistory.current;
              const applyIndent = (action: 'indent' | 'undo' | 'redo') => {
                const next = editIndent(event.currentTarget, history, action);
                if (next === null) return;
                event.preventDefault();
                // A native edit fires onChange synchronously. Retain only this series of Tab presses.
                indentHistory.current = history;
                setText(next);
                setError(null);
              };
              if (mod && (key === 'z' || (event.ctrlKey && key === 'y'))) {
                applyIndent(event.shiftKey || key === 'y' ? 'redo' : 'undo');
                return;
              }
              if (trigger !== null) {
                // The innermost open layer takes Escape, so it does not also close the dialog behind.
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  setDismissed(trigger.start);
                  return;
                }
                listbox.onKeyDown(event);
                if (event.defaultPrevented) return;
              }
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                event.preventDefault();
                submit();
                return;
              }
              // Escape releases the next Tab so keyboard users can reach Cancel and Apply.
              if (event.key === 'Escape') {
                tabReleased.current = true;
                return;
              }
              const releasing = event.key === 'Tab' && tabReleased.current;
              tabReleased.current = false;
              // Tab indents inside the text, the way a Markdown editor is expected to behave.
              if (event.key === 'Tab' && !event.shiftKey && !mod && !event.altKey && !releasing) {
                applyIndent('indent');
              }
            }}
          />
        </div>
        {trigger === null ? null : (
          // shortcut: the list sits under the textarea, not at the caret (textareas have no caret rect); upgrade if users find it far from the cursor
          <div className="flex max-h-64 shrink-0 flex-col overflow-y-auto rounded-md border border-divider bg-background">
            <Listbox
              label="Items to link to"
              options={options}
              controller={listbox}
              emptyMessage={emptyMessage}
            />
          </div>
        )}
      </div>
      {error === null ? null : (
        <Text as="p" variant="note" role="alert">
          {error}
        </Text>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={submit}>Apply Markdown</Button>
      </div>
      {confirmOverwrite ? (
        <Dialog
          open
          title="Replace their change?"
          onClose={() => {
            setConfirmOverwrite(false);
          }}
          actions={
            <>
              <Button
                variant="ghost"
                onClick={() => {
                  setConfirmOverwrite(false);
                }}
              >
                Keep editing
              </Button>
              <Button
                onClick={() => {
                  setConfirmOverwrite(false);
                  apply();
                }}
              >
                Replace and apply
              </Button>
            </>
          }
        >
          <Text as="p">
            Your Markdown will replace the note as it is now, including what someone else changed
            while you were editing. They can undo their own edits; you can undo this one.
          </Text>
        </Dialog>
      ) : null}
    </section>
  );
}

/** The dialog shown before entering when Markdown cannot carry everything in the note. */
export function MarkdownLossesDialog({
  snapshot,
  onContinue,
  onCancel,
}: {
  readonly snapshot: MarkdownSnapshot;
  readonly onContinue: () => void;
  readonly onCancel: () => void;
}): ReactNode {
  return (
    <Dialog
      open
      title="Some formatting will not survive"
      onClose={onCancel}
      actions={
        <>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button onClick={onContinue}>Continue anyway</Button>
        </>
      }
    >
      <Text as="p">
        Markdown cannot carry everything in this note. If you apply the Markdown afterwards, the
        following is dropped or simplified. Cancel keeps the note exactly as it is.
      </Text>
      <ul className="list-disc pl-5">
        {snapshot.losses.map((loss) => (
          <li key={loss.kind}>
            <Text as="span" variant="bodySmall">
              {loss.detail}
            </Text>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
