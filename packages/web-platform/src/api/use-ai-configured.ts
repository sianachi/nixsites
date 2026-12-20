import { usePetSettings } from './use-pet-settings';

/** Whether AI is configured for this person: pet settings are on and an active pet exists. False
 * while the settings load, so nothing AI-related flashes in and out the wrong way round. */
export function useAiConfigured(): boolean {
  const { saved } = usePetSettings();
  const settings = saved?.settings;
  return (
    settings?.enabled === true &&
    settings.profiles.some((profile) => profile.id === settings.activePetId)
  );
}
