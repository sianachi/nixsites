import { TEXT_ALIGNMENTS, type TextColor } from '@nix/editor-schema';
import { Button, Popover, Text, chromeSurface } from '@nix/ui';
import type { ItemInsertKind } from './item-insert-dialog';
import { TableSizePicker } from './table-size-picker';
import { WritingDock } from './mobile-toolbar-preference';
import type { WritingMode } from './writing-mode';
import { suggestionIdsAt } from './suggesting';
import { Icon } from '@nix/ui';
import { useEditorState, type Editor } from '@tiptap/react';
import {
  AlignLeft,
  AlignCenter,
  AlignRight,
  AlignJustify,
  ArrowDown,
  Baseline,
  ArrowUp,
  Bold,
  ChevronDown,
  CaseSensitive,
  Ellipsis,
  Plus,
  Code,
  Columns2,
  Columns3,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  Highlighter,
  Image as ImageIcon,
  Italic,
  Link as LinkIcon,
  List,
  ListChecks,
  ListOrdered,
  MessageSquarePlus,
  Maximize2,
  Minimize2,
  Minus,
  Pilcrow,
  Quote,
  Redo2,
  RotateCcw,
  Rows3,
  Sparkles,
  SquareCode,
  Strikethrough,
  Subscript,
  Superscript,
  Table as TableIcon,
  Trash2,
  Underline,
  Undo2,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import {
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { announce } from '@nix/web-foundation/a11y/announcer';
import { ZenPresentationContext } from '@nix/web-foundation/layout/zen-presentation';

/**
 * The formatting toolbar.
 *
 * **Every control here is a shortcut somebody does not know yet.** The keyboard is the primary
 * interface for all of it - the marks have the shortcuts everybody already has in their fingers,
 * and the blocks have input rules, so `# ` makes a heading and `- ` makes a list. The toolbar
 * exists so none of that has to be discovered before the editor is usable.
 *
 * Grouped by what a control does to the document rather than by how often it is used: turn this
 * block into another kind, make this run of text look different, put something new here. A flat
 * row of twenty buttons is a row nobody reads.
 *
 * **The table group appears only inside a table.** Row and column operations are meaningless
 * anywhere else, and a permanent row of controls that do nothing most of the time teaches people
 * to stop looking at the toolbar.
 */

interface Control {
  readonly id: string;
  readonly label: string;
  readonly icon: LucideIcon;
  readonly run: () => void;
  /** Whether the control describes the selection right now. Omitted for inserts, which have no state. */
  readonly active?: boolean;
  /** Whether the command can run at all here. */
  readonly enabled?: boolean;
  /** The keys that do the same thing, shown in the tooltip. A control nobody can find is a control nobody uses. */
  readonly shortcut?: string;
  /** The platform-resolved form of `shortcut`, for assistive technology. */
  readonly ariaShortcut?: string;
}

// ProseMirror resolves `Mod` from this exact platform signal. Keeping the display tied to the same
// test prevents the toolbar from advertising Command while the keymap is listening for Control.
const navigatorPlatform: unknown =
  typeof navigator === 'undefined' ? undefined : Reflect.get(navigator, 'platform');
const applePlatform =
  typeof navigatorPlatform === 'string' && /Mac|iP(hone|[oa]d)/.test(navigatorPlatform);
/** Heading levels 4-6 (schema version 8), offered after the three the toolbar always had. */
const DEEP_HEADINGS = [
  { level: 4, icon: Heading4 },
  { level: 5, icon: Heading5 },
  { level: 6, icon: Heading6 },
] as const;

/** The marks shown on the bar itself, on desktop and in the phone's compact bar alike. */
const PRIMARY_MARKS: readonly string[] = ['bold', 'italic', 'underline', 'link'];

const ariaModifier = applePlatform ? 'Meta' : 'Control';
const visibleModifier = applePlatform ? 'Command' : 'Ctrl';

export interface ToolbarProps {
  readonly editor: Editor;
  readonly compact?: boolean | undefined;
  readonly noteStats?: ReactNode;
  readonly writingMode?: WritingMode;
  readonly writingModeControl?: (closeTools?: () => void) => ReactNode;
  readonly textWidthControl?: ReactNode;

  /** Opens the editor-owned image form without making this toolbar own modal state. */
  readonly onInsertImage: () => void;
  readonly onInsertItem?: (kind: ItemInsertKind) => void;
  readonly onPageBreak?: () => void;
  /** Runs an edit as its own step in the note's history. */
  readonly runSeparateEdit?: (edit: () => void) => void;

  /** Opens the editor-owned link form for the current selection. */
  readonly onInsertLink: () => void;

  /**
   * The document's own history.
   *
   * Passed in rather than reached for, because this is a CRDT and its undo is not the editor's:
   * ProseMirror's default history would revert whichever edit came last, including a colleague's.
   * Keeping that knowledge outside the toolbar is what stops the wrong one being wired here later.
   */
  readonly canUndo?: boolean;
  readonly canRedo?: boolean;
  readonly onUndo: () => void;
  readonly onRedo: () => void;

  /** Opens the comment card at the selection (or for the whole note); absent where comments are off. */
  readonly onComment?: (() => void) | undefined;
  /** Opens the writing assistance on the selection; absent where it is not on offer. */
  readonly onInlineAi?: (() => void) | undefined;
}

/** The schema's two colour axes, named by role so a stored document stays legible on both grounds. */
const COLOURS: readonly {
  readonly axis: 'text' | 'background';
  readonly color: TextColor;
  readonly label: string;
}[] = [
  { axis: 'text', color: 'default', label: 'Default colour' },
  { axis: 'text', color: 'accent', label: 'Accent colour' },
  { axis: 'text', color: 'muted', label: 'Muted colour' },
  { axis: 'background', color: 'default', label: 'No highlight' },
  { axis: 'background', color: 'accent', label: 'Accent highlight' },
  { axis: 'background', color: 'muted', label: 'Muted highlight' },
];

/** The toolbar's own controls, in order: not the ones inside an open popover panel. */
function toolbarItems(toolbar: HTMLElement): HTMLElement[] {
  return [...toolbar.querySelectorAll<HTMLElement>('button, select, input')].filter((element) => {
    const panel = element.closest('[role="dialog"]');
    return (panel === null || !toolbar.contains(panel)) && !element.matches(':disabled');
  });
}

/** Makes `index` the toolbar's one Tab stop. */
function setTabStop(items: readonly HTMLElement[], index: number): void {
  items.forEach((item, at) => {
    item.tabIndex = at === index ? 0 : -1;
  });
}

/**
 * APG toolbar keys: one Tab stop for the whole row (the control last used), and arrows, Home and
 * End move between controls. Controls come and go with the selection, so the stop is re-placed
 * after every render.
 */
function useRovingToolbar(): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current === null) return;
    const items = toolbarItems(ref.current);
    setTabStop(
      items,
      Math.max(
        0,
        items.findIndex((item) => item.getAttribute('tabindex') === '0'),
      ),
    );
  });
  return ref;
}

function onRovingFocus(event: FocusEvent<HTMLDivElement>): void {
  const items = toolbarItems(event.currentTarget);
  const index = items.indexOf(event.target);
  if (index >= 0) setTabStop(items, index);
}

function onRovingKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
  if (!(event.target instanceof HTMLButtonElement)) return;
  const items = toolbarItems(event.currentTarget);
  const index = items.indexOf(event.target);
  if (index < 0) return;
  const vertical = event.currentTarget.getAttribute('aria-orientation') === 'vertical';
  const next =
    event.key === (vertical ? 'ArrowDown' : 'ArrowRight')
      ? (index + 1) % items.length
      : event.key === (vertical ? 'ArrowUp' : 'ArrowLeft')
        ? (index - 1 + items.length) % items.length
        : event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? items.length - 1
            : null;
  if (next === null) return;
  event.preventDefault();
  items[next]?.focus();
}

export function EditorToolbar({
  editor,
  compact: mobile = false,
  noteStats,
  writingMode = 'prose',
  writingModeControl,
  textWidthControl,
  onInsertImage,
  onInsertItem,
  onPageBreak,
  runSeparateEdit = (edit) => {
    edit();
  },
  onInsertLink,
  canUndo = true,
  canRedo = true,
  onUndo,
  onRedo,
  onComment,
  onInlineAi,
}: ToolbarProps): ReactNode {
  const [moreOpen, setMoreOpen] = useState(false);
  const rovingRef = useRovingToolbar();
  const dock = useContext(WritingDock);
  const compact =
    mobile ||
    dock.vertical === true ||
    (dock.width !== undefined && dock.width > 0 && dock.width < 800);
  const presentation = useContext(ZenPresentationContext);
  const showInsert = presentation?.noteInsert !== false;
  const showAdvanced = presentation?.noteAdvanced !== false;
  const [insertOpen, setInsertOpen] = useState(false);
  const [tablePickerOpen, setTablePickerOpen] = useState(false);
  const tableInsertRef = useRef<HTMLDivElement | null>(null);
  const insertTriggerRef = useRef<HTMLButtonElement | null>(null);
  // **A destroyed editor is a normal thing to be handed, and it used to crash the page.**
  // `useEditor` tears the old editor down and builds a new one whenever its dependencies change,
  // and React's strict mode does that on every mount in development. `destroy()` sets the
  // editor's command manager to null, so a render that lands between the teardown and the
  // replacement reached `editor.can()` on an editor that no longer has one - which threw out of
  // render and took the whole root down with it, repeatedly.
  //
  // Nothing is drawn rather than a row of disabled buttons: this state lasts a frame, and a
  // toolbar that flickers into a disabled version of itself is worse to look at than one that
  // appears a frame later.
  if (editor.isDestroyed) {
    return null;
  }

  const inTable = editor.isActive('table');
  const inColumns = editor.isActive('columnBlock');

  const blocks: readonly Control[] = [
    {
      id: 'paragraph',
      label: 'Text',
      icon: Pilcrow,
      active: editor.isActive('paragraph'),
      run: () => void editor.chain().focus().setParagraph().run(),
    },
    {
      id: 'heading-1',
      label: 'Heading 1',
      icon: Heading1,
      active: editor.isActive('heading', { level: 1 }),
      run: () => void editor.chain().focus().toggleHeading({ level: 1 }).run(),
    },
    {
      id: 'heading-2',
      label: 'Heading 2',
      icon: Heading2,
      active: editor.isActive('heading', { level: 2 }),
      run: () => void editor.chain().focus().toggleHeading({ level: 2 }).run(),
    },
    {
      id: 'heading-3',
      label: 'Heading 3',
      icon: Heading3,
      active: editor.isActive('heading', { level: 3 }),
      run: () => void editor.chain().focus().toggleHeading({ level: 3 }).run(),
    },
    ...DEEP_HEADINGS.map(({ level, icon }): Control => ({
      id: `heading-${String(level)}`,
      label: `Heading ${String(level)}`,
      icon,
      active: editor.isActive('heading', { level }),
      run: () => void editor.chain().focus().toggleHeading({ level }).run(),
    })),
  ];

  const alignmentIcons = {
    left: AlignLeft,
    center: AlignCenter,
    right: AlignRight,
    justify: AlignJustify,
  };
  const alignmentKeys = { left: 'L', center: 'E', right: 'R' };
  const alignment: readonly Control[] = TEXT_ALIGNMENTS.map((value) => ({
    id: `align-${value}`,
    label: value === 'justify' ? 'Justify' : `Align ${value}`,
    icon: alignmentIcons[value],
    active:
      editor.isActive({ textAlign: value }) ||
      (value === 'left' && editor.isActive({ textAlign: null })),
    enabled: editor.can().setTextAlign(value),
    ...(value === 'justify'
      ? {}
      : {
          shortcut: `${visibleModifier}+Shift+${alignmentKeys[value]}`,
          ariaShortcut: `${ariaModifier}+Shift+${alignmentKeys[value]}`,
        }),
    run: () => {
      runSeparateEdit(
        () =>
          void editor.chain().focus(undefined, { scrollIntoView: false }).setTextAlign(value).run(),
      );
    },
  }));

  const lists: readonly Control[] = [
    {
      id: 'bulletList',
      label: 'Bulleted list',
      icon: List,
      active: editor.isActive('bulletList'),
      run: () => void editor.chain().focus().toggleBulletList().run(),
    },
    {
      id: 'orderedList',
      label: 'Numbered list',
      icon: ListOrdered,
      active: editor.isActive('orderedList'),
      run: () => void editor.chain().focus().toggleOrderedList().run(),
    },
    {
      id: 'taskList',
      label: 'Task list',
      icon: ListChecks,
      active: editor.isActive('taskList'),
      run: () => void editor.chain().focus().toggleTaskList().run(),
    },
    {
      id: 'blockquote',
      label: 'Quote',
      icon: Quote,
      active: editor.isActive('blockquote'),
      run: () => void editor.chain().focus().toggleBlockquote().run(),
    },
    {
      id: 'codeBlock',
      label: 'Code block',
      icon: SquareCode,
      active: editor.isActive('codeBlock'),
      run: () => void editor.chain().focus().toggleCodeBlock().run(),
    },
  ];

  const poetry: readonly Control[] =
    writingMode === 'poetry'
      ? [
          {
            id: 'lineBreak',
            label: 'Line break',
            icon: Rows3,
            enabled: editor.can().setHardBreak(),
            run: () => void editor.chain().focus().setHardBreak().run(),
          },
          {
            id: 'stanza',
            label: 'New stanza',
            icon: Pilcrow,
            enabled: editor.isActive('paragraph') && editor.can().splitBlock(),
            run: () => void editor.chain().focus().splitBlock().run(),
          },
        ]
      : [];

  const marks: readonly Control[] = [
    {
      id: 'bold',
      label: 'Bold',
      icon: Bold,
      active: editor.isActive('bold'),
      run: () => void editor.chain().focus(undefined, { scrollIntoView: false }).toggleBold().run(),
    },
    {
      id: 'italic',
      label: 'Italic',
      icon: Italic,
      active: editor.isActive('italic'),
      run: () =>
        void editor.chain().focus(undefined, { scrollIntoView: false }).toggleItalic().run(),
    },
    {
      id: 'underline',
      label: 'Underline',
      icon: Underline,
      active: editor.isActive('underline'),
      shortcut: `${visibleModifier}+U`,
      ariaShortcut: `${ariaModifier}+U`,
      run: () =>
        void editor.chain().focus(undefined, { scrollIntoView: false }).toggleUnderline().run(),
    },
    {
      id: 'strike',
      label: 'Strikethrough',
      icon: Strikethrough,
      active: editor.isActive('strike'),
      run: () =>
        void editor.chain().focus(undefined, { scrollIntoView: false }).toggleStrike().run(),
    },
    {
      id: 'code',
      label: 'Inline code',
      icon: Code,
      active: editor.isActive('code'),
      run: () => void editor.chain().focus(undefined, { scrollIntoView: false }).toggleCode().run(),
    },
    {
      id: 'highlight',
      label: 'Highlight',
      icon: Highlighter,
      active: editor.isActive('highlight'),
      run: () =>
        void editor.chain().focus(undefined, { scrollIntoView: false }).toggleHighlight().run(),
    },
    {
      id: 'superscript',
      label: 'Superscript',
      icon: Superscript,
      active: editor.isActive('superscript'),
      shortcut: `${visibleModifier}+.`,
      ariaShortcut: `${ariaModifier}+.`,
      run: () =>
        void editor.chain().focus(undefined, { scrollIntoView: false }).toggleSuperscript().run(),
    },
    {
      id: 'subscript',
      label: 'Subscript',
      icon: Subscript,
      active: editor.isActive('subscript'),
      shortcut: `${visibleModifier}+,`,
      ariaShortcut: `${ariaModifier}+,`,
      run: () =>
        void editor.chain().focus(undefined, { scrollIntoView: false }).toggleSubscript().run(),
    },
    {
      id: 'link',
      label: editor.isActive('link') ? 'Remove link' : 'Add link',
      icon: LinkIcon,
      active: editor.isActive('link'),
      run: () => {
        if (editor.isActive('link')) {
          editor.chain().focus(undefined, { scrollIntoView: false }).unsetLink().run();
          return;
        }

        onInsertLink();
      },
    },
  ];

  const can = editor.can();
  const colours: readonly Control[] = COLOURS.map(({ axis, color, label }) => ({
    id: `${axis}-${color}`,
    label,
    icon: axis === 'text' ? Baseline : Highlighter,
    // "Default" is never shown pressed: a mixed selection is neither default nor coloured.
    ...(color === 'default' ? {} : { active: editor.isActive('textColor', { [axis]: color }) }),
    enabled: axis === 'text' ? can.setTextColor(color) : can.setTextBackground(color),
    run: () => {
      const chain = editor.chain().focus(undefined, { scrollIntoView: false });
      void (axis === 'text' ? chain.setTextColor(color) : chain.setTextBackground(color)).run();
    },
  }));

  const review: readonly Control[] = [
    ...(onComment === undefined
      ? []
      : [{ id: 'comment', label: 'Comment', icon: MessageSquarePlus, run: onComment }]),
    ...(onInlineAi === undefined
      ? []
      : [{ id: 'inlineAi', label: 'Write with AI', icon: Sparkles, run: onInlineAi }]),
  ];

  const inserts: readonly Control[] = [
    {
      id: 'horizontalRule',
      label: 'Divider',
      icon: Minus,
      run: () => {
        runSeparateEdit(() => void editor.chain().focus().setHorizontalRule().run());
      },
    },
    {
      id: 'image',
      label: 'Image',
      icon: ImageIcon,
      run: onInsertImage,
    },
  ];

  const insertTable = (rows: number, cols: number): void => {
    runSeparateEdit(
      () => void editor.chain().focus().insertTable({ rows, cols, withHeaderRow: true }).run(),
    );
  };
  const tableInsert: Control = {
    id: 'table',
    label: 'Insert table',
    icon: TableIcon,
    run: () => {
      insertTable(3, 3);
    },
  };

  const history = [
    {
      id: 'undo',
      label: 'Undo',
      icon: Undo2,
      shortcut: `${visibleModifier}+Z`,
      ariaShortcut: `${ariaModifier}+Z`,
      run: onUndo,
      enabled: canUndo,
    },
    {
      id: 'redo',
      label: 'Redo',
      icon: Redo2,
      shortcut: `${visibleModifier}+Shift+Z or ${visibleModifier}+Y`,
      ariaShortcut: `${ariaModifier}+Shift+Z ${ariaModifier}+Y`,
      run: onRedo,
      enabled: canRedo,
    },
  ] satisfies readonly [Control, Control];

  /**
   * The keyboard's way to reorder a block, offered in the compact toolbar's sheet because there
   * is no drag handle to reach for on a screen this narrow - `note-editor.tsx` documents why
   * the handle itself stays pointer-only. The shortcut works everywhere; this is only its other
   * entrance.
   */
  const move: readonly Control[] = [
    {
      id: 'moveBlockUp',
      label: 'Move up',
      icon: ArrowUp,
      shortcut: `${visibleModifier}+Shift+↑`,
      ariaShortcut: `${ariaModifier}+Shift+ArrowUp`,
      run: () => void editor.chain().focus().moveBlockUp().run(),
      enabled: editor.can().moveBlockUp(),
    },
    {
      id: 'moveBlockDown',
      label: 'Move down',
      icon: ArrowDown,
      shortcut: `${visibleModifier}+Shift+↓`,
      ariaShortcut: `${ariaModifier}+Shift+ArrowDown`,
      run: () => void editor.chain().focus().moveBlockDown().run(),
      enabled: editor.can().moveBlockDown(),
    },
  ];

  /**
   * What a person can do to a row of columns once it exists.
   *
   * **Without this group the row is a trap.** The slash menu inserts two columns and the handles
   * resize them; nothing else in the interface could add a third, take one away, or get back to
   * ordinary flow - the only exit was deleting content until the normaliser unwrapped the row.
   * The keyboard shortcuts are the same commands, and they are in the tooltips because a
   * shortcut nobody is told about is not a shortcut.
   *
   * Shown at every width, unlike the resize handles: below the medium breakpoint the row stacks
   * and there is nothing to drag, so this is the only way a narrow screen has to operate it.
   */
  const columns: readonly Control[] = [
    {
      id: 'addColumnToRow',
      label: 'Add column',
      icon: Columns3,
      shortcut: 'Mod+Alt+Enter',
      run: () => void editor.chain().focus().addColumnToRow().run(),
      enabled: editor.can().addColumnToRow(),
    },
    {
      id: 'removeColumnFromRow',
      label: 'Remove column',
      icon: Columns2,
      shortcut: 'Mod+Alt+Backspace',
      // Removing the last column unwraps the row back into ordinary flow, which is also how
      // somebody leaves columns behind: it is the exit, not just a deletion.
      run: () => void editor.chain().focus().removeColumnFromRow().run(),
      enabled: editor.can().removeColumnFromRow(),
    },
  ];

  const table: readonly Control[] = [
    {
      id: 'addColumn',
      label: 'Add column',
      icon: Columns3,
      run: () => void editor.chain().focus().addColumnAfter().run(),
      enabled: editor.can().addColumnAfter(),
    },
    {
      id: 'addRow',
      label: 'Add row',
      icon: Rows3,
      run: () => void editor.chain().focus().addRowAfter().run(),
      enabled: editor.can().addRowAfter(),
    },
    {
      id: 'deleteColumn',
      label: 'Delete column',
      icon: Columns3,
      run: () => void editor.chain().focus().deleteColumn().run(),
      enabled: editor.can().deleteColumn(),
    },
    {
      id: 'deleteRow',
      label: 'Delete row',
      icon: Rows3,
      run: () => void editor.chain().focus().deleteRow().run(),
      enabled: editor.can().deleteRow(),
    },
    // A drag on the resize handle has no equivalent for a touchscreen or a keyboard; these three
    // make the same `colwidth` change - see `column-width.ts` - from a button instead.
    {
      id: 'columnNarrower',
      label: 'Column narrower',
      icon: Minimize2,
      run: () => void editor.chain().focus().columnNarrower().run(),
      enabled: editor.can().columnNarrower(),
    },
    {
      id: 'columnWider',
      label: 'Column wider',
      icon: Maximize2,
      run: () => void editor.chain().focus().columnWider().run(),
      enabled: editor.can().columnWider(),
    },
    {
      id: 'resetColumnWidth',
      label: 'Reset column width',
      icon: RotateCcw,
      run: () => void editor.chain().focus().resetColumnWidth().run(),
      enabled: editor.can().resetColumnWidth(),
    },
    {
      id: 'deleteTable',
      label: 'Delete table',
      icon: Trash2,
      run: () => void editor.chain().focus().deleteTable().run(),
      enabled: editor.can().deleteTable(),
    },
  ];

  const wideRow = dock.wide && !dock.vertical;
  const insertMenu = (
    <Popover
      label="Insert content"
      open={insertOpen}
      onOpenChange={(open) => {
        setInsertOpen(open);
        if (!open) setTablePickerOpen(false);
      }}
      trigger={(trigger) => (
        <Button
          variant="subtle"
          data-zen-tool="insert"
          aria-label="Insert"
          title="Insert"
          className={
            compact
              ? wideRow
                ? 'h-(--control-lg) shrink-0 rounded-full px-3 text-accent-text'
                : 'size-(--control-lg) shrink-0 rounded-full bg-accent/10 p-0 text-accent-text'
              : 'shrink-0 rounded-full text-accent-text'
          }
          {...trigger}
          ref={(element) => {
            trigger.ref.current = element;
            insertTriggerRef.current = element;
          }}
        >
          <Icon icon={Plus} size={compact ? 'md' : 'sm'} />
          {!compact || wideRow ? 'Insert' : null}
        </Button>
      )}
    >
      <div role="group" aria-label="Insert content" className="flex flex-col gap-1">
        {inserts.map((control) => (
          <ControlOption
            key={control.id}
            control={control}
            onSelect={() => {
              setInsertOpen(false);
              if (control.id === 'image') insertTriggerRef.current?.focus({ preventScroll: true });
              control.run();
            }}
          />
        ))}
        <div ref={tableInsertRef}>
          <ControlOption
            control={tableInsert}
            expanded={compact ? undefined : tablePickerOpen}
            onSelect={() => {
              if (compact) {
                setInsertOpen(false);
                tableInsert.run();
              } else {
                setTablePickerOpen(!tablePickerOpen);
              }
            }}
          />
          {tablePickerOpen ? (
            <TableSizePicker
              onPick={({ rows, cols }) => {
                setTablePickerOpen(false);
                setInsertOpen(false);
                insertTable(rows, cols);
              }}
              onDismiss={() => {
                setTablePickerOpen(false);
                tableInsertRef.current?.querySelector('button')?.focus();
              }}
            />
          ) : null}
        </div>
        {onInsertItem !== undefined ? (
          <>
            {(['attachment', 'embed', 'subpage'] as const).map((kind) => (
              <Button
                key={kind}
                variant="subtle"
                className="justify-start"
                onClick={() => {
                  setInsertOpen(false);
                  insertTriggerRef.current?.focus({ preventScroll: true });
                  onInsertItem(kind);
                }}
              >
                {{ attachment: 'Attachment', embed: 'Embed note', subpage: 'New subpage' }[kind]}
              </Button>
            ))}
          </>
        ) : null}
        {onPageBreak !== undefined ? (
          <Button
            variant="subtle"
            className="justify-start"
            disabled={editor.state.selection.$from.depth > 1}
            onClick={() => {
              setInsertOpen(false);
              runSeparateEdit(onPageBreak);
            }}
          >
            Page break
          </Button>
        ) : null}
      </div>
    </Popover>
  );

  const blockChoices = [...blocks, ...lists];

  if (compact) {
    const { wide, tight, selected, vertical, minimal } = dock;
    const [undo, redo] = history;
    const undoNote = { ...undo, label: 'Undo note edit' };
    const visibleMarks = marks.filter(
      ({ id }) =>
        (wide && ['bold', 'italic', 'underline'].includes(id)) ||
        (selected && !minimal && (id === 'link' || (!tight && id === 'highlight'))),
    );
    const extraMarks = marks.filter(
      (mark) =>
        !visibleMarks.includes(mark) &&
        (showAdvanced || PRIMARY_MARKS.includes(mark.id) || mark.id === 'highlight'),
    );
    const extraHistory = selected || minimal ? [undo, redo] : tight ? [redo] : [];
    const quick = (
      <>
        {visibleMarks.map((control) => (
          <ToolbarButton compact key={control.id} control={control} />
        ))}
        {wideRow && !selected ? <Separator /> : null}
        {selected || minimal ? null : <ToolbarButton compact control={undoNote} />}
        {selected || tight ? null : <ToolbarButton compact control={redo} />}
      </>
    );
    return (
      <div
        ref={rovingRef}
        role="toolbar"
        aria-label="Formatting"
        aria-orientation={vertical ? 'vertical' : 'horizontal'}
        onKeyDown={onRovingKeyDown}
        onFocus={onRovingFocus}
        className={`flex w-fit shrink-0 items-center ${vertical ? 'flex-col' : ''} ${chromeSurface}`}
      >
        {showInsert ? insertMenu : null}
        {wideRow && showInsert ? <Separator /> : null}
        {wide ? quick : null}
        {wideRow ? <Separator /> : null}
        <ControlPopover
          label="Writing tools"
          triggerLabel="More"
          triggerIcon={wide ? Ellipsis : CaseSensitive}
          summary={noteStats}
          compact
          open={moreOpen}
          onOpenChange={setMoreOpen}
          sections={[
            ...(extraMarks.length ? [{ label: 'Text formatting', controls: extraMarks }] : []),
            { label: 'Block type', controls: blockChoices },
            ...(writingMode === 'poetry' ? [{ label: 'Poetry', controls: poetry }] : []),
            ...(review.length > 0 ? [{ label: 'Comment and AI', controls: review }] : []),
            { label: 'Colour', controls: colours },
            { label: 'Text alignment', controls: alignment },
            ...(showAdvanced ? [{ label: 'Move block', controls: move }] : []),
            ...(inColumns ? [{ label: 'Columns', controls: columns }] : []),
            ...(inTable ? [{ label: 'Table', controls: table }] : []),
            ...(extraHistory.length ? [{ label: 'History', controls: extraHistory }] : []),
          ]}
        >
          {writingModeControl
            ? (close) => (
                <div
                  role="group"
                  aria-label="Writing mode and review"
                  className="flex flex-col gap-1"
                >
                  <Text variant="caption" tone="muted">
                    Writing mode and review
                  </Text>
                  <div className="flex flex-wrap gap-1">
                    {writingModeControl(close)}
                    {textWidthControl}
                  </div>
                </div>
              )
            : undefined}
        </ControlPopover>
        {wide ? null : quick}
      </div>
    );
  }

  const currentBlock =
    lists.find((control) => control.active) ??
    blocks.find((control) => control.active) ??
    blocks[0];

  return (
    <div
      ref={rovingRef}
      role="toolbar"
      aria-label="Formatting"
      aria-orientation="horizontal"
      onKeyDown={onRovingKeyDown}
      onFocus={onRovingFocus}
      className={`flex w-fit shrink-0 items-center gap-1 ${chromeSurface}`}
    >
      {showInsert ? insertMenu : null}
      <ControlPopover
        label="Block type"
        triggerLabel={currentBlock?.label ?? 'Text'}
        controls={blockChoices}
      />
      <Separator />
      <Group
        controls={marks.filter((control) => PRIMARY_MARKS.includes(control.id))}
        label="Text formatting"
      />
      {review.length > 0 ? <Group controls={review} label="Comment and AI" /> : null}
      {writingMode === 'planning' ? (
        <Group
          controls={lists.filter((control) => ['taskList', 'orderedList'].includes(control.id))}
          label="Planning tools"
        />
      ) : null}
      {writingMode === 'poetry' ? <Group controls={poetry} label="Poetry tools" /> : null}
      {writingModeControl?.()}
      <ControlPopover
        triggerIcon={Ellipsis}
        label="More writing tools"
        triggerLabel="More tools"
        advanced
        sections={[
          {
            label: 'Text formatting',
            controls: marks.filter((control) => !PRIMARY_MARKS.includes(control.id)),
          },
          { label: 'Colour', controls: colours },
          { label: 'Text alignment', controls: alignment },
          { label: 'Move block', controls: move },
        ]}
      >
        {textWidthControl === undefined ? undefined : () => textWidthControl}
      </ControlPopover>
      <Separator />
      <Group controls={history} label="History" />
      {inColumns ? <ControlPopover label="Columns" controls={columns} /> : null}
      {inTable ? <ControlPopover label="Table" controls={table} /> : null}
    </div>
  );
}

/** Toggle controls keep their pressed state inside a disclosure, with ordinary Tab navigation. */
function ControlPopover({
  label,
  triggerLabel = label,
  triggerIcon,
  summary,
  controls,
  sections,
  advanced,
  compact = false,
  open: controlledOpen,
  onOpenChange,
  children,
}: {
  readonly label: string;
  readonly advanced?: boolean;
  readonly triggerLabel?: string;
  readonly triggerIcon?: LucideIcon;
  readonly summary?: ReactNode;
  readonly controls?: readonly Control[];
  readonly sections?: readonly { readonly label: string; readonly controls: readonly Control[] }[];
  readonly compact?: boolean;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly children?: ((close: () => void) => ReactNode) | undefined;
}): ReactNode {
  const [ownOpen, setOwnOpen] = useState(false);
  const open = controlledOpen ?? ownOpen;
  const setOpen = onOpenChange ?? setOwnOpen;
  const groups = sections ?? [{ label, controls: controls ?? [] }];

  return (
    <Popover
      label={label}
      {...(compact ? { className: 'scroll-pt-(--control-lg)' } : {})}
      open={open}
      onOpenChange={setOpen}
      trigger={(trigger) => (
        <Button
          variant="subtle"
          aria-label={label === 'Block type' ? `${label}: ${triggerLabel}` : triggerLabel}
          title={triggerIcon ? label : undefined}
          className={
            compact
              ? 'size-(--control-lg) shrink-0 rounded-full p-0 aria-expanded:bg-accent/10'
              : ''
          }
          data-zen-tool={advanced === true ? 'advanced' : undefined}
          {...trigger}
        >
          {triggerIcon ? <Icon icon={triggerIcon} size="md" /> : triggerLabel}
          {triggerIcon ? null : <Icon icon={ChevronDown} size="sm" />}
        </Button>
      )}
    >
      {({ close }) => (
        <>
          {compact ? (
            <div className="sticky top-0 z-10 flex items-center justify-between gap-2 bg-background">
              <div>
                <Text variant="h4" as="h2">
                  {label}
                </Text>
                {summary}
              </div>
              <Button
                variant="subtle"
                aria-label="Close writing tools"
                title="Close writing tools"
                onClick={close}
              >
                <Icon icon={X} size="sm" />
              </Button>
            </div>
          ) : null}
          {groups.map((group) => (
            <div
              key={group.label}
              role="group"
              aria-label={group.label}
              className="flex flex-col gap-1"
            >
              {sections !== undefined ? (
                <Text variant="caption" tone="muted">
                  {group.label}
                </Text>
              ) : null}
              <div className={compact ? 'grid grid-cols-2 gap-1' : 'flex flex-col gap-1'}>
                {group.controls.map((control) => (
                  <ControlOption
                    key={control.id}
                    control={control}
                    onSelect={() => {
                      // The command restores editor focus. Popover.close returns focus to the trigger,
                      // so reserve that path for Escape and close controlled state on a selection.
                      setOpen(false);
                      control.run();
                    }}
                  />
                ))}
              </div>
            </div>
          ))}
          {children?.(close)}
        </>
      )}
    </Popover>
  );
}

function ControlOption({
  control,
  expanded,
  onSelect,
}: {
  readonly control: Control;
  readonly expanded?: boolean | undefined;
  readonly onSelect: () => void;
}): ReactNode {
  return (
    <Button
      variant="subtle"
      className={[
        'h-auto min-h-(--control-md) w-full min-w-0 justify-start whitespace-normal text-left any-pointer-coarse:h-auto any-pointer-coarse:min-h-(--control-lg)',
        control.active === true ? 'bg-accent/18 text-foreground' : '',
      ].join(' ')}
      disabled={control.enabled === false}
      aria-pressed={control.active}
      aria-expanded={expanded}
      aria-keyshortcuts={control.ariaShortcut}
      title={
        control.shortcut === undefined ? control.label : `${control.label} (${control.shortcut})`
      }
      onClick={onSelect}
    >
      <Icon icon={control.icon} size="sm" />
      {control.label}
    </Button>
  );
}

function Group({
  controls,
  label,
}: {
  readonly controls: readonly Control[];
  readonly label?: string;
}): ReactNode {
  return (
    <div role="group" aria-label={label} className="flex shrink-0 items-center gap-0.5">
      {controls.map((control) => (
        <ToolbarButton key={control.id} control={control} />
      ))}
    </div>
  );
}

function ToolbarButton({
  control,
  compact = false,
  expanded,
}: {
  readonly control: Control;
  readonly compact?: boolean;
  /** Only for a control that opens a layer, which has an open and a closed. */
  readonly expanded?: boolean;
}): ReactNode {
  const disabled = control.enabled === false;
  // Desktop history stays in the arrow-key sequence when the last change is undone.
  const focusableHistory = !compact && (control.id === 'undo' || control.id === 'redo');

  return (
    <button
      type="button"
      aria-label={control.label}
      aria-expanded={expanded}
      aria-keyshortcuts={control.ariaShortcut}
      title={
        control.shortcut === undefined ? control.label : `${control.label} (${control.shortcut})`
      }
      // Only where the control has an on and an off. An insert is an action, not a state, and
      // aria-pressed="false" on one would tell a screen reader it is a toggle that is currently
      // off - which is a different and untrue thing.
      aria-pressed={control.active}
      disabled={disabled && !focusableHistory}
      aria-disabled={disabled || undefined}
      onClick={disabled ? undefined : control.run}
      className={[
        compact
          ? 'flex size-(--control-lg) shrink-0 items-center justify-center rounded-full active:bg-accent/10'
          : 'flex size-7 max-xl:min-h-(--control-lg) max-xl:min-w-(--control-lg) any-pointer-coarse:min-h-(--control-lg) any-pointer-coarse:min-w-(--control-lg) items-center justify-center rounded-sm',
        'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
        disabled
          ? 'cursor-not-allowed text-muted opacity-40'
          : control.active === true
            ? 'bg-accent/18 text-foreground'
            : 'text-muted hover:bg-foreground/7 hover:text-foreground',
      ].join(' ')}
    >
      <Icon icon={control.icon} size={compact ? 'md' : 'sm'} />
    </button>
  );
}

function Separator(): ReactNode {
  return <span aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-divider" />;
}

/**
 * The Suggesting switch (track changes) and, while suggestions stand, the whole-note decisions.
 * Shown only where the note can be written to; the toolbar it sits in is not drawn otherwise.
 */
export function SuggestingControl({
  editor,
  suggesting,
  pending,
  canToggle = true,
  onToggle,
}: {
  readonly editor: Editor;
  readonly suggesting: boolean;
  /** False when suggesting is switched off for the note: only Accept all and Reject all remain. */
  readonly canToggle?: boolean;
  /** Whether the note holds any suggestion. */
  readonly pending: boolean;
  readonly onToggle: () => void;
}): ReactNode {
  // The suggestions under the caret or selection, decided one at a time from the keyboard too.
  const here = useEditorState({
    editor,
    selector: ({ editor: current }) =>
      current.isDestroyed ? '' : suggestionIdsAt(current.state).join(' '),
  });
  const [conflict, setConflict] = useState(false);
  const ids = here === '' ? [] : here.split(' ');
  function decide(accept: boolean): void {
    const chain = editor.chain().focus(undefined, { scrollIntoView: false });
    for (const id of ids) {
      if (accept) chain.acceptSuggestion(id);
      else chain.rejectSuggestion(id);
    }
    const applied = chain.run();
    setConflict(!applied);
    if (applied) announce(accept ? 'Suggestion accepted' : 'Suggestion rejected');
  }
  return (
    <>
      {pending && conflict ? (
        <Text role="alert" variant="note">
          The blocks changed. Review the current layout before rejecting.
        </Text>
      ) : null}
      {canToggle ? (
        <Button
          variant="subtle"
          className={`shrink-0 whitespace-nowrap ${suggesting ? 'bg-accent/18 text-foreground' : ''}`}
          aria-pressed={suggesting}
          onClick={onToggle}
        >
          Suggesting
        </Button>
      ) : null}
      {ids.length > 0 ? (
        <>
          <Button
            variant="subtle"
            className="shrink-0 whitespace-nowrap"
            onClick={() => {
              decide(true);
            }}
          >
            Accept
          </Button>
          <Button
            variant="subtle"
            className="shrink-0 whitespace-nowrap"
            onClick={() => {
              decide(false);
            }}
          >
            Reject
          </Button>
        </>
      ) : null}
      {pending ? (
        <>
          <Button
            variant="subtle"
            className="shrink-0 whitespace-nowrap"
            onClick={() => {
              // The button goes away with the last suggestion: keep focus in the text and say why.
              editor
                .chain()
                .focus(undefined, { scrollIntoView: false })
                .acceptAllSuggestions()
                .run();
              announce('Accepted all suggestions');
            }}
          >
            Accept all
          </Button>
          <Button
            variant="subtle"
            className="shrink-0 whitespace-nowrap"
            onClick={() => {
              const applied = editor
                .chain()
                .focus(undefined, { scrollIntoView: false })
                .rejectAllSuggestions()
                .run();
              setConflict(!applied);
              if (applied) announce('Rejected all suggestions');
            }}
          >
            Reject all
          </Button>
        </>
      ) : null}
    </>
  );
}
