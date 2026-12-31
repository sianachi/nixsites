import { isNixApiError, pets } from '@nix/api-client';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useState, type ReactElement } from 'react';
import { UndoChange } from './undo-change';

/** The fact a completed `remember` saved, or undefined when it saved nothing new. */
function rememberedFact(result: string): { text: string; id?: string } | undefined {
  try {
    const parsed = JSON.parse(result) as {
      remembered?: unknown;
      alreadyKnown?: unknown;
      memoryId?: unknown;
    };
    if (typeof parsed.remembered !== 'string' || parsed.alreadyKnown === true) return undefined;
    if (parsed.memoryId === undefined) return { text: parsed.remembered };
    if (typeof parsed.memoryId === 'string')
      return { text: parsed.remembered, id: parsed.memoryId };
  } catch {
    return undefined;
  }
  return undefined;
}

const failure = 'Could not confirm removal. Review the fact in Settings > AI > Memory.';

/**
 * Undo for a memory the pet saved without asking: the owner may not have meant it, or the pet may
 * have been steered by something it read, so the fact can be dropped right where it appeared.
 */
export function ForgetMemory({ result }: { readonly result: string }): ReactElement | null {
  const client = useApiClient();
  const fact = rememberedFact(result);
  const [reason, setReason] = useState(failure);
  if (fact === undefined) return null;

  async function forget(text: string, id?: string): Promise<void> {
    setReason(failure);
    let target = id;
    for (let attempt = 0; ; attempt += 1) {
      const { revision, settings } = await client.query(pets.settings(), { forceRefresh: true });
      const known = settings.memories ?? [];
      // Older receipts had only the wording. Pin a unique exact match across a revision retry.
      if (target === undefined) {
        const matches = known.filter((memory) => memory.text === text);
        if (matches.length === 1) target = matches[0]?.id;
      }
      const current = known.find((memory) => memory.id === target);
      if (!current) throw new Error(failure);
      if (current.text !== text) {
        setReason(
          'This memory changed to “' + current.text + '”. Review it in Settings > AI > Memory.',
        );
        throw new Error(failure);
      }
      const memories = known.filter((memory) => memory.id !== target);
      try {
        const saved = await client.execute(pets.saveSettings(revision, { ...settings, memories }));
        if (
          !saved.settings.memories ||
          saved.settings.memories.some((memory) => memory.id === target)
        )
          throw new Error(failure);
        break;
      } catch (error) {
        if (attempt > 0 || !isNixApiError(error) || error.status !== 409) throw error;
      }
    }
    window.dispatchEvent(new Event('nix-pet-settings-changed'));
  }

  return (
    <UndoChange
      what={fact.text}
      doneLabel="Forgotten"
      failure={reason}
      undo={() => forget(fact.text, fact.id)}
    />
  );
}
