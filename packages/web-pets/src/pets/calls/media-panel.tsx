import { cn } from '@nix/ui';
import { useEffect, useRef, type ReactElement } from 'react';
import type { CallLaunch } from './media-host';
import { CallPanel } from './call-panel';

export interface PanelProps {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly subject: string;
  readonly minimized: boolean;
  readonly onMinimize: (value: boolean) => void;
  readonly onClose: () => void;
}

export default function MediaPanel({
  launch,
  modal = false,
  landscape = false,
  ...props
}: PanelProps & {
  readonly launch: CallLaunch;
  readonly modal?: boolean;
  readonly landscape?: boolean;
}): ReactElement {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
  }, []);
  const safeArea = props.minimized
    ? { marginTop: 'env(safe-area-inset-top)' }
    : {
        paddingTop: 'env(safe-area-inset-top)',
        paddingBottom: 'env(safe-area-inset-bottom)',
        paddingLeft: 'env(safe-area-inset-left)',
        paddingRight: 'env(safe-area-inset-right)',
      };
  return (
    <section
      ref={panel}
      role={modal ? 'dialog' : undefined}
      aria-modal={modal || undefined}
      tabIndex={-1}
      aria-label="Companion call"
      className={cn(
        'fixed z-50 flex min-w-0 flex-col font-body outline-none',
        props.minimized
          ? 'inset-x-0 top-2 mx-auto w-fit max-w-full rounded-full bg-call-base text-call-light shadow-lg'
          : cn(
              'isolate overflow-hidden bg-linear-to-b from-call-top via-call-middle to-call-base text-call-light shadow-lg',
              modal
                ? 'inset-0 h-dvh'
                : 'inset-y-0 right-6 my-auto h-218 max-h-11/12 rounded-call ring-1 ring-call-light/20',
              !modal && (landscape ? 'w-180 max-w-11/12' : 'w-112'),
            ),
      )}
      style={safeArea} // design-token-exempt: layout follows the device safe areas and dynamic viewport.
    >
      <CallPanel {...props} launch={launch} modal={modal} landscape={landscape} />
    </section>
  );
}
