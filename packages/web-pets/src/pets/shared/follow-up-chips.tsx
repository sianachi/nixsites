import { Button, Text, focusRing } from '@nix/ui';
import type { ReactElement } from 'react';
import { Link } from 'react-router';
import { followUps } from './follow-ups';

/** Next steps under the latest reply. A page opens; anything else only fills the message box. */
export function FollowUpChips({
  reply,
  onPick,
}: {
  readonly reply: string;
  readonly onPick: (text: string) => void;
}): ReactElement | null {
  const steps = followUps(reply);
  if (steps.length === 0) return null;
  return (
    <div role="group" aria-label="Follow-up suggestions" className="flex min-w-0 flex-wrap gap-2">
      {steps.map((step) =>
        'href' in step ? (
          <Link
            key={step.href}
            to={step.href}
            className={`inline-flex min-h-(--control-md) max-w-full items-center rounded-md border border-divider px-3 transition-colors hover:bg-foreground/7 active:bg-foreground/10 any-pointer-coarse:min-h-(--control-lg) ${focusRing}`}
          >
            <Text as="span" variant="bodySmall" className="truncate">
              {step.label}
            </Text>
          </Link>
        ) : (
          <Button
            key={step.label}
            variant="secondary"
            onClick={() => {
              onPick(step.text);
            }}
          >
            {step.label}
          </Button>
        ),
      )}
    </div>
  );
}
