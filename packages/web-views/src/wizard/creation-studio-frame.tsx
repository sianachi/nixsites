import { Button, Icon, Text, cn } from '@nix/ui';
import { ArrowRight, LayoutGrid, Settings2 } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import type { Item, PropertyDefinition } from '@nix/web-collections/core/container-model';
import { findViewKind } from '../core/view-kinds';
import { StudioDialog } from './studio-dialog';
import {
  STEPS,
  validateDraft,
  validateStep,
  type StudioDraft,
  type StudioIntent,
} from './creation-studio-model';
import type { StructuredRecipe } from './structured-recipes';
import { STUDIO_OPTIONS, studioImpact } from './creation-studio-impact';
import { StudioSteps } from './studio-steps';
import { StudioPreview } from './creation-studio-preview';

export function CreationStudioFrame({
  recipe,
  itemId,
  viewId,
  destination,
  defaultControl,
  intent,
  step,
  onCustomize,
  draft,
  existingProperties,
  previewItems,
  previewTruncated,
  previewing,
  saving,
  error,
  onStepChange,
  onError,
  onPreviewToggle,
  onCancel,
  onFinish,
  children,
}: {
  readonly recipe: StructuredRecipe;
  readonly itemId: string | undefined;
  readonly viewId: string | undefined;
  readonly destination: string;
  readonly defaultControl?: ReactNode;
  readonly intent: StudioIntent;
  readonly step: number;
  readonly onCustomize?: (() => void) | undefined;
  readonly draft: StudioDraft;
  readonly existingProperties: readonly PropertyDefinition[];
  readonly previewItems?: readonly Item[] | undefined;
  readonly previewTruncated?: boolean | undefined;
  readonly previewing: boolean;
  readonly saving: boolean;
  readonly error: string | null;
  readonly onStepChange: (step: number) => void;
  readonly onError: (error: string | null) => void;
  readonly onPreviewToggle: () => void;
  readonly onCancel: () => void;
  readonly onFinish: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const quickAdd = intent === 'add' && onCustomize !== undefined && !previewing;
  const stepMainRef = useRef<HTMLElement>(null);
  const previousStage = useRef({ step, simplified: onCustomize !== undefined });
  const refusal = validateDraft(draft, existingProperties);
  const impact = studioImpact(draft, intent, existingProperties);
  const panes = useRef<HTMLDivElement>(null);
  const [stacked, setStacked] = useState(false);

  // CSS owns the split threshold. A narrow split-screen pane on a desktop also needs compact rows.
  useEffect(() => {
    const node = panes.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      setStacked(getComputedStyle(node).flexDirection === 'column');
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    const simplified = onCustomize !== undefined;
    if (previousStage.current.step === step && previousStage.current.simplified === simplified)
      return;
    previousStage.current = { step, simplified };
    const heading = stepMainRef.current?.querySelector<HTMLElement>('h2');
    if (heading === null || heading === undefined) return;
    heading.tabIndex = -1;
    heading.focus();
  }, [onCustomize, step]);

  function focusFirstField(): void {
    queueMicrotask(() => {
      stepMainRef.current?.querySelector<HTMLElement>('input, select, textarea, button')?.focus();
    });
  }

  function goToStep(nextStep: number): void {
    if (nextStep <= step) {
      onError(null);
      onStepChange(nextStep);
      return;
    }

    for (let candidate = step; candidate < nextStep; candidate += 1) {
      const reason = validateStep(candidate, draft, existingProperties);
      if (reason !== null) {
        onStepChange(candidate);
        onError(reason);
        focusFirstField();
        return;
      }
    }

    onError(null);
    onStepChange(nextStep);
  }

  const title =
    itemId === undefined
      ? `New ${recipe.label}`
      : viewId === undefined
        ? `Add ${recipe.label}${recipe.label.endsWith(' view') ? '' : ' view'}`
        : `Edit ${recipe.label}`;
  const progress =
    onCustomize === undefined ? `Step ${String(step + 1)} of ${String(STEPS.length)} · ` : '';
  const action =
    itemId === undefined ? 'Creating in' : viewId === undefined ? 'Adding to' : 'Editing in';
  return (
    <StudioDialog
      title={title}
      icon={findViewKind(recipe.viewKind)?.icon ?? LayoutGrid}
      subtitle={`${progress}${action} ${destination}`}
      closeLabel="Cancel guided setup"
      onClose={onCancel}
      busy={saving}
      compact={quickAdd}
      previewId="creation-studio-preview"
      previewing={previewing}
      onPreviewToggle={onPreviewToggle}
    >
      {onCustomize === undefined && !previewing ? (
        <StudioSteps
          label="Creation steps"
          steps={STEPS.map((entry, index) => ({
            ...entry,
            hint:
              index === 1
                ? STUDIO_OPTIONS[recipe.id]
                : recipe.id === 'query'
                  ? 'Match rules'
                  : entry.detail,
            accessibleDetail:
              index === 1 ? `${entry.detail}, ${STUDIO_OPTIONS[recipe.id]}` : entry.detail,
          }))}
          current={step}
          disabled={saving}
          onChange={goToStep}
        />
      ) : null}

      <div
        ref={panes}
        className={cn(
          'flex min-h-0 min-w-0 flex-1 scroll-py-2 flex-col',
          quickAdd ? 'overflow-y-auto overscroll-contain' : '@2xl/studio:flex-row',
        )}
      >
        <section
          aria-label="Guided setup"
          ref={stepMainRef}
          className={cn(
            'min-w-0 scroll-py-2 p-3 @2xl/studio:p-5',
            quickAdd ? 'shrink-0' : 'min-h-0 flex-1 overflow-y-auto overscroll-contain',
            previewing && 'hidden',
          )}
        >
          <div className={cn('mx-auto flex min-w-0 flex-col gap-4', !quickAdd && 'max-w-xl')}>
            {children}
          </div>
        </section>
        <aside
          id="creation-studio-preview"
          aria-label="Live preview"
          className={cn(
            'min-w-0 bg-surface bg-linear-to-br from-accent/5 to-transparent p-3 @2xl/studio:p-5',
            quickAdd
              ? 'grow shrink-0 border-t border-divider'
              : 'min-h-0 flex-1 overflow-y-auto overscroll-contain @4xl/studio:flex-none',
            previewing
              ? 'w-full'
              : !quickAdd &&
                  'max-h-[40%] border-t border-divider @2xl/studio:max-h-none @2xl/studio:border-l @2xl/studio:border-t-0 @4xl/studio:w-1/2 group-data-[keyboard-visible]/workspace:@max-2xl/studio:not-focus-within:hidden group-data-[keyboard-visible]/workspace:@max-2xl/studio:focus-within:max-h-none',
          )}
        >
          <StudioPreview
            liveHeading={quickAdd ? 'h2' : undefined}
            draft={draft}
            itemId={itemId}
            previewItems={previewItems}
            previewTruncated={previewTruncated}
            existingProperties={existingProperties}
            compact={stacked && !previewing && !quickAdd}
          />
        </aside>
      </div>

      {/* Keep save errors reachable when the form is behind the expanded preview. */}
      <footer className="shrink-0 border-t border-divider bg-surface-raised px-3 py-2">
        <div className="mx-auto flex max-w-6xl flex-col gap-2 @2xl/studio:flex-row @2xl/studio:items-center @2xl/studio:justify-between">
          <div
            className={cn(
              'max-h-20 min-w-0 overflow-y-auto',
              !refusal && !error && 'group-data-[keyboard-visible]/workspace:hidden',
            )}
          >
            {error !== null ? (
              <Text variant="bodySmall" role="alert">
                {error}
              </Text>
            ) : refusal !== null || impact.length > 0 ? (
              <Text variant="note" tone={refusal ? 'default' : 'muted'} as="p" role="status">
                {refusal ?? impact}
              </Text>
            ) : null}
          </div>
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 @2xl/studio:ml-auto @2xl/studio:shrink-0">
            {defaultControl ? <div className="mr-auto">{defaultControl}</div> : null}
            {previewing ? null : step > 0 ? (
              <Button
                variant="secondary"
                disabled={saving}
                onClick={() => {
                  goToStep(step - 1);
                }}
              >
                Back
              </Button>
            ) : null}
            {previewing ? null : onCustomize !== undefined ? (
              <Button
                variant="secondary"
                aria-label="Customize"
                title="Customize"
                onClick={onCustomize}
                disabled={saving}
              >
                {intent === 'add' ? (
                  <>
                    <Icon icon={Settings2} size="sm" className="@md/studio:hidden" />
                    <span className="hidden @md/studio:inline">Customize</span>
                  </>
                ) : (
                  'Customize'
                )}
              </Button>
            ) : step < STEPS.length - 1 ? (
              <Button
                variant="secondary"
                disabled={saving}
                onClick={() => {
                  goToStep(step + 1);
                }}
              >
                Continue <Icon icon={ArrowRight} size="sm" />
              </Button>
            ) : null}
            <Button disabled={saving || refusal !== null} onClick={onFinish}>
              {saving
                ? intent === 'create'
                  ? 'Creating…'
                  : intent === 'add'
                    ? 'Adding…'
                    : 'Updating…'
                : intent === 'create'
                  ? `Create ${recipe.label}`
                  : intent === 'add'
                    ? `Add ${recipe.label}`
                    : 'Save changes'}
            </Button>
          </div>
        </div>
      </footer>
    </StudioDialog>
  );
}
