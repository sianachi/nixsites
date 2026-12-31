import type { PetProfile } from '@nix/api-client';
import { Text } from '@nix/ui';
import type { ReactElement, ReactNode } from 'react';
import { PetAvatar } from '../pet-avatar';

/** Who a reply is from: the same face and name in the panel and on a chat's own page. */
export function ChatByline({
  name,
  appearance,
  children,
}: {
  readonly name: string;
  readonly appearance?: PetProfile['appearance'] | undefined;
  readonly children?: ReactNode;
}): ReactElement {
  return (
    <div className="flex items-center gap-2">
      <PetAvatar label="" appearance={appearance ?? 'owl'} size="header" motion="reduced" />
      <Text as="span" variant="bodySmall" className="font-semibold">
        {name}
      </Text>
      {children}
    </div>
  );
}
