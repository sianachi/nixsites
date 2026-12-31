import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { isEditableTarget } from '../primitives/interaction';
import { MenuPanel, type MenuEntry, type MenuLinkRenderProps, type MenuPanelAnchor } from './Menu';

/**
 * <ContextMenu> - the menu a secondary click opens, where the pointer is.
 *
 * A right-click that shows the browser's own Back / Reload / Inspect menu over a page row is the
 * single most reliable tell that an application is a web page. This replaces it on the surfaces
 * that have actions of their own, with the same panel `<Menu>` opens - the same keyboard model,
 * roving focus, outside-click dismissal, viewport clamping and bottom sheet below `sm` - so the
 * two never drift apart.
 *
 * **Every way a platform asks for one.** A secondary click and a trackpad two-finger tap arrive as
 * `contextmenu`. The keyboard's Menu key and Shift+F10 are handled as keys on the target itself -
 * macOS raises no `contextmenu` for either - and anchor to the element rather than to a pointer.
 * A touch long-press raises `contextmenu` on Android but not on iOS, so a held touch that has not
 * moved opens the menu here too, and the tap that ends it is swallowed so it does not also
 * activate the row. A press that turns into a drag is the platform's, and cancels the menu.
 *
 * **What it leaves alone.** Text fields and editable content keep the browser's menu - that is
 * where spelling suggestions, paste and autofill live - and so does a right-click on text the
 * person has selected, where the browser's menu is how they copy it. A target with no entries
 * also keeps the browser's menu rather than opening an empty panel.
 *
 * **Focus.** Opening moves focus into the menu, as `<Menu>` does. Closing with a choice or Escape
 * returns it to whatever held it before - if that still exists, since a choice such as Delete or
 * Close can remove the very row it was made on.
 */

/**
 * Spread onto the element the menu belongs to. Only a marker attribute: the gestures are listened
 * for on the element itself, found by the marker once it has mounted, so the caller's own
 * handlers and refs stay the caller's.
 */
export interface ContextMenuTargetProps {
  readonly 'data-context-menu': string;
}

export interface ContextMenuProps {
  /** The menu's accessible name - what the panel is a menu *of*. */
  readonly label: string;
  /**
   * The entries, or a function building them when the menu opens - for a target whose actions
   * depend on state that should be read at that moment rather than on every render.
   */
  readonly items: readonly MenuEntry[] | (() => readonly MenuEntry[]);
  /**
   * Renders the target - the same element for the life of this component. Spread the argument
   * onto it. Secondary controls without native disclosure/toggle semantics can opt out with
   * `data-context-menu-ignore`.
   */
  readonly children: (target: ContextMenuTargetProps) => ReactNode;
  readonly renderLink?: (props: MenuLinkRenderProps) => ReactNode;
  /**
   * Offered the first claim on a touch long-press. Returning true means the caller used the press
   * (to start a selection, say) and no menu opens; false falls through to the menu as usual.
   */
  readonly onLongPress?: () => boolean;
  /** Layout only - the panel's own position, never a restyle of the frame. */
  readonly className?: string;
}

/** How long a touch must be held, still, before it counts as a request for the menu. */
export const LONG_PRESS_MS = 500;
/** How far a held touch may drift, in CSS pixels, and still be a press rather than a scroll. */
const LONG_PRESS_SLOP = 10;

/** Whether the person has text selected inside the target - theirs to copy with the browser. */
function hasSelectionWithin(element: HTMLElement): boolean {
  const selection = globalThis.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false;
  for (let index = 0; index < selection.rangeCount; index += 1) {
    if (selection.getRangeAt(index).intersectsNode(element)) return true;
  }
  return false;
}

interface OpenMenu {
  readonly anchor: MenuPanelAnchor;
  readonly items: readonly MenuEntry[];
  readonly host: HTMLElement;
  /** What held focus when the menu opened, to hand it back to. */
  readonly returnFocus: HTMLElement | null;
}

export function ContextMenu(props: ContextMenuProps): ReactNode {
  const { label, items, children, renderLink, className, onLongPress } = props;
  const [open, setOpen] = useState<OpenMenu | null>(null);
  const marker = useId();
  // Read by the listeners below, which are attached once rather than per render.
  const itemsRef = useRef(items);
  const longPressRef = useRef(onLongPress);
  useEffect(() => {
    itemsRef.current = items;
    longPressRef.current = onLongPress;
  });
  // Found by its marker rather than held in a ref or in state: state rendered every row a second
  // time as it mounted, which a long table paid for in full.
  useLayoutEffect(() => {
    const element = document.querySelector<HTMLElement>(
      `[data-context-menu="${CSS.escape(marker)}"]`,
    );
    if (element === null) return;
    let press: {
      readonly timer: ReturnType<typeof setTimeout>;
      readonly pointerId: number;
      readonly x: number;
      readonly y: number;
    } | null = null;
    let swallowClick = false;
    let openedByPress = false;

    const show = (anchor: MenuPanelAnchor): boolean => {
      const current = itemsRef.current;
      const entries = typeof current === 'function' ? current() : current;
      if (entries.length === 0) return false;
      const active = document.activeElement;
      setOpen({
        anchor,
        items: entries,
        host: element.closest<HTMLElement>('dialog[open]') ?? document.body,
        returnFocus:
          active instanceof HTMLElement && element.contains(active)
            ? active
            : element.tabIndex >= 0
              ? element
              : (element.querySelector<HTMLElement>(
                  'button:not(:disabled), a[href], [tabindex="0"]',
                ) ?? (active instanceof HTMLElement ? active : null)),
      });
      return true;
    };
    // A touch long-press: the caller may claim it, otherwise it opens the menu.
    const showForPress = (anchor: MenuPanelAnchor): boolean =>
      longPressRef.current?.() === true || show(anchor);
    const elementAnchor = (): MenuPanelAnchor => {
      const focused = document.activeElement;
      const rect = (
        focused instanceof HTMLElement && element.contains(focused) ? focused : element
      ).getBoundingClientRect();
      return { left: rect.left, top: rect.top, bottom: rect.bottom };
    };
    const cancelPress = (): void => {
      if (press) clearTimeout(press.timer);
      press = null;
      document.removeEventListener('pointerdown', onOtherPointerDown, true);
      document.removeEventListener('pointermove', onPointerMove, true);
      document.removeEventListener('pointerup', onPointerEnd, true);
      document.removeEventListener('pointercancel', onPointerEnd, true);
      document.removeEventListener('scroll', cancelPress, true);
      document.removeEventListener('selectionchange', onSelectionChange);
      window.removeEventListener('blur', cancelPress);
    };
    const ownsTarget = (target: EventTarget | null): boolean =>
      target instanceof Element && target.closest('[data-context-menu]') === element;
    const isNestedControl = (target: EventTarget | null): boolean => {
      if (!(target instanceof Element)) return false;
      if (target.closest('[data-context-menu-ignore]')) return true;
      const control = target.closest(
        'summary, label, [aria-haspopup], [aria-pressed], [aria-expanded], [role="checkbox"], [role="switch"]',
      );
      return control !== null && control !== element && element.contains(control);
    };

    const onContextMenu = (event: MouseEvent): void => {
      if (
        event.defaultPrevented ||
        !ownsTarget(event.target) ||
        isEditableTarget(event.target) ||
        isNestedControl(event.target) ||
        hasSelectionWithin(element)
      )
        return;
      const touch =
        press !== null || (event instanceof PointerEvent && event.pointerType === 'touch');
      cancelPress();
      // The press that already opened this menu is still being held; Android now asks again.
      if (openedByPress) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      // A keyboard-raised menu (Windows sends one after Menu or Shift+F10) has no pointer position.
      const keyboard = event.clientX === 0 && event.clientY === 0;
      const anchor = keyboard
        ? elementAnchor()
        : { left: event.clientX, top: event.clientY, bottom: event.clientY };
      if (touch ? showForPress(anchor) : show(anchor)) {
        if (touch) {
          swallowClick = true;
          openedByPress = true;
        }
        event.preventDefault();
        // A nested target (a row inside a list that has its own menu) answers for itself.
        event.stopPropagation();
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      const asks = event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);
      if (
        !asks ||
        event.defaultPrevented ||
        !ownsTarget(event.target) ||
        isEditableTarget(event.target) ||
        isNestedControl(event.target) ||
        hasSelectionWithin(element)
      )
        return;
      if (show(elementAnchor())) {
        // Also stops the browser raising its own `contextmenu` for the same key.
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const onPointerDown = (event: PointerEvent): void => {
      swallowClick = false;
      openedByPress = false;
      if (
        event.pointerType !== 'touch' ||
        !event.isPrimary ||
        event.button !== 0 ||
        event.defaultPrevented ||
        !ownsTarget(event.target) ||
        isEditableTarget(event.target) ||
        isNestedControl(event.target) ||
        hasSelectionWithin(element) ||
        press !== null
      )
        return;
      cancelPress();
      const { clientX: x, clientY: y } = event;
      press = {
        pointerId: event.pointerId,
        x,
        y,
        timer: setTimeout(() => {
          cancelPress();
          if (hasSelectionWithin(element)) return;
          if (showForPress({ left: x, top: y, bottom: y })) {
            swallowClick = true;
            openedByPress = true;
          }
        }, LONG_PRESS_MS),
      };
      document.addEventListener('pointerdown', onOtherPointerDown, true);
      document.addEventListener('pointermove', onPointerMove, true);
      document.addEventListener('pointerup', onPointerEnd, true);
      document.addEventListener('pointercancel', onPointerEnd, true);
      document.addEventListener('scroll', cancelPress, true);
      document.addEventListener('selectionchange', onSelectionChange);
      window.addEventListener('blur', cancelPress);
    };
    const onOtherPointerDown = (event: PointerEvent): void => {
      if (press && event.pointerId !== press.pointerId) cancelPress();
    };
    const onPointerMove = (event: PointerEvent): void => {
      if (
        press?.pointerId === event.pointerId &&
        Math.hypot(event.clientX - press.x, event.clientY - press.y) > LONG_PRESS_SLOP
      )
        cancelPress();
    };
    const onPointerEnd = (event: PointerEvent): void => {
      if (press?.pointerId === event.pointerId) cancelPress();
    };
    const onSelectionChange = (): void => {
      if (hasSelectionWithin(element)) cancelPress();
    };
    // Captured on the target, so the tap that ends a long-press never reaches the row's own click
    // handler - React dispatches those from the root, after this has stopped the event.
    const onMouseDown = (event: MouseEvent): void => {
      if (!swallowClick) return;
      event.preventDefault();
      event.stopPropagation();
    };
    const onClick = (event: MouseEvent): void => {
      if (!swallowClick) return;
      swallowClick = false;
      event.preventDefault();
      event.stopPropagation();
    };

    element.addEventListener('contextmenu', onContextMenu);
    element.addEventListener('keydown', onKeyDown);
    element.addEventListener('pointerdown', onPointerDown);
    // A long press that becomes a drag belongs to the platform's drag, not to this menu.
    element.addEventListener('dragstart', cancelPress);
    element.addEventListener('mousedown', onMouseDown, { capture: true });
    element.addEventListener('click', onClick, { capture: true });
    return () => {
      cancelPress();
      element.removeEventListener('contextmenu', onContextMenu);
      element.removeEventListener('keydown', onKeyDown);
      element.removeEventListener('pointerdown', onPointerDown);
      element.removeEventListener('dragstart', cancelPress);
      element.removeEventListener('mousedown', onMouseDown, { capture: true });
      element.removeEventListener('click', onClick, { capture: true });
    };
  }, [marker]);

  return (
    <>
      {children({ 'data-context-menu': marker })}
      {/* Portalled: the target may sit in a structure that may own nothing but its own rows - a
          tablist, a tree, a grid - and a menu is none of those. The panel is fixed-positioned,
          so where it lives in the DOM changes nothing about where it appears. */}
      {open
        ? createPortal(
            <MenuPanel
              label={label}
              items={open.items}
              initial="first"
              tabOrigin={open.returnFocus}
              renderLink={renderLink}
              className={className}
              anchor={() => open.anchor}
              onClose={(restore) => {
                setOpen(null);
                if (!restore) return;
                const target = open.returnFocus;
                // A newly opened dialog needs the row as its invoker before its effect runs.
                if (target?.isConnected && document.activeElement?.closest('[role="menu"]')) {
                  target.focus({ preventScroll: true });
                }
                // A choice may remove its target or open an editor that has already taken focus.
                requestAnimationFrame(() => {
                  if (target?.isConnected === true && document.activeElement === document.body)
                    target.focus({ preventScroll: true });
                });
              }}
            />,
            open.host,
          )
        : null}
    </>
  );
}
