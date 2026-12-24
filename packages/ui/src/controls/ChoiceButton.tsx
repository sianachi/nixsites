import { ChevronRight, type LucideIcon } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { Icon } from '../primitives/Icon';
import { Text } from '../primitives/Text';
import { Button, type ButtonProps } from './Button';

/** A single action with a picture and a short explanation. The whole row is one tab stop. */
export function ChoiceButton({
  label,
  detail,
  illustration,
  indicator = ChevronRight,
  className,
  ...props
}: Omit<ButtonProps, 'variant' | 'children' | 'fullWidth' | 'aria-describedby'> & {
  readonly label: string;
  readonly detail: string;
  readonly illustration: ReactNode;
  readonly indicator?: LucideIcon;
}): ReactNode {
  const description = useId();
  return (
    <Button
      variant="secondary"
      aria-label={label}
      aria-describedby={description}
      {...props}
      className={cn(
        'h-auto min-h-(--control-lg) min-w-0 justify-start gap-3 rounded-card border-divider bg-surface-raised bg-linear-to-br from-accent/5 to-transparent p-3 text-left whitespace-normal hover:border-accent active:bg-accent/15 any-pointer-coarse:h-auto',
        className,
      )}
    >
      <span aria-hidden="true" className="grid w-16 shrink-0 place-items-center text-accent-text">
        {illustration}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1 wrap-anywhere">
        <Text as="span" variant="bodySmall" className="font-semibold">
          {label}
        </Text>
        <Text id={description} as="span" variant="note" tone="muted">
          {props['aria-label'] && props['aria-label'] !== label ? (
            <span className="sr-only">{label}. </span>
          ) : null}
          {detail}
        </Text>
      </span>
      <Icon icon={indicator} size="sm" className="shrink-0 text-muted" />
    </Button>
  );
}
