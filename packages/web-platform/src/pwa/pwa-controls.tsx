import { Text } from '@nix/ui';
import { useEffect, useState, type ReactNode } from 'react';

export function PwaControls(): ReactNode {
  const [offline, setOffline] = useState(!navigator.onLine);
  useEffect(() => {
    const online = (): void => {
      setOffline(false);
    };
    const offlineNow = (): void => {
      setOffline(true);
    };
    window.addEventListener('online', online);
    window.addEventListener('offline', offlineNow);
    return () => {
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offlineNow);
    };
  }, []);
  useEffect(() => {
    const updateTheme = (): void => {
      const app = document.querySelector('#root > div');
      const meta = document.querySelector('meta[name="theme-color"]');
      if (app && meta) meta.setAttribute('content', getComputedStyle(app).backgroundColor);
    };
    const observer = new MutationObserver(updateTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', updateTheme);
    updateTheme();
    return () => {
      observer.disconnect();
      media.removeEventListener('change', updateTheme);
    };
  }, []);
  if (!offline) return null;
  return (
    <aside
      aria-label="App status"
      className="flex min-h-(--control-lg) shrink-0 flex-wrap items-center justify-between gap-x-2 border-t border-divider bg-background px-3"
    >
      <Text variant="caption" role="status">
        Offline. Open notes saved on this device. Changes sync when you reconnect.
      </Text>
    </aside>
  );
}
