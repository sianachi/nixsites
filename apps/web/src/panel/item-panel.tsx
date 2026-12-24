import { items, structure } from '@nix/api-client';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { Button, Icon, Segmented, Text, cn, useUndo } from '@nix/ui';
import { Globe, Link2, ListTree, MessageSquare, Settings2 } from 'lucide-react';
import { Activity, useState, type ReactNode } from 'react';

import { ErrorPanel } from '@nix/web-foundation/components/states/status-panels';
import { BacklinksPane } from '../links/backlinks-panel';
import { useItemComments } from '@nix/web-editor/editor/comment-anchors';
import { CommentsPane } from './comments-pane';
import { ItemSettingsPane } from './item-settings-pane';
import { OutlinePane } from './outline-pane';
import { PropertyPanel } from '@nix/web-collections/properties/property-panel';
import { useCanPublishSites } from '@nix/web-settings/settings/publishing/publishing-preference';
import { SitePane } from '@nix/web-sites/sites/site-pane';
import type { ItemProperties } from '@nix/web-collections/properties/use-item-properties';
import type { ContainerData } from '@nix/web-collections/core/use-container';
import { SchemaEditor } from '@nix/web-views/core/schema-editor';
import { ViewEditor } from '@nix/web-views/core/view-editor';
import { StructureDraftProvider, StructureActions } from '@nix/web-views/core/structure-draft';

const SETTINGS = [
  { value: 'details', label: 'This item' },
  { value: 'fields', label: 'Fields' },
  { value: 'views', label: 'Views' },
] as const;

const TOOLS = [
  { value: 'links', label: 'Backlinks', icon: Link2 },
  { value: 'outline', label: 'Outline', icon: ListTree },
  { value: 'comments', label: 'Comments', icon: MessageSquare },
  { value: 'site', label: 'Site', icon: Globe },
] as const;

type ConfigurationPane = (typeof SETTINGS)[number]['value'];
export type Pane = ConfigurationPane | (typeof TOOLS)[number]['value'];

export function isConfigurationPane(pane: Pane): pane is ConfigurationPane {
  return pane === 'details' || pane === 'fields' || pane === 'views';
}

export interface ItemPanelProps {
  readonly container: ContainerData;
  readonly details: ItemProperties;
  readonly onClose: () => void;
  readonly pane: Pane;
  readonly initialViewId?: string | undefined;
  readonly onPaneChange: (pane: Pane) => void;
  readonly focusThreadId: string | null;
  readonly drawer: boolean;
}

export function ItemPanel({
  container,
  details,
  onClose,
  pane,
  initialViewId,
  onPaneChange,
  focusThreadId,
  drawer,
}: ItemPanelProps): ReactNode {
  const sitesEnabled = useCanPublishSites();
  const comments = useItemComments(details.item?.id ?? null);
  const openComments = comments.threads.filter((thread) => thread.resolvedAt === null).length;
  const commentsAvailable =
    details.item?.type === 'note' && details.item.settings?.comments === true;
  const tools = TOOLS.filter(
    (tool) =>
      (sitesEnabled || tool.value !== 'site') && (commentsAvailable || tool.value !== 'comments'),
  );
  const toolButtons = (
    <div role="group" aria-label="Item tools" className="flex flex-wrap items-center gap-1">
      {tools.map((tool) => (
        <Button
          key={tool.value}
          variant="ghost"
          aria-current={pane === tool.value ? 'true' : undefined}
          className={cn(pane === tool.value && 'bg-foreground/10')}
          onClick={() => {
            onPaneChange(tool.value);
          }}
        >
          <Icon icon={tool.icon} size="sm" />
          {tool.value === 'comments' && openComments > 0
            ? `Comments (${String(openComments)})`
            : tool.label}
        </Button>
      ))}
    </div>
  );

  if (!isConfigurationPane(pane)) {
    // These tools need to interact with the document, for example when jumping to a heading.
    return (
      <aside
        aria-label="Item tools"
        className={cn(
          'flex min-h-0 min-w-0 flex-1 flex-col bg-surface',
          drawer &&
            'pt-[max(env(safe-area-inset-top),var(--spacing)*3)] pb-[max(env(safe-area-inset-bottom),var(--spacing)*3)]',
        )}
      >
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-3">
          {toolButtons}
          {pane === 'site' && sitesEnabled && details.item !== null ? (
            <SitePane itemId={details.item.id} title={details.item.title} />
          ) : pane === 'comments' && commentsAvailable ? (
            <CommentsPane itemId={details.item.id} focusThreadId={focusThreadId} />
          ) : pane === 'outline' ? (
            <OutlinePane />
          ) : pane === 'links' ? (
            <BacklinksPane itemId={details.item?.id ?? null} />
          ) : (
            <Text variant="note" tone="muted">
              This tool is unavailable.
            </Text>
          )}
        </div>
        <Button
          variant="ghost"
          className="shrink-0 self-start"
          onClick={() => {
            onPaneChange('details');
          }}
        >
          <Icon icon={Settings2} size="sm" /> Configure this item
        </Button>
      </aside>
    );
  }

  // On a phone in landscape with the keyboard up, allow the whole dialog body to scroll
  // before the footer can squeeze the editor out of reach.
  return (
    <aside
      aria-label="Item settings"
      className="@container/settings flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain"
    >
      <div className="flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-divider pb-3">
        <Segmented
          label="What to configure"
          options={SETTINGS}
          value={pane}
          onChange={onPaneChange}
        />
        {pane !== 'details' && details.item?.title ? (
          <Text variant="bodySmall" tone="muted" className="min-w-0 flex-1 truncate text-end">
            {details.item.title}
          </Text>
        ) : null}
      </div>
      {pane === 'details' ? (
        <div className="min-h-36 flex-1 overflow-y-auto overscroll-contain">
          <div className="grid grid-cols-1 gap-5 p-1 @2xl/settings:grid-cols-2 @2xl/settings:gap-8">
            <div className="flex min-w-0 flex-col gap-3">
              <Text variant="h4" as="h3" className="break-words">
                {details.item?.title ?? 'This item'}
              </Text>
              <Text variant="note" tone="muted">
                Changes here save immediately. Use Fields to set up properties for this item and the
                items inside.
              </Text>
              <DetailsPane details={details} />
              {toolButtons}
            </div>
            <ItemSettingsPane details={details} />
          </div>
        </div>
      ) : null}
      <StructureDraftProvider container={container}>
        <StructureEditors
          pane={pane}
          container={container}
          initialViewId={initialViewId}
          onClose={onClose}
        />
        <StructureActions show={pane !== 'details'} onClose={onClose} />
      </StructureDraftProvider>
    </aside>
  );
}

/** Keep the selected field, scroll and pending controls across tab changes without mounting
 * expensive editors on first open or running inactive subscriptions. */
function StructureEditors({
  pane,
  initialViewId,
  container,
  onClose,
}: {
  readonly pane: ConfigurationPane;
  readonly initialViewId: string | undefined;
  readonly container: ContainerData;
  readonly onClose: () => void;
}): ReactNode {
  const [visited, setVisited] = useState({ fields: false, views: false });
  if (pane !== 'details' && !visited[pane]) setVisited({ ...visited, [pane]: true });
  return (
    <>
      {visited.fields ? (
        <Activity mode={pane === 'fields' ? 'visible' : 'hidden'}>
          <div className="flex min-h-36 min-w-0 flex-1 flex-col overflow-hidden">
            <SchemaEditor container={container} open onClose={onClose} inline />
          </div>
        </Activity>
      ) : null}
      {visited.views ? (
        <Activity mode={pane === 'views' ? 'visible' : 'hidden'}>
          <div className="flex min-h-36 min-w-0 flex-1 flex-col overflow-hidden">
            <ViewEditor
              container={container}
              initialViewId={initialViewId}
              open
              onClose={onClose}
              inline
            />
          </div>
        </Activity>
      ) : null}
    </>
  );
}

function DetailsPane({ details }: { readonly details: ItemProperties }): ReactNode {
  const undo = useUndo();
  const client = useApiClient();
  const properties = details.schema?.properties ?? [];
  if (details.error !== null) {
    return (
      <ErrorPanel
        title="This item's details could not be loaded"
        detail={details.error}
        action={
          <Button variant="secondary" onClick={details.retry}>
            Retry
          </Button>
        }
      />
    );
  }

  const { item } = details;
  if (item === null) return null;
  if (!details.loading && properties.length === 0) {
    return (
      <Text variant="bodySmall" tone="muted">
        No fields on this item yet.
      </Text>
    );
  }
  return (
    <PropertyPanel
      key={item.id}
      compact
      item={item}
      properties={properties}
      loading={details.loading}
      onChange={async (changes) => {
        const previous = Object.fromEntries(
          Object.keys(changes).map((key) => [key, item.properties[key] ?? null]),
        );
        const refusal = await details.write(changes);
        if (refusal === null) {
          const property = properties.find((entry) => Object.hasOwn(changes, entry.key));
          undo.push(`Changed ${property?.label ?? 'details'} on “${item.title}”`, async () => {
            try {
              const current = await client.query(items.itemById(item.id), { forceRefresh: true });
              const stale = Object.entries(changes).some(
                ([key, value]) =>
                  JSON.stringify(current.properties[key] ?? null) !== JSON.stringify(value ?? null),
              );
              if (stale) {
                undo.notify('This value changed since you saved it.');
                return;
              }
              await client.execute(structure.setItemProperties(item.id, previous));
            } catch {
              undo.notify('Could not undo the change. Check the item and try again.');
            }
          });
        }
        return refusal;
      }}
    />
  );
}
