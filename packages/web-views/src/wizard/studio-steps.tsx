import { Icon, Text, cn, focusRingInset } from '@nix/ui';
import { Check } from 'lucide-react';
import type { ReactNode } from 'react';

interface Step {
  readonly label: string;
  readonly detail: string;
  readonly hint?: string;
  readonly accessibleDetail?: string;
}

/** Use the same step controls at every width, keeping room beside the form for its preview. */
export function StudioSteps({
  label,
  steps,
  current,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly steps: readonly Step[];
  readonly current: number;
  readonly disabled: boolean;
  readonly onChange: (step: number) => void;
}): ReactNode {
  return (
    <nav
      aria-label={label}
      className="min-w-0 shrink-0 border-b border-divider p-2 group-data-[keyboard-visible]/workspace:hidden"
    >
      <ol className="mx-auto grid max-w-4xl auto-cols-fr grid-flow-col gap-1 @lg/studio:gap-2">
        {steps.map(({ label, detail, hint, accessibleDetail }, index) => (
          <li key={label} className="min-w-0">
            <button
              type="button"
              aria-current={index === current ? 'step' : undefined}
              aria-label={`${label}: ${accessibleDetail ?? detail}`}
              disabled={disabled}
              onClick={() => {
                onChange(index);
              }}
              className={cn(
                'flex min-h-(--control-lg) w-full items-center justify-center gap-2 rounded-card border p-1.5 text-left disabled:opacity-60 motion-safe:transition-colors @2xl/studio:justify-start @2xl/studio:px-3',
                steps.length > 2 && '@max-sm/studio:flex-col @max-sm/studio:gap-1',
                index === current
                  ? 'border-accent/40 bg-accent/10'
                  : 'border-transparent enabled:hover:bg-foreground/5 enabled:active:bg-foreground/10',
                focusRingInset,
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'grid size-6 shrink-0 place-items-center rounded-full',
                  index === current
                    ? 'bg-accent-fill text-background'
                    : index < current
                      ? 'bg-accent/15 text-accent-text'
                      : 'border border-divider bg-surface-raised',
                )}
              >
                {index < current ? (
                  <Icon icon={Check} size="sm" />
                ) : (
                  <Text variant="note" as="span" className="font-semibold text-inherit">
                    {index + 1}
                  </Text>
                )}
              </span>
              <span className="min-w-0 max-w-full">
                <Text
                  variant="bodySmall"
                  as="span"
                  className="block max-w-full truncate font-semibold"
                >
                  {label}
                </Text>
                <Text
                  variant="note"
                  as="span"
                  tone={index === current ? 'default' : 'muted'}
                  className="hidden max-w-full truncate @2xl/studio:block"
                >
                  {hint ?? detail}
                </Text>
              </span>
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}
