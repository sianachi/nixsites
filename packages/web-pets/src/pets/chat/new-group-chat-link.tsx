import { Icon, Text, focusRing } from '@nix/ui';
import { MessagesSquare } from 'lucide-react';
import type { ReactElement } from 'react';
import { Link } from 'react-router';

export function NewGroupChatLink({ workspaceId }: { readonly workspaceId: string }): ReactElement {
  return (
    <Link
      to={`/w/${workspaceId}/pet/group/new`}
      title="New group chat"
      className={`inline-flex min-h-(--control-md) min-w-(--control-md) shrink-0 items-center justify-center gap-1 rounded-md text-foreground hover:bg-foreground/7 any-pointer-coarse:min-h-(--control-lg) any-pointer-coarse:min-w-(--control-lg) ${focusRing}`}
    >
      <Icon icon={MessagesSquare} size="sm" />
      <Text as="span" variant="note" className="sr-only @md:not-sr-only">
        New group chat
      </Text>
    </Link>
  );
}
