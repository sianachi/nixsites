const pending = new Set<() => Promise<void>>();
/** An update may reload only after every mounted editor confirms its pending writes. */
export function registerPendingWork(flush: () => Promise<void>): () => void {
  pending.add(flush);
  return () => {
    pending.delete(flush);
  };
}
export async function flushPendingWork(): Promise<void> {
  const checking = new Set(pending);
  await Promise.all([...checking].map((flush) => flush()));
  for (const flush of pending) {
    if (!checking.has(flush)) throw new Error('A new editor opened while saving.');
  }
}

/** A draft with an explicit Save action cannot be flushed by an automatic update. */
export function guardUnsavedWork(): () => void {
  const warn = (event: BeforeUnloadEvent): void => {
    event.preventDefault();
  };
  window.addEventListener('beforeunload', warn);
  const release = registerPendingWork(() =>
    Promise.reject(new Error('There are unsaved changes.')),
  );
  return () => {
    release();
    window.removeEventListener('beforeunload', warn);
  };
}
