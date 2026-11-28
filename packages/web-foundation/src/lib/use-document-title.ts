import { useEffect } from 'react';

/** Sets the tab title to "<parts> – Nix" (WCAG 2.4.2) and puts the previous title back on unmount. */
export function useDocumentTitle(...parts: readonly (string | undefined)[]): void {
  const title = [
    ...parts.filter((part): part is string => part !== undefined && part !== ''),
    'Nix',
  ].join(' – ');
  useEffect(() => {
    const before = document.title;
    document.title = title;
    return () => {
      document.title = before;
    };
  }, [title]);
}
