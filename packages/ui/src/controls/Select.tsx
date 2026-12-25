import { ChevronDown } from 'lucide-react';
import { type ComponentPropsWithRef, type ReactNode } from 'react';

import { blueprintFrame } from '../primitives/Blueprint';
import { Icon } from '../primitives/Icon';
import { disabledState, fieldFocus, focusRing } from '../primitives/interaction';
import { cn } from '../lib/cn';

/**
 * <Select> - one choice from a list, on the platform's own `<select>`.
 *
 * **A native element rather than a built one.** A custom listbox owes typeahead, arrow keys, page
 * up and down, home and end, an escape that restores the previous value, a popover that flips when
 * it would fall off the screen, and correct behaviour under a screen reader in every combination of
 * those. The platform has all of it, and on a phone it opens the system picker, which is the
 * control people already know. What is lost is the ability to put an icon beside an option, which
 * nothing here needs.
 *
 * It exists because four places had hand-written one: the schema editor twice, the view editor, and
 * the property panel - each with its own copy of the same class string, and each free to drift.
 *
 * The frame, height, focus ring and disabled treatment are `<Input>`'s, deliberately: a select and
 * a text field standing next to each other in a form that did not agree on their height is the
 * thing this package exists to prevent. That includes the coarse-pointer growth to
 * `--control-lg`: the two are meant to share a height on every pointer, not just a fine one.
 */

export interface SelectProps extends Omit<ComponentPropsWithRef<'select'>, 'style' | 'size'> {
  /** The options. Rendered as children so a caller can group or disable them. */
  readonly children: ReactNode;
  /** Layout classes go on the wrapper. Control-specific sizing and focus belong on the native field. */
  readonly controlClassName?: string;
  /** Table cells already provide the field boundary. */
  readonly density?: 'field' | 'cell';
}

export function Select({
  children,
  className,
  controlClassName,
  density = 'field',
  ...rest
}: SelectProps): ReactNode {
  const cell = density === 'cell';
  return (
    <span className={cn('relative inline-flex w-full min-w-0 items-center', className)}>
      <select
        {...rest}
        className={cn(
          'peer w-full min-w-0 border font-body text-md text-foreground any-pointer-coarse:h-(--control-lg) any-pointer-coarse:text-lg',
          cell
            ? ['border-transparent bg-transparent px-2 py-1', focusRing]
            : [blueprintFrame, 'h-(--control-md) border-muted bg-background px-3', fieldFocus],
          !rest.multiple && [
            'cursor-pointer appearance-none truncate forced-colors:appearance-auto forced-colors:pe-3',
            cell ? 'pe-8' : 'pe-10',
          ],
          'transition-colors enabled:hover:border-foreground enabled:active:border-accent aria-invalid:border-foreground',
          disabledState,
          controlClassName,
        )}
      >
        {children}
      </select>
      {!rest.multiple && (
        <Icon
          icon={ChevronDown}
          size="sm"
          className={cn(
            'pointer-events-none absolute text-muted peer-disabled:opacity-45 peer-focus-visible:text-accent-text forced-colors:hidden',
            cell ? 'end-2' : 'end-3',
          )}
        />
      )}
    </span>
  );
}
