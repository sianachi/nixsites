import { Button, Dialog, Icon, ScrollRegion, Text, cn, focusRingInset } from '@nix/ui';
import { ArrowRight, LayoutTemplate } from 'lucide-react';
import { type ReactNode, type RefObject } from 'react';
import { StudioDialog } from '@nix/web-views/wizard/studio-dialog';

import { StudioSteps } from '@nix/web-views/wizard/studio-steps';
import { TemplateBlueprint } from './template-studio-facts';
import type { TemplateDetail } from './template-api';
import {
  TEMPLATE_STUDIO_STEPS,
  type RootTemplateFacts,
  type StudioMode,
  type TemplateDraft,
} from './template-studio-model';

export function TemplateStudioShell({
  mode,
  title,
  destination,
  step,
  working,
  statusMessage,
  previewing,
  error,
  discarding,
  draft,
  template,
  rootFacts,
  missingFactsLabel,
  stepMainRef,
  children,
  onRequestDiscard,
  onCloseDiscard,
  onDiscard,
  onTogglePreview,
  onStepChange,
  onBack,
  onNext,
  onFinish,
  finishLabel,
  finishDisabled,
}: {
  readonly mode: StudioMode;
  readonly title: string;
  readonly destination: string;
  readonly step: number;
  readonly working: boolean;
  readonly statusMessage: string | null;
  readonly previewing: boolean;
  readonly error: string | null;
  readonly discarding: boolean;
  readonly draft: TemplateDraft;
  readonly template: TemplateDetail | null;
  readonly rootFacts: RootTemplateFacts | null;
  readonly missingFactsLabel: string | null;
  readonly stepMainRef: RefObject<HTMLElement | null>;
  readonly children: ReactNode;
  readonly onRequestDiscard: () => void;
  readonly onCloseDiscard: () => void;
  readonly onDiscard: () => void;
  readonly onTogglePreview: () => void;
  readonly onStepChange: (index: number) => void;
  readonly onBack: () => void;
  readonly onNext: () => void;
  readonly onFinish: () => void;
  readonly finishLabel: string;
  readonly finishDisabled: boolean;
}): ReactNode {
  const review = step === TEMPLATE_STUDIO_STEPS.length - 1;
  return (
    <StudioDialog
      title={title}
      icon={LayoutTemplate}
      subtitle={
        mode === 'capture' || mode === 'edit'
          ? 'Shared with this workspace'
          : `Destination: ${destination}`
      }
      closeLabel="Cancel template setup"
      onClose={onRequestDiscard}
      busy={working || discarding}
      previewId={review ? null : 'template-studio-preview'}
      previewing={previewing}
      onPreviewToggle={onTogglePreview}
    >
      {previewing ? null : (
        <StudioSteps
          label="Template steps"
          steps={TEMPLATE_STUDIO_STEPS}
          current={step}
          disabled={working}
          onChange={onStepChange}
        />
      )}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col @2xl/studio:flex-row">
        <section
          aria-label="Template setup"
          ref={stepMainRef}
          className={cn(
            'min-h-0 min-w-0 flex-1 scroll-py-2 overflow-y-auto overscroll-contain p-3 sm:p-5',
            previewing && 'hidden',
          )}
        >
          <div className="mx-auto flex min-w-0 max-w-2xl flex-col gap-4">{children}</div>
        </section>

        {review ? null : (
          <ScrollRegion
            id="template-studio-preview"
            aria-label="Template preview"
            className={cn(
              'min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain border-t border-divider bg-surface bg-linear-to-br from-accent/5 to-transparent p-4',
              !previewing &&
                'max-h-[43%] @2xl/studio:max-h-none @2xl/studio:flex-none @2xl/studio:w-2/5 @2xl/studio:border-l @2xl/studio:border-t-0 group-data-[keyboard-visible]/workspace:@max-2xl/studio:not-focus-within:hidden',
              focusRingInset,
            )}
          >
            <div className="mx-auto max-w-xl">
              <TemplateBlueprint
                draft={draft}
                template={template}
                destination={destination}
                mode={mode}
                rootFacts={rootFacts}
                missingFactsLabel={missingFactsLabel}
              />
            </div>
          </ScrollRegion>
        )}
      </div>

      {previewing ? null : (
        <footer className="shrink-0 border-t border-divider bg-surface-raised px-3 py-2">
          <div className="mx-auto flex max-w-6xl min-w-0 flex-col gap-2">
            {statusMessage === null ? null : (
              <Text variant="bodySmall" role="status" className="bg-surface px-3 py-2">
                {statusMessage}
              </Text>
            )}
            {error === null ? null : (
              <Text variant="bodySmall" role="alert" className="bg-surface px-3 py-2">
                {error}
              </Text>
            )}
            {review ? (
              <Text variant="caption" tone="muted">
                {mode === 'capture' || mode === 'edit'
                  ? 'Saves to this workspace\u2019s templates'
                  : `Destination: ${destination}`}
              </Text>
            ) : null}
            <div className="flex items-center justify-between gap-2">
              {step > 0 ? (
                <Button variant="secondary" disabled={working} onClick={onBack}>
                  Back
                </Button>
              ) : (
                <span />
              )}
              {!review ? (
                <Button disabled={working} onClick={onNext}>
                  {working ? 'Checking…' : 'Continue'} <Icon icon={ArrowRight} size="sm" />
                </Button>
              ) : (
                <Button disabled={working || finishDisabled} onClick={onFinish}>
                  {working ? 'Saving…' : finishLabel}
                </Button>
              )}
            </div>
          </div>
        </footer>
      )}

      <Dialog
        open={discarding}
        title="Discard this setup?"
        onClose={onCloseDiscard}
        actions={
          <>
            <Button variant="secondary" onClick={onCloseDiscard}>
              Keep editing
            </Button>
            <Button variant="danger" disabled={working} onClick={onDiscard}>
              Discard setup
            </Button>
          </>
        }
      >
        <Text variant="bodySmall">Nothing is saved. This tab&rsquo;s draft is removed.</Text>
      </Dialog>
    </StudioDialog>
  );
}
