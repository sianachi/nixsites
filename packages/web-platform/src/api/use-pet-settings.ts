import {
  isCanceledError,
  isNixApiError,
  pets,
  type PetConnection,
  type PetSettings,
  type PetSettingsResponse,
} from '@nix/api-client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useApiClient } from './api-client-provider';
import { isAborted } from '@nix/web-foundation/lib/guards';
import { readAccountSetting } from './account-settings';

interface PetSettingsState {
  readonly saved: PetSettingsResponse | null;
  readonly connection: PetConnection | null;
  readonly error: string | null;
  readonly loading: boolean;
  readonly saving: boolean;
  readonly save: (settings: PetSettings) => Promise<PetSettingsResponse | null>;
  readonly reload: () => void;
}

// Cancellation can change while a request is awaiting I/O.
export function usePetSettings(): PetSettingsState {
  const client = useApiClient();
  const [saved, setSaved] = useState<PetSettingsResponse | null>(null);
  const [connection, setConnection] = useState<PetConnection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const savingRef = useRef(false);
  const lifetime = useRef<AbortController | null>(null);

  const load = useCallback(
    async (signal: AbortSignal, reuse = false) => {
      setLoading(true);
      setError(null);
      try {
        const settings = await readAccountSetting(client, pets.settings(), signal, reuse);
        if (signal.aborted) return;
        setSaved((current) =>
          current === null || settings.revision >= current.revision ? settings : current,
        );
        setConnection(null);
      } catch (cause) {
        if (signal.aborted || isCanceledError(cause)) return;
        setError('Companion settings could not be loaded. Check your connection and try again.');
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    },
    [client],
  );

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    const changed = () => {
      if (!controller.signal.aborted) void load(controller.signal);
    };
    window.addEventListener('nix-pet-settings-changed', changed);
    window.addEventListener('focus', changed);
    const unsubscribe = client.cache.subscribeInvalidation((prefix) => {
      if (prefix[0] === 'me' && prefix[1] === 'pets' && prefix[2] === 'settings') changed();
    });
    queueMicrotask(() => {
      if (!controller.signal.aborted) void load(controller.signal, true);
    });
    return () => {
      controller.abort();
      unsubscribe();
      window.removeEventListener('focus', changed);
      window.removeEventListener('nix-pet-settings-changed', changed);
    };
  }, [load, client]);

  async function save(settings: PetSettings): Promise<PetSettingsResponse | null> {
    const controller = lifetime.current;
    if (saved === null || savingRef.current || !controller || isAborted(controller.signal))
      return null;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      const response = await client.execute(pets.saveSettings(saved.revision, settings), {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return null;
      setSaved((current) =>
        current === null || response.revision >= current.revision ? response : current,
      );
      window.dispatchEvent(new Event('nix-pet-settings-changed'));
      return response;
    } catch (cause) {
      if (controller.signal.aborted || isCanceledError(cause)) return null;
      setError(
        isNixApiError(cause) && cause.status === 409
          ? 'Your companions changed on another device. Reload saved settings before saving again.'
          : 'The save could not be confirmed. Reload saved settings before trying again.',
      );
      return null;
    } finally {
      savingRef.current = false;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return {
    saved,
    connection,
    error,
    loading,
    saving,
    save,
    reload: () => {
      if (lifetime.current && !lifetime.current.signal.aborted) void load(lifetime.current.signal);
    },
  };
}
