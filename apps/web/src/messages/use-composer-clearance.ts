import { useLayoutEffect, type RefObject } from 'react';

const composers = new Set<HTMLElement>();

function publishClearance(): void {
  let clearance = 0;
  for (const footer of composers) {
    const rect = footer.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0 && rect.bottom > 0)
      clearance = Math.max(clearance, window.innerHeight - rect.top);
  }
  const style = document.documentElement.style;
  const property = '--message-composer-clearance';
  const next = clearance > 0 ? `${String(clearance)}px` : '';
  if (style.getPropertyValue(property) === next) return;
  if (next === '') style.removeProperty(property);
  else style.setProperty(property, next);
  window.dispatchEvent(new Event('nix-message-composer-resized'));
}

export function useComposerClearance(
  composer: RefObject<HTMLElement | null>,
  enabled = true,
): void {
  useLayoutEffect(() => {
    const node = enabled ? composer.current : null;
    if (!node) return;
    composers.add(node);
    const measure = (): void => {
      publishClearance();
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(node);
    if (node.parentElement) observer?.observe(node.parentElement);
    const viewport = window.visualViewport;
    viewport?.addEventListener('resize', measure);
    viewport?.addEventListener('scroll', measure);
    window.addEventListener('resize', measure);
    window.addEventListener('nix-mobile-nav-resized', measure);
    measure();
    return () => {
      composers.delete(node);
      observer?.disconnect();
      viewport?.removeEventListener('resize', measure);
      viewport?.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
      window.removeEventListener('nix-mobile-nav-resized', measure);
      measure();
    };
  }, [composer, enabled]);
}
