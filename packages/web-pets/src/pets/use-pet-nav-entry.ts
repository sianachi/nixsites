import { useNarrowViewport } from '@nix/web-foundation/layout/viewport';
import { usePetAttention, type PetAttention } from './pet-attention';
import { pageIsAvailable } from './pet-surface';
import { useAiConfigured } from '@nix/web-platform/api/use-ai-configured';
import { usePetSettings } from '@nix/web-platform/api/use-pet-settings';
import { usePetSurface } from './use-pet-surface';

/** The navigation destination for the pet page, or null while there should be none: the
 * companion is off, has no active pet, or this device's surface preference does not offer a page
 * at this width. Named for the pet, since the destination is that one conversation. `attention`
 * is set while the pet has no floating launcher and is waiting on its owner. */
export function usePetNavEntry(): {
  readonly label: string;
  readonly attention: PetAttention | null;
} | null {
  const aiConfigured = useAiConfigured();
  const { saved } = usePetSettings();
  const surface = usePetSurface();
  const narrow = useNarrowViewport();
  const attention = usePetAttention();
  const pet = saved?.settings.profiles.find((profile) => profile.id === saved.settings.activePetId);
  if (!aiConfigured || !pet || !pageIsAvailable(surface, narrow)) return null;
  return { label: pet.name, attention };
}
