import { useAiConfigured } from '@nix/web-platform/api/use-ai-configured';
import { Button, Text, useUndo } from '@nix/ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  useLocation,
  useNavigate,
  useOutletContext,
  useParams,
  useSearchParams,
} from 'react-router';

import { publishNotice } from '@nix/web-foundation/lib/notices';
import { browserSessionStorage } from '@nix/web-foundation/lib/browser-storage';
import type { ShellContext } from '../shell/shell-context';
import { pinCreatedTab } from '../tabs/new-tab-picker';
import { creationTitleFrom } from '../items/creation-title';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { uniqueIdentifier } from '@nix/web-collections/core/container-model';
import { useContainer } from '@nix/web-collections/core/use-container';
import { CreationStudioFrame } from '@nix/web-views/wizard/creation-studio-frame';
import { BasicsStep, OptionsStep } from '@nix/web-views/wizard/creation-studio-steps';
import {
  FALLBACK_RECIPE,
  compiledViews,
  draftFor,
  newItemViews,
  draftKey,
  readDraft,
  validateDraft,
  type StudioDraft,
  type StudioIntent,
} from '@nix/web-views/wizard/creation-studio-model';
import { findStructuredRecipe, viewForRecipe } from '@nix/web-views/wizard/structured-recipes';

export function CreationStudioPage(): ReactNode {
  const { recipe, itemId, viewId } = useParams();
  const [searchParams] = useSearchParams();
  const scope = `${recipe ?? 'unknown'}:${itemId ?? 'new'}:${viewId ?? 'new'}:${searchParams.get('parent') ?? 'root'}`;
  return <CreationStudio key={scope} />;
}

function CreationStudio(): ReactNode {
  const { recipe: recipeId, itemId, viewId } = useParams();
  const recipe = findStructuredRecipe(recipeId);
  const [searchParams] = useSearchParams();
  const parentId = searchParams.get('parent');
  const draftScope = viewId === undefined ? (itemId ?? parentId) : `${itemId ?? 'item'}:${viewId}`;
  const { tree } = useOutletContext<ShellContext>();
  const { workspaceId } = useWorkspace();
  const aiConfigured = useAiConfigured();
  const targetContainer = useContainer(itemId ?? null);
  const storedView = targetContainer.views?.views.find((view) => view.id === viewId);
  const navigate = useNavigate();
  const undo = useUndo();
  const location = useLocation();
  const [step, setStep] = useState(0);
  const [customizing, setCustomizing] = useState(viewId !== undefined || recipeId === 'query');
  const [previewing, setPreviewing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<StudioDraft>(() => {
    const saved = recipe === null ? draftFor(FALLBACK_RECIPE) : readDraft(recipe, draftScope);
    const initialTitle = itemId === undefined ? creationTitleFrom(location.state) : null;
    return initialTitle === null ? saved : { ...saved, title: initialTitle };
  });
  const seededEdit = useRef<string | null>(null);

  useEffect(() => {
    if (itemId === undefined || targetContainer.status !== 'ready') return;
    const activeRecipe = recipe ?? FALLBACK_RECIPE;
    const seedKey = viewId ?? `new:${itemId}`;
    if (seededEdit.current === seedKey) return;
    if (browserSessionStorage()?.getItem(draftKey(activeRecipe, draftScope)) != null) {
      seededEdit.current = seedKey;
      return;
    }

    const takenViewIds = new Set(targetContainer.views?.views.map((entry) => entry.id) ?? []);
    if (viewId === undefined) {
      const initial = draftFor(activeRecipe);
      const existingKeys = new Set(
        targetContainer.schema?.properties.map((property) => property.key) ?? [],
      );
      const properties = initial.properties.map((property) => {
        const key = uniqueIdentifier(property.key, existingKeys);
        existingKeys.add(key);
        return { ...property, key };
      });
      const view = viewForRecipe(activeRecipe, properties);
      const id = uniqueIdentifier(view.id, takenViewIds);
      takenViewIds.add(id);
      const companionViewId = uniqueIdentifier(`${id}-companion`, takenViewIds);
      queueMicrotask(() => {
        seededEdit.current = seedKey;
        setDraft({
          ...initial,
          properties,
          view: { ...view, id },
          companionView: null,
          companionViewId,
        });
      });
      return;
    }

    const stored = storedView;
    if (stored === undefined || stored.kind === 'custom') return;
    const companion = targetContainer.views?.views.find(
      (view) => view.id === stored.companionViewId,
    );
    const companionKind = companion?.kind ?? null;
    queueMicrotask(() => {
      seededEdit.current = seedKey;
      setDraft({
        title: stored.name,
        properties: targetContainer.schema?.declared ?? [],
        view: stored,
        companionKind,
        companionView: companion ?? null,
        companionViewId: companion?.id ?? uniqueIdentifier(`${stored.id}-companion`, takenViewIds),
        companionPlacement: stored.companionPlacement ?? 'below',
        publish: false,
      });
    });
  }, [
    draftScope,
    itemId,
    recipe,
    storedView,
    targetContainer.schema,
    targetContainer.status,
    targetContainer.views,
    viewId,
  ]);

  useEffect(() => {
    if (recipe === null) return;
    // An existing-item studio starts with the recipe's placeholder while its container loads.
    // Persisting that placeholder would make the seeding effect mistake it for a recovered draft
    // and permanently hide the stored view configuration.
    if (itemId !== undefined && seededEdit.current === null) return;
    browserSessionStorage()?.setItem(draftKey(recipe, draftScope), JSON.stringify(draft));
  }, [draft, draftScope, itemId, recipe]);

  useEffect(() => {
    function warn(event: BeforeUnloadEvent): void {
      event.preventDefault();
    }
    globalThis.addEventListener('beforeunload', warn);
    return () => {
      globalThis.removeEventListener('beforeunload', warn);
    };
  }, []);

  if (recipe === null) {
    return (
      <div className="flex flex-1 items-center justify-center p-8">
        <Text variant="bodySmall" tone="muted">
          This guided setup is not available.
        </Text>
      </div>
    );
  }

  if (
    itemId !== undefined &&
    (targetContainer.status === 'loading' ||
      targetContainer.status === 'error' ||
      (viewId !== undefined && (storedView === undefined || storedView.kind === 'custom')))
  ) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8">
        <Text variant="bodySmall" tone="muted" role="status">
          {targetContainer.status === 'loading'
            ? 'Loading view setup…'
            : targetContainer.status === 'error'
              ? 'This view setup could not be loaded.'
              : storedView?.kind === 'custom'
                ? aiConfigured
                  ? 'Ask AI to change this view.'
                  : 'This view cannot be changed here.'
                : 'This view is no longer available.'}
        </Text>
        {targetContainer.status === 'loading' ? null : (
          <Button
            variant="secondary"
            onClick={() => {
              void navigate(`/w/${workspaceId}?item=${encodeURIComponent(itemId)}`, {
                replace: true,
              });
            }}
          >
            Back to item
          </Button>
        )}
      </div>
    );
  }

  const destination =
    itemId !== undefined
      ? (tree.find(itemId)?.title ?? 'Current item')
      : parentId === null
        ? 'Workspace root'
        : (tree.find(parentId)?.title ?? 'Current item');
  const intent: StudioIntent =
    itemId === undefined ? 'create' : viewId === undefined ? 'add' : 'edit';
  const existingProperties = targetContainer.schema?.properties ?? [];

  async function finish(): Promise<void> {
    const finalRefusal = validateDraft(draft, existingProperties);
    if (finalRefusal !== null) {
      setError(finalRefusal);
      return;
    }
    setSaving(true);
    setError(null);
    if (itemId !== undefined) {
      const namedDraft = { ...draft, view: { ...draft.view, name: draft.title.trim() } };
      const reason =
        viewId === undefined
          ? await targetContainer.appendViewSetup(
              namedDraft.properties,
              compiledViews(namedDraft),
              (targetContainer.views?.views.length ?? 0) === 0,
              namedDraft.publish && namedDraft.view.kind === 'interactive_form'
                ? namedDraft.view.id
                : null,
            )
          : await targetContainer.replaceViewSetup(
              viewId,
              namedDraft.properties,
              compiledViews(namedDraft),
              namedDraft.publish && namedDraft.view.kind === 'interactive_form'
                ? namedDraft.view.id
                : null,
            );
      setSaving(false);
      if (reason !== null) {
        setError(reason);
        return;
      }
      browserSessionStorage()?.removeItem(draftKey(recipe ?? FALLBACK_RECIPE, draftScope));
      const next = new URLSearchParams({ item: itemId, view: draft.view.id });
      void navigate(`/w/${workspaceId}?${next.toString()}`);
      return;
    }

    const result = await tree.createStructured({
      parentId,
      title: draft.title.trim(),
      properties: draft.properties,
      views: newItemViews(draft),
      defaultView: draft.view.id,
      publishInteractiveFormViewId:
        draft.publish && draft.view.kind === 'interactive_form' ? draft.view.id : null,
    });
    setSaving(false);
    if (result.id === null) {
      setError(result.refusal);
      return;
    }
    browserSessionStorage()?.removeItem(draftKey(recipe ?? FALLBACK_RECIPE, draftScope));
    const createdId = result.id;
    undo.push(`Created "${draft.title.trim()}"`, async () => {
      const removed = await tree.remove(createdId);
      if (removed.refusal !== null) {
        publishNotice({ key: 'creation-undo-failed', message: removed.refusal });
      }
    });
    pinCreatedTab(location.state, createdId);
    const next = new URLSearchParams({ item: createdId, view: draft.view.id });
    void navigate(`/w/${workspaceId}?${next.toString()}`);
  }

  return (
    <CreationStudioFrame
      recipe={recipe}
      itemId={itemId}
      viewId={viewId}
      destination={destination}
      intent={intent}
      step={step}
      onCustomize={
        customizing
          ? undefined
          : () => {
              setCustomizing(true);
            }
      }
      draft={draft}
      existingProperties={existingProperties}
      previewing={previewing}
      saving={saving}
      error={error}
      onStepChange={setStep}
      onError={setError}
      onPreviewToggle={() => {
        setPreviewing((current) => !current);
      }}
      onCancel={() => {
        // The draft stays in session storage, so coming back restores it.
        void navigate(-1);
      }}
      onFinish={() => void finish()}
    >
      {step === 0 ? (
        <BasicsStep recipe={recipe} draft={draft} onChange={setDraft} showFields={customizing} />
      ) : (
        <OptionsStep draft={draft} existingProperties={existingProperties} onChange={setDraft} />
      )}
    </CreationStudioFrame>
  );
}
