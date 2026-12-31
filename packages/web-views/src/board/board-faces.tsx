import { Avatar, Icon } from '@nix/ui';
import { Flag } from 'lucide-react';
import type { ReactNode } from 'react';

import type { Item } from '@nix/web-collections/core/container-model';
import { useMember } from '@nix/web-collections/properties/member-directory';
import { isHighPriorityValue } from '@nix/web-collections/properties/property-value-display';
import { priorityLabel } from '@nix/web-collections/properties/priority-levels';

import type { BoardFields } from './board-fields';

/**
 * A priority flag and the owner's initials; each says its meaning in text for assistive tech. A flag
 * and not a dot, because a dot on a board is a status. Left out when the card lists its priority.
 */
export function BoardFaces(props: {
  readonly item: Item;
  readonly fields: BoardFields;
  readonly priorityListed: boolean;
}): ReactNode {
  const { item, fields, priorityListed } = props;
  const priority =
    fields.priority === null || priorityListed ? null : item.properties[fields.priority.key];
  const owner = fields.owner === null ? null : item.properties[fields.owner.key];

  const label =
    typeof priority === 'number'
      ? priorityLabel(priority)
      : typeof priority === 'string' && priority !== ''
        ? priority
        : null;
  if (label === null && (typeof owner !== 'string' || owner === '')) return null;

  return (
    <span className="flex shrink-0 items-center gap-1.5 self-center">
      {label === null ? null : (
        <span role="img" aria-label={`Priority ${label}`} title={`Priority ${label}`}>
          <Icon
            icon={Flag}
            size="sm"
            className={
              isHighPriorityValue(priority) ? 'fill-current text-foreground' : 'text-muted'
            }
          />
        </span>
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
