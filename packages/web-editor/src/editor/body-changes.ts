// Wake open review panels for notes, sheets and canvases. No document contents travel in
// the signal. Only Core can say which saved revision a review covers.
const changes = new EventTarget();

export function reportBodyChange(itemId: string): void {
  changes.dispatchEvent(new Event(itemId));
}

export function watchBodyChanges(itemId: string, refresh: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(refresh, 750);
  };
  changes.addEventListener(itemId, schedule);
  return () => {
    clearTimeout(timer);
    changes.removeEventListener(itemId, schedule);
  };
}
