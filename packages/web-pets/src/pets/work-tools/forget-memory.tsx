import { isNixApiError, pets } from '@nix/api-client';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import type { ReactElement } from 'react';
import { UndoChange } from './undo-change';

/** The fact a completed `remember` saved, or undefined when it saved nothing new. */
export function rememberedFact(result: string): string | undefined {
  try {
    const parsed = JSON.parse(result) as { remembered?: unknown; alreadyKnown?: unknown };
    return typeof parsed.remembered === 'string' && parsed.alreadyKnown !== true
      ? parsed.remembered
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Undo for a memory the pet saved without asking: the owner may not have meant it, or the pet may
 * have been steered by something it read, so the fact can be dropped right where it appeared.
 */
export function ForgetMemory({ result }: { readonly result: string }): ReactElement | null {
  const client = useApiClient();
  const fact = rememberedFact(result);
  if (fact === undefined) return null;

  async function forget(text: string): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      const { revision, settings } = await client.query(pets.settings(), { forceRefresh: true });
      const memories = (settings.memories ?? []).filter(
        (memory) => memory.text.toLowerCase() !== text.toLowerCase(),
      );
      try {
        await client.execute(pets.saveSettings(revision, { ...settings, memories }));
        break;
      } catch (error) {
        if (attempt > 0 || !isNixApiError(error) || error.status !== 409) throw error;
      }
    }
    window.dispatchEvent(new Event('nix-pet-settings-changed'));
  }

  return (
    <UndoChange
      what={fact}
      doneLabel="Forgotten"
      failure="It could not be forgotten here. Remove it in Settings > AI > Memory."
      undo={() => forget(fact)}
    />
  );
}
