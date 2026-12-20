import { Avatar, cn } from '@nix/ui';
import type { ReactNode } from 'react';

import type { Item } from '@nix/web-collections/core/container-model';
import { useMember } from '@nix/web-collections/properties/member-directory';
import { priorityLabel } from '@nix/web-collections/properties/priority-levels';

import type { BoardFields } from './board-fields';

const DOT = ['bg-accent', 'bg-accent/60', 'bg-muted', 'bg-divider'] as const;

/** A quiet priority dot and the owner's initials; each says its meaning in text for assistive tech. */
export function BoardFaces(props: {
  readonly item: Item;
  readonly fields: BoardFields;
}): ReactNode {
  const { item, fields } = props;
  const priority = fields.priority === null ? null : item.properties[fields.priority.key];
  const owner = fields.owner === null ? null : item.properties[fields.owner.key];

  let dot: { readonly label: string; readonly tone: string } | null = null;
  if (typeof priority === 'number') {
    dot = {
      label: priorityLabel(priority),
      tone: DOT[Math.min(Math.max(priority, 1), 4) - 1] ?? DOT[3],
    };
  } else if (typeof priority === 'string' && priority !== '') {
    dot = { label: priority, tone: /^(urgent|high)$/i.test(priority) ? DOT[0] : DOT[2] };
  }
  if (dot === null && typeof owner !== 'string') return null;
  if (dot === null && owner === '') return null;

  return (
    <span className="flex shrink-0 items-center gap-1.5 self-center">
      {dot === null ? null : (
        <span
          role="img"
          aria-label={`Priority ${dot.label}`}
          title={`Priority ${dot.label}`}
          className={cn('size-2 rounded-full', dot.tone)}
        />
      )}
      {typeof owner === 'string' && owner !== '' ? (
        fields.owner?.type === 'assignee' ? (
          <AssigneeFace id={owner} />
        ) : (
          <Avatar name={owner} labelled />
        )
      ) : null}
    </span>
  );
}

function AssigneeFace(props: { readonly id: string }): ReactNode {
  const member = useMember(props.id);
  // Without a resolved name there are no honest initials to show.
  return member.status === 'ready' && member.name !== null ? (
    <Avatar name={member.name} labelled />
  ) : null;
}
