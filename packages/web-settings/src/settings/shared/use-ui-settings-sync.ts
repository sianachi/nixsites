import { useEffect } from 'react';

import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { hydrateUiSettings, resetUiSettingsSync } from '@nix/web-foundation/lib/ui-settings-sync';

/** Reads the account's synced interface settings once the shell knows who is signed in. */
export function useUiSettingsSync(principalId: string | undefined): void {
  const client = useApiClient();
  useEffect(() => {
    if (principalId === undefined) return;
    const controller = new AbortController();
    void hydrateUiSettings(client, principalId, controller.signal);
    return () => {
      controller.abort();
      resetUiSettingsSync();
    };
  }, [client, principalId]);
}
