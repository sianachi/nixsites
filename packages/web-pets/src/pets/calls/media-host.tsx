import { useLayoutKind, useMediaQuery } from '@nix/web-foundation/layout/viewport';
import type { PetProfile } from '@nix/api-client';
import { Button, Text } from '@nix/ui';
import { createPortal } from 'react-dom';
import {
  createContext,
  lazy,
  Suspense,
  useContext,
  useLayoutEffect,
  type RefCallback,
  useState,
  useRef,
  useCallback,
  type ReactNode,
} from 'react';

export interface CallLaunch {
  kind: 'call';
  pet: PetProfile;
  memoryMode: 'off' | 'ask' | 'always';
  workspaceAccess: boolean;
  applyWithoutAsking: boolean;
  held: boolean;
  scope?: { rootItemId: string; readOnly: boolean };
}
type Launcher = (next: CallLaunch, source?: HTMLElement) => void;
const MediaContext = createContext<Launcher | null>(null);
export function useMediaLauncher(): Launcher | null {
  return useContext(MediaContext);
}
const Panel = lazy(() => import('./media-panel'));

const DialogTarget = createContext<RefCallback<HTMLDivElement> | null>(null);

/** The browser makes everything outside a native workspace dialog inert. */
export function DialogCallControls(): ReactNode {
  const target = useContext(DialogTarget);
  return target ? <div className="contents" ref={target} /> : null;
}

function CallLayer({
  dialog,
  children,
}: {
  readonly dialog: HTMLDivElement | null;
  readonly children: ReactNode;
}): ReactNode {
  const home = useRef<HTMLDivElement>(null);
  // Changing a portal's target remounts its children and ends the call. Move
  // the same container between the shell and its own workspace dialog instead.
  const [layer] = useState(() => {
    const element = document.createElement('div');
    element.className = 'contents';
    return element;
  });
  useLayoutEffect(() => {
    const parent = dialog ?? home.current;
    parent?.append(layer);
    return () => {
      layer.remove();
    };
  }, [dialog, layer]);
  return (
    <>
      <div className="contents" ref={home} />
      {createPortal(children, layer)}
    </>
  );
}

/** The authenticated workspace shell owns the session, including across route changes.
 * The shell remounts on principal or workspace changes, releasing all inputs. */
export function MediaHost({
  children,
  workspaceId,
  workspaceName,
  subject,
}: {
  readonly children: ReactNode;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly subject: string | null;
}): ReactNode {
  const layout = useLayoutKind();
  const landscape = useMediaQuery(
    '(orientation: landscape) and (min-width: 30rem) and (max-height: 34rem)',
  );
  const phone = layout === 'phone' || (landscape && layout !== 'desktop');
  const [current, setCurrent] = useState<CallLaunch | null>(null);
  const [minimized, setMinimized] = useState(false);
  const [dialog, setDialog] = useState<HTMLDivElement | null>(null);
  const opener = useRef<Element | null>(null);
  const modal = phone && current?.kind === 'call' && !minimized;
  function launch(next: CallLaunch, source?: HTMLElement) {
    // Safari can leave focus on the document after tapping a button.
    if (!current) opener.current = source ?? document.activeElement;
    setMinimized(false);
    setCurrent((existing) => existing ?? next);
  }
  const close = useCallback(() => {
    const target = opener.current;
    opener.current = null;
    setCurrent(null);
    requestAnimationFrame(() => {
      if (
        target instanceof HTMLElement &&
        target.isConnected &&
        document.activeElement === document.body
      )
        target.focus({ preventScroll: true });
    });
    setMinimized(false);
  }, []);
  return (
    <MediaContext.Provider value={subject ? launch : null}>
      <div className="contents" inert={modal}>
        <DialogTarget.Provider value={current && subject ? setDialog : null}>
          {children}
        </DialogTarget.Provider>
      </div>
      {current && subject ? (
        <CallLayer dialog={dialog}>
          <Suspense
            fallback={
              <div className="fixed right-3 bottom-3 z-50 flex items-center gap-2 bg-surface p-3">
                <Text role="status">Opening call…</Text>
                <Button variant="secondary" onClick={close}>
                  Cancel
                </Button>
              </div>
            }
          >
            <Panel
              launch={current}
              modal={modal}
              landscape={landscape}
              workspaceId={workspaceId}
              workspaceName={workspaceName}
              subject={subject}
              minimized={minimized}
              onMinimize={setMinimized}
              onClose={close}
            />
          </Suspense>
        </CallLayer>
      ) : null}
    </MediaContext.Provider>
  );
}
