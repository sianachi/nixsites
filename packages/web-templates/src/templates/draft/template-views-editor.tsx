import { Button, Icon, Text } from '@nix/ui';
import { Plus } from 'lucide-react';
import type { ReactNode } from 'react';

import { isFilterGroup, type View } from '@nix/web-collections/core/container-model';
import { ViewTypePicker } from '@nix/web-views/core/view-type-picker';
import { move, prepareNewView, type TemplateItemEdit } from './draft-model';
import { TemplateViewCard } from './template-view-card';

export function TemplateViewsEditor({
  edit,
  onChange,
}: {
  readonly edit: TemplateItemEdit;
  readonly onChange: (edit: TemplateItemEdit) => void;
}): ReactNode {
  const views = edit.views?.views ?? [];
  const defaultView = edit.views?.default ?? 'document';

  function replaceViews(next: readonly View[], nextDefault = defaultView, nextEdit = edit): void {
    onChange({
      ...nextEdit,
      views: {
        views: next.map((view) => ({
          ...view,
          // A template stores plain conditions only (Core refuses a group there), and this editor
          // never offers one (`allowGroups={false}` below), so this only narrows the type.
          filters: view.filters.filter((rule) => !isFilterGroup(rule)),
          companionViewId: view.companionViewId ?? null,
          companionPlacement: view.companionPlacement ?? null,
          interactiveForm: view.interactiveForm ?? null,
          open: view.open ?? null,
        })),
        default: nextDefault,
      },
    });
  }

  return (
    <section className="flex flex-col gap-3">
      <div>
        <Text variant="h3" as="h3">
          Views
        </Text>
        <Text variant="caption" tone="muted">
          The views people receive from this template.
        </Text>
      </div>
      {views.length === 0 ? (
        <Text variant="bodySmall" tone="muted" className="rounded-md bg-surface p-3">
          This item opens on its document and has no child-item views.
        </Text>
      ) : null}
      {views.map((view, index) => (
        <TemplateViewCard
          key={view.id}
          view={view}
          fields={edit.schema?.properties ?? []}
          views={views}
          isDefault={view.id === defaultView}
          first={index === 0}
          last={index === views.length - 1}
          onChange={(next) => {
            replaceViews(views.map((entry, position) => (position === index ? next : entry)));
          }}
          onMakeDefault={() => {
            replaceViews(views, view.id);
          }}
          onMove={(by) => {
            replaceViews(move(views, index, by));
          }}
          onRemove={() => {
            const next = views
              .filter((_, position) => position !== index)
              .map((entry) =>
                entry.companionViewId === view.id
                  ? { ...entry, companionViewId: null, companionPlacement: null }
                  : entry,
              );
            replaceViews(next, defaultView === view.id ? (next[0]?.id ?? 'document') : defaultView);
          }}
        />
      ))}
      <div className="flex flex-wrap items-center gap-3">
        <ViewTypePicker
          trigger={(trigger) => (
            <Button {...trigger} variant="secondary">
              <Icon icon={Plus} size="sm" /> Add view
            </Button>
          )}
          onChoose={(recipe) => {
            const prepared = prepareNewView(edit, recipe.id);
            replaceViews(
              [...views, prepared.view],
              views.length === 0 ? prepared.view.id : defaultView,
              prepared.edit,
            );
          }}
        />
        <Text variant="note" tone="muted" className="min-w-0 flex-1 basis-40">
          Required compatible fields are added when they are missing.
        </Text>
      </div>
    </section>
  );
}
