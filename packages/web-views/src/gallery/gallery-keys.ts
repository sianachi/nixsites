/** The title button of every card on screen, in reading order. */
export const CARD_BUTTON = '[data-item-id] h3 button';

/**
 * Where an arrow key, Home or End takes focus from `current`, by where cards sit on screen so it
 * follows the grid's columns whatever the card size. Null when there is nowhere to go.
 */
export function nextCardButton(
  key: string,
  buttons: readonly HTMLElement[],
  current: HTMLElement,
): HTMLElement | null {
  const index = buttons.indexOf(current);
  if (index < 0) return null;
  if (key === 'Home') return buttons[0] ?? null;
  if (key === 'End') return buttons[buttons.length - 1] ?? null;
  if (key === 'ArrowLeft') return buttons[index - 1] ?? null;
  if (key === 'ArrowRight') return buttons[index + 1] ?? null;

  const from = current.getBoundingClientRect();
  const down = key === 'ArrowDown';
  const rows = buttons
    .map((button) => ({ button, rect: button.getBoundingClientRect() }))
    .filter(({ rect }) => (down ? rect.top > from.top + 1 : rect.top < from.top - 1));
  if (rows.length === 0) return null;
  // The nearest row first, then the card in it whose centre is closest to this one's.
  const rowTop = down
    ? Math.min(...rows.map(({ rect }) => rect.top))
    : Math.max(...rows.map(({ rect }) => rect.top));
  const centre = from.left + from.width / 2;
  let best: { button: HTMLElement; gap: number } | null = null;
  for (const { button, rect } of rows) {
    if (rect.top !== rowTop) continue;
    const gap = Math.abs(rect.left + rect.width / 2 - centre);
    if (best === null || gap < best.gap) best = { button, gap };
  }
  return best?.button ?? null;
}
