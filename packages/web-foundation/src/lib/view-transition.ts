/**
 * Runs a navigation inside a view transition, so the page crossfades from what was showing to
 * what replaces it instead of cutting - the browser's own default animation, with no stylesheet of
 * ours involved.
 *
 * **Why the callback waits for a commit signal.** The browser snapshots the old page, runs the
 * callback, and snapshots the new page once the callback's promise settles. The router applies a
 * navigation as a React transition, which `flushSync` cannot hurry, so a callback that returned as
 * soon as it had asked to navigate would photograph the old page twice and crossfade it into
 * itself. Instead the promise settles when the shell reports the new location has committed
 * (`viewCommitted`, from a layout effect keyed on the location), or after `COMMIT_TIMEOUT_MS` for
 * a change that commits no new location - so a transition can end early, never hang the page.
 *
 * Skipped - the update simply runs - where the browser has no view transitions, and where the
 * person has asked for reduced motion.
 */

const COMMIT_TIMEOUT_MS = 250;

let settlePending: (() => void) | null = null;

/** The step back a closing overlay asked for, until the browser has taken it. */
let steppingBack: Promise<void> | null = null;

/**
 * Steps back past a closing overlay's own history entry. The browser takes the step later, and an
 * address pushed before then is the one it steps back from, which would undo that navigation - so
 * a navigation in a view transition waits for it.
 */
export function stepBack(): void {
  const step = new Promise<void>((resolve) => {
    const settle = (): void => {
      clearTimeout(timer);
      window.removeEventListener('popstate', settle);
      if (steppingBack === step) steppingBack = null;
      resolve();
    };
    // A step the browser refuses never reports back; the navigation must still happen.
    const timer = setTimeout(settle, 1_000);
    window.addEventListener('popstate', settle);
  });
  steppingBack = step;
  window.history.back();
}

/** Called by the shell once a new location has committed, ending the transition waiting on it. */
export function viewCommitted(): void {
  const settle = settlePending;
  settlePending = null;
  settle?.();
}

export function withViewTransition(update: () => void): ViewTransition | undefined {
  const reduced =
    typeof globalThis.matchMedia === 'function' &&
    globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (typeof document.startViewTransition !== 'function' || reduced) {
    update();
    return;
  }
  const transition = document.startViewTransition(
    () =>
      new Promise<void>((resolve) => {
        // A transition still waiting is superseded by this one; let it finish now.
        viewCommitted();
        const timer = setTimeout(settle, COMMIT_TIMEOUT_MS);
        function settle(): void {
          clearTimeout(timer);
          if (settlePending === settle) settlePending = null;
          resolve();
        }
        settlePending = settle;
        // The browser runs this a frame later, when the drawer the click closed may still be
        // stepping back through history.
        if (steppingBack === null) update();
        else void steppingBack.then(update);
      }),
  );
  // A newer transition can skip the animation while its state change still completes.
  void transition.ready.catch(() => undefined);
  return transition;
}
