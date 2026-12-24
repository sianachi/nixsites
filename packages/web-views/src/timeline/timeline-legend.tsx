import { Text, cn } from '@nix/ui';
import type { ReactNode } from 'react';

import { viewColour } from '../core/view-colour';
import { canBeDone, type TimelineFields } from './timeline-fields';

function Entry({ swatch, label }: { readonly swatch: string; readonly label: string }): ReactNode {
  return (
    <li className="flex items-center gap-1">
      <span aria-hidden="true" className={cn('size-2.5 rounded-sm', swatch)} />
      <Text variant="caption" as="span" tone="muted">
        {label}
      </Text>
    </li>
  );
}

/** What the bar tints mean: each status option, then finished and late. The bars say it in words too. */
export function TimelineLegend({ fields }: { readonly fields: TimelineFields }): ReactNode {
  const options = fields.status?.options ?? [];
  if (options.length === 0 && !canBeDone(fields)) return null;
  return (
    <ul aria-label="Bar colours" className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {options.map((option, index) => (
        <Entry key={option} swatch={viewColour(index).dot} label={option} />
      ))}
      {canBeDone(fields) ? (
        <>
          <Entry swatch="bg-foreground/25" label="Done (struck through)" />
          <Entry swatch="bg-danger" label="Late" />
        </>
      ) : null}
    </ul>
  );
}
