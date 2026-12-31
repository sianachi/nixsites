import { Button, Icon, Popover, Text } from '@nix/ui';
import { ChevronDown } from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';

/** The one line that says what the companion can see, and opens the choices when there are any. */
export function UsingControl({
  summary,
  onOpenChange,
  open,
  children,
}: {
  readonly summary: string;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly children?: ReactNode;
}): ReactElement {
  const line = (
    <Text as="span" variant="caption" tone="muted" className="min-w-0 truncate">
      Using: {summary}
    </Text>
  );
  if (!children) return <div className="flex min-w-0 px-2">{line}</div>;
  return (
    <Popover
      label="What your companion can see"
      className="w-80"
      {...(open === undefined ? {} : { open })}
      {...(onOpenChange === undefined ? {} : { onOpenChange })}
      trigger={(trigger) => (
        <Button
          {...trigger}
          variant="subtle"
          className="max-w-full px-2"
          title="Change what is used"
        >
          {line}
          <Icon icon={ChevronDown} size="sm" className="shrink-0 text-muted" />
        </Button>
      )}
    >
      {children}
    </Popover>
  );
}
