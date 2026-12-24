import { Button, Icon, Text, cn, focusRing } from '@nix/ui';
import { ArrowLeft, ArrowRight, Check, Expand, Shrink } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';

import type { Item, PropertyDefinition } from '@nix/web-collections/core/container-model';
import { useBackDismiss } from '@nix/web-foundation/layout/use-back-dismiss';
import { useZenActive } from '@nix/web-foundation/lib/zen-mode';
import {
  STEPS,
  validateDraft,
  validateStep,
  type StudioDraft,
  type StudioIntent,
} from './creation-studio-model';
import type { StructuredRecipe } from './structured-recipes';
import { STUDIO_OPTIONS, studioImpact } from './creation-studio-impact';
import { StudioPreview } from './creation-studio-preview';

export function CreationStudioFrame({
  recipe,
  itemId,
  viewId,
  destination,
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
  const zen = useZenActive();
  const stepMainRef = useRef<HTMLElement>(null);
  const previousStage = useRef({ step, simplified: onCustomize !== undefined });
  const refusal = validateDraft(draft, existingProperties);
  const impact = studioImpact(draft, intent, existingProperties);
  const previewToggle = useRef<HTMLButtonElement>(null);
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

  function closePreview(): void {
    onPreviewToggle();
    previewToggle.current?.focus({ preventScroll: true });
  }

  useBackDismiss(previewing, closePreview);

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

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || saving) return;
    if (previewing) {
      event.preventDefault();
      closePreview();
    } else onCancel();
  });
  useEffect(() => {
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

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

  return (
    <div className="@container/studio flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
      <header
        className={`flex min-w-0 shrink-0 items-center gap-2 border-b border-divider px-3 py-2 ${zen ? 'pr-16' : ''}`}
      >
        <Button
          variant="icon"
          aria-label="Cancel guided setup"
          title="Cancel guided setup"
          className={previewing ? 'hidden' : ''}
          disabled={saving}
          onClick={onCancel}
        >
          <Icon icon={ArrowLeft} size="sm" />
        </Button>
        <div className="min-w-0 flex-1">
          <Text variant="h4" as="h1" className="truncate">
            {itemId === undefined
              ? `New ${recipe.label}`
              : viewId === undefined
                ? `Add ${recipe.label}${recipe.label.endsWith(' view') ? '' : ' view'}`
                : `Edit ${recipe.label}`}
          </Text>
          <Text variant="note" tone="muted" className="mt-0.5 block truncate">
            {onCustomize === undefined
              ? `Step ${String(step + 1)} of ${String(STEPS.length)} · `
              : null}
            {itemId === undefined
              ? `Creating in ${destination}`
              : viewId === undefined
                ? `Adding to ${destination}`
                : `Editing in ${destination}`}
          </Text>
        </div>
        <Button
          ref={previewToggle}
          variant="ghost"
          className="shrink-0"
          title={previewing ? 'Return to setup' : 'Expand preview'}
          aria-label={previewing ? 'Hide preview' : 'Preview'}
          aria-expanded={previewing}
          aria-controls="creation-studio-preview"
          onClick={onPreviewToggle}
        >
          <Icon icon={previewing ? Shrink : Expand} size="sm" />
          <span className="hidden @xs/studio:inline">
            {previewing ? 'Hide preview' : 'Preview'}
          </span>
        </Button>
      </header>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col @5xl/studio:flex-row">
        {onCustomize === undefined ? (
          <nav
            aria-label="Creation steps"
            className={cn(
              'min-w-0 shrink-0 border-b border-divider bg-surface p-2 @5xl/studio:w-52 @5xl/studio:border-b-0 @5xl/studio:border-r group-data-[keyboard-visible]/workspace:hidden',
              previewing && 'hidden',
            )}
          >
            <ol className="grid grid-cols-2 gap-1 @5xl/studio:flex @5xl/studio:flex-col @5xl/studio:gap-2">
              {STEPS.map((entry, index) => (
                <li key={entry.id} className="min-w-0">
                  <button
                    type="button"
                    aria-current={step === index ? 'step' : undefined}
                    aria-label={`${entry.label}: ${entry.detail}${index === 1 ? `, ${STUDIO_OPTIONS[recipe.id]}` : ''}`}
                    onClick={() => {
                      goToStep(index);
                    }}
                    className={cn(
                      `flex min-h-(--control-lg) w-full flex-row items-center gap-2 rounded-md px-2 py-1 ${focusRing}`,
                      step === index ? 'bg-foreground/10 text-foreground' : 'hover:bg-foreground/7',
                    )}
                  >
                    <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-background">
                      {index < step ? <Icon icon={Check} size="sm" /> : String(index + 1)}
                    </span>
                    <span className="min-w-0 max-w-full">
                      <Text variant="bodySmall" as="span" className="block max-w-full truncate">
                        {entry.label}
                      </Text>
                      <Text
                        variant="caption"
                        as="span"
                        // Muted ink fails contrast on the selected fill, so the selected step's detail takes ink too.
                        tone={step === index ? 'default' : 'muted'}
                        className="hidden @2xl/studio:block"
                      >
                        {index === 1
                          ? STUDIO_OPTIONS[recipe.id]
                          : recipe.id === 'query'
                            ? 'Match rules'
                            : entry.detail}
                      </Text>
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          </nav>
        ) : null}

        <div ref={panes} className="flex min-h-0 min-w-0 flex-1 flex-col @2xl/studio:flex-row">
          <section
            aria-label="Guided setup"
            ref={stepMainRef}
            className={cn(
              'min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain p-3 @2xl/studio:p-5',
              previewing && 'hidden',
            )}
          >
            <div className="mx-auto flex min-w-0 max-w-xl flex-col gap-4">{children}</div>
          </section>
          <aside
            id="creation-studio-preview"
            aria-label="Live preview"
            className={cn(
              'min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain bg-surface p-3 @2xl/studio:p-5 @4xl/studio:flex-none',
              previewing
                ? 'w-full'
                : 'max-h-[40%] border-t border-divider @2xl/studio:max-h-none @2xl/studio:border-l @2xl/studio:border-t-0 @4xl/studio:w-1/2 group-data-[keyboard-visible]/workspace:@max-2xl/studio:not-focus-within:hidden group-data-[keyboard-visible]/workspace:@max-2xl/studio:focus-within:max-h-none',
            )}
          >
            <StudioPreview
              draft={draft}
              itemId={itemId}
              previewItems={previewItems}
              previewTruncated={previewTruncated}
              existingProperties={existingProperties}
              compact={stacked && !previewing}
            />
          </aside>
        </div>
      </div>

      {/* Keep save errors reachable when the form is behind the expanded preview. */}
      <footer className="shrink-0 border-t border-divider px-3 pt-2 pb-[max(env(safe-area-inset-bottom),var(--spacing)*2)]">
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
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 @2xl/studio:shrink-0">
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
              <Button variant="secondary" onClick={onCustomize} disabled={saving}>
                Customize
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
    </div>
  );
}
