import type { PetProfile } from '@nix/api-client';
import { Icon, Text } from '@nix/ui';
import { Check } from 'lucide-react';
import type { ReactElement } from 'react';

import { petCatalog } from './catalog';

export function PetPortraitChoice({
  group,
  name,
  appearance,
  checked,
  onSelect,
}: {
  readonly group: string;
  readonly name: string;
  readonly appearance: PetProfile['appearance'];
  readonly checked: boolean;
  readonly onSelect: () => void;
}): ReactElement {
  const index = petCatalog.findIndex((entry) => entry.appearance === appearance);
  // gallery.webp holds one idle frame per catalog entry, in catalog order.
  const portraitStyle = {
    backgroundImage: 'url(/pets/gallery.webp)',
    backgroundSize: `${String(petCatalog.length * 100)}% 100%`,
    backgroundPosition: `${String((index * 100) / (petCatalog.length - 1))}% 0`,
  };
  return (
    <label className="relative flex min-w-0 cursor-pointer flex-col items-center gap-1 rounded-md border border-divider bg-surface p-1 text-center hover:border-accent has-checked:border-accent has-checked:bg-accent/10 has-focus-visible:outline-2 has-focus-visible:outline-accent">
      <input type="radio" className="sr-only" name={group} checked={checked} onChange={onSelect} />
      <span aria-hidden className="size-14 shrink-0 bg-no-repeat" style={portraitStyle} />
      <Text as="span" variant="caption" className="wrap-anywhere">
        {name}
      </Text>
      {checked ? (
        <span className="absolute right-1 top-1 text-accent-text" aria-hidden>
          <Icon icon={Check} size="sm" />
        </span>
      ) : null}
    </label>
  );
}
