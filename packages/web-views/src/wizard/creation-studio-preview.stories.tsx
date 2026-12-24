import type { ReactNode } from 'react';
import { draftFor, FALLBACK_RECIPE } from './creation-studio-model';
import { StudioPreview } from './creation-studio-preview';
import { findStructuredRecipe } from './structured-recipes';
import { exampleItems } from './studio-preview-data';

export default { title: 'Nix/Creation/Live preview' };

export function CompactCalendar(): ReactNode {
  const draft = draftFor(findStructuredRecipe('calendar') ?? FALLBACK_RECIPE);
  return (
    <main className="w-72 max-w-full p-2">
      <StudioPreview compact draft={draft} />
    </main>
  );
}

export function BoardWithCompanion(): ReactNode {
  const draft = draftFor(FALLBACK_RECIPE);
  return (
    <main className="max-w-3xl p-4">
      <StudioPreview
        draft={{ ...draft, companionKind: 'sheet', companionPlacement: 'beside' }}
        previewItems={exampleItems(draft.view, draft.properties)}
        previewTruncated
      />
    </main>
  );
}
