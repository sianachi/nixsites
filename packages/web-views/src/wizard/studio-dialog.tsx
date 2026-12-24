import { Button, Dialog, Icon } from '@nix/ui';
import { useBackDismiss } from '@nix/web-foundation/layout/use-back-dismiss';
import { Expand, Shrink, type LucideIcon } from 'lucide-react';
import { useRef, type ReactNode } from 'react';

/** One modal boundary for setup, with an expanded preview one step above the draft. */
export function StudioDialog({
  title,
  icon,
  subtitle,
  closeLabel,
  onClose,
  busy,
  compact = false,
  previewId,
  previewing,
  onPreviewToggle,
  children,
}: {
  readonly title: string;
  readonly icon: LucideIcon;
  readonly subtitle: string;
  readonly closeLabel: string;
  readonly onClose: () => void;
  readonly busy: boolean;
  readonly compact?: boolean;
  readonly previewId: string | null;
  readonly previewing: boolean;
  readonly onPreviewToggle: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const previewButton = useRef<HTMLButtonElement>(null);
  function closePreview(): void {
    onPreviewToggle();
    previewButton.current?.focus({ preventScroll: true });
  }
  useBackDismiss(previewing, closePreview);
  return (
    <Dialog
      open
      presentation="studio"
      title={title}
      titleIcon={icon}
      subtitle={subtitle}
      className={compact ? 'sm:max-w-3xl' : ''}
      closeLabel={previewing ? 'Return to setup' : closeLabel}
      closeDisabled={busy}
      onClose={previewing ? closePreview : onClose}
      titleActions={
        previewId === null ? null : (
          <Button
            ref={previewButton}
            variant="ghost"
            className="shrink-0"
            title={previewing ? 'Return to setup' : 'Expand preview'}
            aria-label={previewing ? 'Hide preview' : 'Preview'}
            aria-expanded={previewing}
            aria-controls={previewId}
            onClick={onPreviewToggle}
          >
            <Icon icon={previewing ? Shrink : Expand} size="sm" />
            <span className="hidden @sm/studio:inline">
              {previewing ? 'Hide preview' : 'Preview'}
            </span>
          </Button>
        )
      }
    >
      {children}
    </Dialog>
  );
}
