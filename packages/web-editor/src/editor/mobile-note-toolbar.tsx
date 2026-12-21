import { Button, Dialog, Icon, Menu, cn, useUndo } from '@nix/ui';
import {
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  FileCog,
  KeyboardOff,
  MoreHorizontal,
  Move,
  PanelBottom,
  PanelLeft,
  PanelRight,
  PanelTop,
  PenLine,
} from 'lucide-react';
import { flushSync } from 'react-dom';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Editor } from '@tiptap/core';
import { NoteStatsFooter } from './note-stats';
import { useMobileKeyboard } from '@nix/web-foundation/layout/use-mobile-keyboard';
import {
  useMobileToolbarPreference,
  useToolbarPosition,
  WritingDock,
} from './mobile-toolbar-preference';

/**
 * The item's own controls when they live in the dock rather than in a row under the title: the
 * details panel's toggle, beside the item actions the dock already opens.
 */
export interface MobileNoteDetails {
  readonly open: boolean;
  readonly onToggle: () => void;
}

const edges = {
  up: { label: 'Up', icon: PanelTop, collapse: ChevronUp, direction: 'flex-col-reverse' },
  down: { label: 'Down', icon: PanelBottom, collapse: ChevronDown, direction: 'flex-col' },
  left: { label: 'Left', icon: PanelLeft, collapse: ChevronLeft, direction: 'flex-row-reverse' },
  right: { label: 'Right', icon: PanelRight, collapse: ChevronRight, direction: 'flex-row' },
};

/** Change the flex direction so moving the toolbar never remounts the editor. */
export function WritingSurface({
  children,
  hideToolbar = false,
}: {
  readonly children: ReactNode;
  readonly hideToolbar?: boolean;
}): ReactNode {
  const position = useToolbarPosition((state) => state.position);
  return (
    <div
      data-toolbar-position={hideToolbar ? undefined : position}
      className={cn(
        'relative flex min-h-0 min-w-0 flex-1',
        hideToolbar ? 'flex-col' : edges[position].direction,
      )}
    >
      {children}
    </div>
  );
}

function PositionMenu(): ReactNode {
  const { position, move } = useToolbarPosition();
  const undo = useUndo();
  return (
    <Menu
      label="Toolbar position"
      items={(['up', 'down', 'left', 'right'] as const).map((edge) => ({
        label: edges[edge].label,
        icon: edges[edge].icon,
        role: 'menuitemradio' as const,
        checked: edge === position,
        onSelect: () => {
          if (edge === position) return;
          move(edge);
          undo.push('Moved writing toolbar', () => {
            move(position);
          });
        },
      }))}
    >
      {(trigger) => (
        <Button
          {...trigger}
          variant="subtle"
          title="Toolbar position"
          aria-label="Toolbar position"
          onMouseDown={(event) => {
            // WebKit can blur the editor to the page before the portalled menu opens.
            event.preventDefault();
            event.currentTarget.focus({ preventScroll: true });
          }}
          className="size-(--control-lg) shrink-0 rounded-full p-0 text-muted hover:text-foreground active:bg-accent/10 aria-expanded:bg-accent/10"
        >
          <Icon icon={Move} size="md" />
        </Button>
      )}
    </Menu>
  );
}

function WritingBar({
  collapsed,
  children,
}: {
  readonly collapsed: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const position = useToolbarPosition((state) => state.position);
  const vertical = position === 'left' || position === 'right';
  return (
    <div
      className={cn(
        'flex w-fit max-w-full items-center rounded-full border border-divider bg-background/90 p-1 shadow-lg backdrop-blur-md',
        vertical ? 'max-h-full flex-col overflow-y-auto' : 'overflow-x-auto',
        !vertical && (collapsed ? 'ml-auto' : 'mx-auto'),
      )}
    >
      {children}
    </div>
  );
}

function ToggleWritingTools({
  collapsed,
  onToggle,
}: {
  readonly collapsed: boolean;
  readonly onToggle: () => void;
}): ReactNode {
  const position = useToolbarPosition((state) => state.position);
  const toggle = collapsed ? 'Show writing tools' : 'Hide writing tools';
  return (
    <Button
      variant="subtle"
      className={cn(
        'size-(--control-lg) shrink-0 rounded-full p-0 active:bg-accent/10',
        collapsed && 'bg-accent/10 text-accent-text',
      )}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      aria-label={toggle}
      title={toggle}
      aria-expanded={!collapsed}
      onClick={onToggle}
    >
      <Icon icon={collapsed ? PenLine : edges[position].collapse} size="md" />
    </Button>
  );
}

/** A desktop pane can shrink independently of the window when another item opens beside it. */
export function DesktopNoteToolbar({
  editor,
  formatting,
  showWords,
}: {
  readonly editor: Editor;
  readonly formatting: ReactNode;
  readonly showWords: boolean;
}): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  const position = useToolbarPosition((state) => state.position);
  const vertical = position === 'left' || position === 'right';
  const [length, setLength] = useState(0);
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    if (!ref.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setLength(vertical ? entry.contentRect.height : entry.contentRect.width);
    });
    observer.observe(ref.current);
    return () => {
      observer.disconnect();
    };
  }, [vertical]);
  const room = length - 44;
  return (
    <div
      ref={ref}
      data-desktop-writing-tools={position === 'down' ? '' : undefined}
      data-writing-tools={collapsed ? 'collapsed' : 'expanded'}
      className={cn(
        'min-h-0 min-w-0 shrink-0',
        vertical ? 'my-3 flex items-center' : 'mx-3',
        { up: 'mt-3', down: 'mb-3', left: 'ml-3', right: 'mr-3' }[position],
      )}
    >
      <WritingBar collapsed={collapsed}>
        {!collapsed && formatting ? (
          <WritingDock
            value={{
              vertical,
              width: length ? room : 0,
              wide: room >= (vertical ? 410 : 536),
              tight: length > 0 && room < 280,
              minimal: length > 0 && room < 236,
              selected: !editor.state.selection.empty,
            }}
          >
            {formatting}
          </WritingDock>
        ) : null}
        <NoteStatsFooter compact className="" editor={editor} showWords={showWords} />
        {formatting && !collapsed ? <PositionMenu /> : null}
        {formatting ? (
          <ToggleWritingTools
            collapsed={collapsed}
            onToggle={() => {
              setCollapsed(!collapsed);
            }}
          />
        ) : null}
      </WritingBar>
    </div>
  );
}

/** The note actions stay within the dock, even when the visual viewport narrows. */
export function MobileNoteToolbar({
  formatting,
  actions,
  details,
  editor,
}: {
  readonly formatting: ReactNode;
  readonly editor?: Editor;
  readonly actions?: ReactNode | ((close: () => void) => ReactNode);
  readonly details?: MobileNoteDetails | undefined;
}): ReactNode {
  const visibility = useMobileToolbarPreference((state) => state.visibility);
  const manual = useMobileToolbarPreference((state) => state.collapsed);
  const setManual = useMobileToolbarPreference((state) => state.setCollapsed);
  const keyboard = useMobileKeyboard(!!editor) && editor?.isFocused === true;
  const position = useToolbarPosition((state) => state.position);
  const vertical = position === 'left' || position === 'right';
  const [length, setLength] = useState(0);
  const [selected, setSelected] = useState(() => !!editor && !editor.state.selection.empty);
  const [hidden, setHidden] = useState<'automatic' | 'reading' | null>(() =>
    editor && !editor.isFocused && !selected ? 'reading' : null,
  );
  const dockRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!editor) return;
    const focus = (): void => {
      setHidden(null);
    };
    const blur = ({ event }: { event: FocusEvent }): void => {
      // Keep the selection and its controls mounted while a tool or its dialog has focus.
      const next = event.relatedTarget;
      if (
        next instanceof Element &&
        (dockRef.current?.contains(next) || next.closest('[role="dialog"], dialog'))
      )
        return;
      setHidden('reading');
    };
    const writing = (): void => {
      if (visibility === 'while-writing' && editor.isFocused && editor.state.selection.empty) {
        setHidden('automatic');
      }
    };
    const selection = (): void => {
      setSelected(!editor.state.selection.empty);
      if (!editor.state.selection.empty) setHidden(null);
    };
    editor.on('focus', focus);
    editor.on('blur', blur);
    editor.on('update', writing);
    editor.on('selectionUpdate', selection);
    return () => {
      editor.off('focus', focus);
      editor.off('blur', blur);
      editor.off('update', writing);
      editor.off('selectionUpdate', selection);
    };
  }, [editor, visibility]);
  useEffect(() => {
    const viewport = window.visualViewport;
    let frame = 0;
    let clearance: number | null = null;
    const measure = (): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const dock = dockRef.current;
        const parent = dock?.parentElement;
        if (!dock || !parent) return;
        const bounds = parent.getBoundingClientRect();
        const bottom = viewport ? viewport.height + viewport.offsetTop : window.innerHeight;
        dock.style.setProperty(
          '--keyboard-inset',
          `${String(Math.max(0, bounds.bottom - bottom))}px`,
        );
        dock.style.setProperty(
          '--viewport-inset-left',
          `${String(Math.max(0, (viewport?.offsetLeft ?? 0) - bounds.left))}px`,
        );
        dock.style.setProperty(
          '--viewport-inset-right',
          `${String(Math.max(0, bounds.right - ((viewport?.offsetLeft ?? 0) + (viewport?.width ?? window.innerWidth))))}px`,
        );
        const rect = dock.getBoundingClientRect();
        setLength(vertical ? rect.height : rect.width);
        const next = Math.max(0, window.innerHeight - (position === 'down' ? rect.top : bottom));
        const grew = clearance !== null && next > clearance;
        clearance = next;
        document.documentElement.style.setProperty(
          '--mobile-note-toolbar-clearance',
          `${String(next)}px`,
        );
        if (grew && editor?.isFocused && !editor.isDestroyed) {
          editor.view.dispatch(editor.state.tr.scrollIntoView());
        }
        window.dispatchEvent(new Event('nix-mobile-note-toolbar-resized'));
      });
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    if (dockRef.current?.parentElement) observer?.observe(dockRef.current.parentElement);
    if (dockRef.current) observer?.observe(dockRef.current);
    measure();
    viewport?.addEventListener('resize', measure);
    viewport?.addEventListener('scroll', measure);
    window.addEventListener('resize', measure);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      viewport?.removeEventListener('resize', measure);
      viewport?.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
      document.documentElement.style.removeProperty('--mobile-note-toolbar-clearance');
      window.dispatchEvent(new Event('nix-mobile-note-toolbar-resized'));
    };
  }, [editor, position, vertical]);
  const collapsed =
    manual || hidden === 'reading' || (visibility === 'while-writing' && hidden === 'automatic');
  const [actionsOpen, setActionsOpen] = useState(false);
  // Reserve a 44px target for each trailing control. The full row also has a labelled
  // Insert button and dividers. Move Redo into the sheet before squeezing a target.
  const room = length - 44 - (keyboard ? 44 : 0);
  const wide = room >= (vertical ? 456 : 536);
  const tight = length > 0 && room < 280;
  const minimal = length > 0 && room < 236;
  const itemMenu = Boolean(actions) || details !== undefined;
  const iconButton = 'size-(--control-lg) shrink-0 rounded-full p-0 active:bg-accent/10';
  return (
    // design-token-exempt: insets follow the runtime visual viewport and the device safe area.
    <div
      ref={dockRef}
      data-writing-tools={collapsed ? 'collapsed' : 'expanded'}
      className={cn(
        'relative min-h-0 min-w-0 shrink-0',
        position !== 'right' && 'ml-[calc(var(--spacing)*3+var(--viewport-inset-left,0%))]',
        position !== 'left' && 'mr-[calc(var(--spacing)*3+var(--viewport-inset-right,0%))]',
        position !== 'up' &&
          'mb-[max(calc(var(--keyboard-inset,0%)+var(--spacing)*3),env(safe-area-inset-bottom))]',
        position !== 'down' && 'mt-3',
        vertical && 'flex items-center',
      )}
    >
      <WritingBar collapsed={collapsed}>
        {collapsed ? null : (
          <div
            className="shrink-0"
            role="group"
            aria-label="Formatting actions"
            onMouseDownCapture={(event) => {
              // Keep the caret on a command. Popovers and dialogs manage their own focus.
              const target = event.target;
              if (
                target instanceof Element &&
                target.closest('button') &&
                event.currentTarget.contains(target) &&
                !target.closest('[popover], dialog')
              )
                event.preventDefault();
            }}
          >
            <WritingDock value={{ wide, tight, minimal, selected, vertical }}>
              {formatting}
            </WritingDock>
          </div>
        )}
        {editor && (wide || !itemMenu || !formatting) && (!collapsed || !formatting) ? (
          <NoteStatsFooter compact className="" editor={editor} />
        ) : null}
        {itemMenu ? (
          <Button
            variant="subtle"
            className={iconButton}
            aria-label="Item actions"
            title="Item actions"
            aria-haspopup="dialog"
            onClick={() => {
              setActionsOpen(true);
            }}
          >
            <Icon icon={wide && !collapsed ? FileCog : MoreHorizontal} size="md" />
          </Button>
        ) : null}
        {!collapsed && formatting ? <PositionMenu /> : null}
        {editor && keyboard ? (
          <Button
            variant="subtle"
            className={iconButton}
            aria-label="Dismiss keyboard"
            title="Dismiss keyboard"
            onMouseDown={(event) => {
              event.preventDefault();
            }}
            onClick={() => {
              editor.commands.blur();
            }}
          >
            <Icon icon={KeyboardOff} size="md" />
          </Button>
        ) : null}
        <ToggleWritingTools
          collapsed={collapsed}
          onToggle={() => {
            setHidden(null);
            setManual(!collapsed);
          }}
        />
      </WritingBar>
      {actionsOpen ? (
        <Dialog
          open
          swipeToClose
          title="Item actions"
          onClose={() => {
            setActionsOpen(false);
          }}
        >
          {editor && !wide && formatting ? (
            <NoteStatsFooter editor={editor} className="justify-between" />
          ) : null}
          {details ? (
            <Button
              variant="subtle"
              className="justify-start"
              aria-expanded={details.open}
              onClick={() => {
                // Restore focus to Item before the details dialog remembers its invoker.
                flushSync(() => {
                  setActionsOpen(false);
                });
                details.onToggle();
              }}
            >
              Details
            </Button>
          ) : null}
          {typeof actions === 'function'
            ? actions(() => {
                flushSync(() => {
                  setActionsOpen(false);
                });
              })
            : actions}
        </Dialog>
      ) : null}
    </div>
  );
}
