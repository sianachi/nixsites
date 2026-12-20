import { useAiConfigured } from '@nix/web-platform/api/use-ai-configured';
import { usePetSettings } from '@nix/web-platform/api/use-pet-settings';

/**
 * Whether the writing assistance in the note editor is on offer.
 *
 * It is on only when AI is configured and the person has switched inline writing on.
 */
export function useInlineAiAvailable(): boolean {
  const configured = useAiConfigured();
  const { saved } = usePetSettings();
  return configured && saved?.settings.inlineWriting === true;
}
