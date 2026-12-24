import { Button, Icon, Text, cn, focusRing } from '@nix/ui';
import type { ContainerData } from '@nix/web-collections/core/use-container';
import { propertyTypeLabel } from '@nix/web-collections/core/property-types';
import { ChevronRight, Plus, Star } from 'lucide-react';
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { useOptionalWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { workspaceRootPath } from '@nix/web-foundation/lib/item-link';
import { newField, typeIcon } from './schema-editor';
import { useStructureDraft } from './structure-draft';
import { viewColour } from './view-colour';
import { ViewIllustration } from './view-illustration';

export function SettingsOverview({
  container,
  onSelect,
  onClose,
}: {
  readonly container: ContainerData;
  readonly onSelect: (pane: 'fields' | 'views', id?: string) => void;
  readonly onClose: () => void;
}): ReactNode {
  const navigate = useNavigate();
  const root = workspaceRootPath(useOptionalWorkspace()?.workspaceId);
  const draft = useStructureDraft(container);
  const { resolvedViews, effectiveFields, defaultView, dirty, saving } = draft;
  const { itemId } = container;
  return (
    <>
      <section className="flex min-w-0 shrink-0 flex-col gap-2">
        <div className="flex items-center justify-between">
          <Button
            variant="ghost"
            onClick={() => {
              onSelect('views');
            }}
          >
            Views <Icon icon={ChevronRight} size="sm" />
          </Button>
          <Button
            disabled={!itemId || dirty || saving}
            onClick={() => {
              if (!itemId) return;
              onClose();
              void navigate(root + '/items/' + itemId + '/views/new/board');
            }}
          >
            <Icon icon={Plus} size="sm" />
            Add view
          </Button>
        </div>
        {dirty ? (
          <Text variant="note" tone="muted">
            Save or discard your changes before adding a view.
          </Text>
        ) : null}
        {resolvedViews.length ? (
          <div className="grid grid-cols-2 gap-3 @lg/settings:grid-cols-3">
            {resolvedViews.map((view) => (
              <button
                key={view.id}
                type="button"
                aria-label={'Edit view ' + view.name}
                aria-description={defaultView === view.id ? 'Default view' : undefined}
                className={cn(
                  'min-w-0 overflow-hidden rounded-lg border border-divider bg-surface-raised text-start shadow-sm transition-colors hover:border-accent active:bg-accent/10',
                  focusRing,
                )}
                onClick={() => {
                  onSelect('views', view.id);
                }}
              >
                <ViewIllustration kind={view.kind} />
                <span className="flex items-center justify-between gap-1 px-3 py-2">
                  <Text as="span" variant="bodySmall" className="truncate font-semibold">
                    {view.name}
                  </Text>
                  {defaultView === view.id ? (
                    <span
                      title="Default view"
                      className="flex shrink-0 items-center gap-1 rounded-full bg-accent/10 px-2 py-1 text-accent-text"
                    >
                      <Icon icon={Star} size="sm" />
                      <Text as="span" variant="caption" className="hidden @xl/settings:inline">
                        Default
                      </Text>
                    </span>
                  ) : (
                    <Icon icon={ChevronRight} size="sm" />
                  )}
                </span>
              </button>
            ))}
          </div>
        ) : (
          <Text variant="bodySmall" tone="muted" className="px-3">
            Choose a layout to see the items inside in a new way.
          </Text>
        )}
      </section>
      <section className="flex min-w-0 shrink-0 flex-col gap-1 border-t border-divider pt-3">
        <div className="flex items-center justify-between">
          <Button
            variant="ghost"
            onClick={() => {
              onSelect('fields');
            }}
          >
            Fields <Icon icon={ChevronRight} size="sm" />
          </Button>
          <Button
            variant="ghost"
            disabled={saving}
            onClick={() => {
              const field = newField(container, draft);
              draft.setFields([...draft.fields, field]);
              onSelect('fields', field.key);
            }}
          >
            <Icon icon={Plus} size="sm" />
            Add field
          </Button>
        </div>
        {effectiveFields.length ? (
          effectiveFields.map((field) => {
            const label = field.label || 'Untitled field';
            const used = container.children.filter(
              (child) => child.properties[field.key] != null,
            ).length;
            return (
              <button
                type="button"
                key={field.key}
                aria-label={'Edit field ' + label}
                onClick={() => {
                  onSelect('fields', field.key);
                }}
                className={cn(
                  'grid grid-cols-[auto_minmax(0,1fr)_auto] min-h-12 min-w-0 items-center gap-x-3 gap-y-1 @lg/settings:flex rounded-md px-2 py-2 text-start hover:bg-foreground/5 active:bg-foreground/10',
                  focusRing,
                )}
              >
                <span className="grid size-9 shrink-0 place-items-center rounded-md bg-accent/10 text-accent-text">
                  <Icon icon={typeIcon(field.type)} size="sm" />
                </span>
                <span className="min-w-0 flex-1">
                  <Text as="span" variant="bodySmall" className="block truncate font-semibold">
                    {label}
                  </Text>
                  <Text as="span" variant="note" tone="muted" className="block break-words">
                    {propertyTypeLabel(field.type)}
                    {draft.fields.some((f) => f.key === field.key) ? '' : ' · Inherited'}
                  </Text>
                </span>
                <span className="col-start-2 row-start-2 flex min-w-0 flex-wrap items-center gap-1 @lg/settings:max-w-1/2 @lg/settings:flex-nowrap">
                  {field.options.length ? (
                    <>
                      {field.options.slice(0, 3).map((option, i) => (
                        <span
                          key={i}
                          className={cn(
                            'flex min-w-0 max-w-full items-center gap-1 rounded-full px-2 py-1',
                            viewColour(i).heading,
                          )}
                        >
                          <span className={cn('size-2 shrink-0 rounded-full', viewColour(i).dot)} />
                          <Text as="span" variant="caption" className="truncate">
                            {option}
                          </Text>
                        </span>
                      ))}
                      {field.options.length > 3 ? (
                        <Text as="span" variant="note">
                          +{field.options.length - 3}
                        </Text>
                      ) : null}
                    </>
                  ) : (
                    <Text as="span" variant="note" tone="muted">
                      {used} {used === 1 ? 'item' : 'items'}
                      {container.truncated ? ' shown' : ''}
                    </Text>
                  )}
                </span>
                <Icon icon={ChevronRight} className="col-start-3 row-start-1" size="sm" />
              </button>
            );
          })
        ) : (
          <Text variant="bodySmall" tone="muted" className="px-3">
            Add a field to track details like status or due date.
          </Text>
        )}
      </section>
    </>
  );
}
