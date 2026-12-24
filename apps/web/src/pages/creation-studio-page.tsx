import { useAiConfigured } from '@nix/web-platform/api/use-ai-configured';
import { Button, Text, useUndo } from '@nix/ui';
import { useEffect, useState, type ReactNode } from 'react';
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
import { uniqueIdentifier, type View } from '@nix/web-collections/core/container-model';
import { useContainer, type ContainerData } from '@nix/web-collections/core/use-container';
import { CreationStudioFrame } from '@nix/web-views/wizard/creation-studio-frame';
import { BasicsStep, OptionsStep } from '@nix/web-views/wizard/creation-studio-steps';
import {
  draftToAdd,
  mergedFields,
  compiledViews,
  draftFor,
  newItemViews,
  draftKey,
  readDraft,
  validateDraft,
  type StudioDraft,
  type StudioIntent,
} from '@nix/web-views/wizard/creation-studio-model';
import {
  findStructuredRecipe,
  type StructuredRecipe,
} from '@nix/web-views/wizard/structured-recipes';

export function CreationStudioPage(): ReactNode {
  const { workspaceId } = useWorkspace();
  const { itemId } = useParams();
  // useContainer retains visible data across reloads. Never seed a different item from it.
  return <StudioTarget key={workspaceId + ':' + (itemId ?? 'new')} />;
}

function StudioTarget(): ReactNode {
  const { recipe: recipeId, itemId, viewId } = useParams();
  const recipe = findStructuredRecipe(recipeId);
  const [searchParams] = useSearchParams();
  const parentId = searchParams.get('parent');
  const navigate = useNavigate();
  const { workspaceId } = useWorkspace();
  const aiConfigured = useAiConfigured();
  const targetContainer = useContainer(itemId ?? null);
  const storedView = targetContainer.views?.views.find((view) => view.id === viewId);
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
      targetContainer.status === 'partial' ||
      targetContainer.locked ||
      (viewId !== undefined && (storedView === undefined || storedView.kind === 'custom')))
  ) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8">
        <Text variant="bodySmall" tone="muted" role="status">
          {targetContainer.status === 'loading'
            ? 'Loading view setup…'
            : targetContainer.locked
              ? 'Unlock this item to configure its views.'
              : targetContainer.status === 'partial'
                ? 'Some settings could not be loaded. Reopen setup to try again.'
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

  // A new item under X and a view added to X have different schemas. Never let one
  // restore the other's draft, or hydrate a form before the target schema is available.
  const target =
    itemId === undefined
      ? 'create:' + (parentId ?? 'root')
      : viewId === undefined
        ? 'add:' + itemId
        : 'edit:' + itemId + ':' + viewId;
  const scope = workspaceId + ':' + target;
  return (
    <CreationStudio
      key={draftKey(recipe, scope)}
      recipe={recipe}
      targetContainer={targetContainer}
      parentId={parentId}
      itemId={itemId}
      storedView={storedView}
      draftScope={scope}
    />
  );
}

function CreationStudio({
  recipe,
  targetContainer,
  parentId,
  itemId,
  storedView,
  draftScope,
}: {
  readonly recipe: StructuredRecipe;
  readonly targetContainer: ContainerData;
  readonly parentId: string | null;
  readonly itemId: string | undefined;
  readonly storedView: View | undefined;
  readonly draftScope: string;
}): ReactNode {
  const { tree } = useOutletContext<ShellContext>();
  const { workspaceId } = useWorkspace();
  const viewId = storedView?.id;
  const navigate = useNavigate();
  const undo = useUndo();
  const location = useLocation();
  const [step, setStep] = useState(0);
  const [customizing, setCustomizing] = useState(viewId !== undefined || recipe.id === 'query');
  const [previewing, setPreviewing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const existingProperties = mergedFields(
    targetContainer.schema?.declared ?? [],
    targetContainer.schema?.properties ?? [],
  );
  const [draft, setDraft] = useState<StudioDraft>(() => {
    const saved = readDraft(recipe, draftScope);
    if (itemId === undefined) {
      const initial = saved ?? draftFor(recipe);
      return { ...initial, title: creationTitleFrom(location.state) ?? initial.title };
    }
    const views = targetContainer.views?.views ?? [];
    if (!storedView) {
      if (!saved) return draftToAdd(recipe, existingProperties, views);
      const taken = new Set(views.map((view) => view.id));
      const id = uniqueIdentifier(saved.view.id, taken);
      taken.add(id);
      return {
        ...saved,
        view: { ...saved.view, id },
        companionViewId: uniqueIdentifier(saved.companionViewId, taken),
      };
    }
    if (saved?.view.id === storedView.id) return saved;
    const companion = views.find((view) => view.id === storedView.companionViewId);
    return {
      title: storedView.name,
      properties: [],
      view: storedView,
      companionKind: companion?.kind ?? null,
      companionView: companion ?? null,
      companionViewId:
        companion?.id ??
        uniqueIdentifier(`${storedView.id}-companion`, new Set(views.map((view) => view.id))),
      companionPlacement: storedView.companionPlacement ?? 'below',
      publish: false,
    };
  });

  useEffect(() => {
    try {
      browserSessionStorage()?.setItem(draftKey(recipe, draftScope), JSON.stringify(draft));
    } catch {
      // Keep the in-memory draft usable even if storage is full or blocked.
    }
  }, [draft, draftScope, recipe]);

  useEffect(() => {
    function warn(event: BeforeUnloadEvent): void {
      event.preventDefault();
    }
    globalThis.addEventListener('beforeunload', warn);
    return () => {
      globalThis.removeEventListener('beforeunload', warn);
    };
  }, []);

  const destination =
    itemId !== undefined
      ? (tree.find(itemId)?.title ?? 'Current item')
      : parentId === null
        ? 'Workspace root'
        : (tree.find(parentId)?.title ?? 'Current item');
  const intent: StudioIntent =
    itemId === undefined ? 'create' : viewId === undefined ? 'add' : 'edit';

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
              compiledViews(namedDraft, existingProperties),
              (targetContainer.views?.views.length ?? 0) === 0,
              namedDraft.publish && namedDraft.view.kind === 'interactive_form'
                ? namedDraft.view.id
                : null,
            )
          : await targetContainer.replaceViewSetup(
              viewId,
              namedDraft.properties,
              compiledViews(namedDraft, existingProperties),
              namedDraft.publish && namedDraft.view.kind === 'interactive_form'
                ? namedDraft.view.id
                : null,
              'append',
            );
      setSaving(false);
      if (reason !== null) {
        setError(reason);
        return;
      }
      browserSessionStorage()?.removeItem(draftKey(recipe, draftScope));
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
    browserSessionStorage()?.removeItem(draftKey(recipe, draftScope));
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
      previewItems={itemId === undefined ? undefined : targetContainer.children}
      previewTruncated={targetContainer.truncated}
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
        <BasicsStep
          intent={intent}
          existingProperties={existingProperties}
          recipe={recipe}
          draft={draft}
          onChange={setDraft}
          showFields={customizing}
        />
      ) : (
        <OptionsStep
          intent={intent}
          draft={draft}
          existingProperties={existingProperties}
          onChange={setDraft}
        />
      )}
    </CreationStudioFrame>
  );
}
