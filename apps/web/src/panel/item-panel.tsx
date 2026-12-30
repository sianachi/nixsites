import { Activity as CollaborationActivity } from '../collaboration/activity';
import { ReviewPanel, useReviewDraft } from '../collaboration/review-panel';
import { items, structure, supportsReview } from '@nix/api-client';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { Button, Icon, Segmented, Text, cn, focusRing, useUndo } from '@nix/ui';
import {
  ArrowLeft,
  ChevronDown,
  ClipboardCheck,
  Globe,
  History,
  Link2,
  ListTree,
  MessageSquare,
  Settings2,
} from 'lucide-react';
import { Activity, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import { ErrorPanel } from '@nix/web-foundation/components/states/status-panels';
import { BacklinksPane } from '../links/backlinks-panel';
import { readComments, useItemComments } from '@nix/web-editor/editor/comment-anchors';
import { CommentsPane } from './comments-pane';
import { ItemSettingsPane } from './item-settings-pane';
import { OutlinePane } from './outline-pane';
import { PropertyPanel } from '@nix/web-collections/properties/property-panel';
import { useCanPublishSites } from '@nix/web-settings/settings/publishing/publishing-preference';
import { SitePane } from '@nix/web-sites/sites/site-pane';
import type { ItemProperties } from '@nix/web-collections/properties/use-item-properties';
import type { ContainerData } from '@nix/web-collections/core/use-container';
import { SettingsOverview } from '@nix/web-views/core/settings-overview';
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
  { value: 'site', label: 'Site', icon: Globe },
] as const;

const COLLABORATION = [
  {
    value: 'comments',
    label: 'Comments',
    icon: MessageSquare,
    colour: 'from-series-3/20',
    badge: 'bg-series-3/20 text-series-3',
  },
  {
    value: 'review',
    label: 'Review & share',
    icon: ClipboardCheck,
    colour: 'from-accent/20',
    badge: 'bg-accent/15 text-accent-text',
  },
  {
    value: 'catchup',
    label: 'Catch up',
    icon: History,
    colour: 'from-series-4/20',
    badge: 'bg-series-4/20 text-series-4',
  },
] as const;

type ConfigurationPane = (typeof SETTINGS)[number]['value'];
export type Pane =
  ConfigurationPane | (typeof TOOLS)[number]['value'] | (typeof COLLABORATION)[number]['value'];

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
}

export function ItemPanel({
  container,
  details,
  onClose,
  pane,
  initialViewId,
  onPaneChange,
  focusThreadId,
}: ItemPanelProps): ReactNode {
  const [showDetails, setShowDetails] = useState(true);
  const reviewDraft = useReviewDraft();
  const [selection, setSelection] = useState({
    fields: { id: undefined as string | undefined, revision: 0 },
    views: { id: initialViewId, revision: 0 },
  });
  const sitesEnabled = useCanPublishSites();
  const comments = useItemComments(details.item?.id ?? null);
  const openComments = comments.threads.filter((thread) => thread.resolvedAt === null).length;
  const commentsAvailable =
    details.item?.type === 'note' && details.item.settings?.comments === true;
  const itemTitle = details.item ? details.item.title || 'Untitled' : 'This item';
  const configuring = isConfigurationPane(pane);
  const activePanel = useRef<HTMLElement>(null);
  const previousPane = useRef(pane);
  useLayoutEffect(() => {
    // The overview and the tool have separate buttons. Follow the same tool across the switch.
    const previous = previousPane.current;
    previousPane.current = pane;
    const tool = configuring ? previous : pane;
    if (previous === pane || isConfigurationPane(tool)) return;
    activePanel.current?.querySelector<HTMLButtonElement>(`[data-item-tool="${tool}"]`)?.focus();
  }, [configuring, pane]);

  const [visitedSettings, setVisitedSettings] = useState(configuring);
  if (configuring && !visitedSettings) setVisitedSettings(true);
  const configuration = configuring ? pane : 'details';
  const collaboration = COLLABORATION.filter(({ value }) =>
    value === 'comments' ? commentsAvailable : supportsReview(details.item?.type),
  );
  const collaborating = COLLABORATION.some((tool) => tool.value === pane);
  const sections = collaboration.length ? (
    <div
      role="group"
      aria-label="Collaboration tools"
      className="flex min-w-0 gap-2 @lg/settings:gap-3"
    >
      {collaboration.map((tool) => {
        const count = tool.value === 'comments' && openComments > 0;
        const selected = pane === tool.value;
        return (
          <button
            key={tool.value}
            data-item-tool={tool.value}
            type="button"
            aria-label={count ? `Comments (${String(openComments)})` : tool.label}
            aria-current={selected ? 'true' : undefined}
            className={cn(
              'flex min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-lg border bg-surface-raised bg-linear-to-br to-surface-raised px-1 py-2 shadow-sm transition-colors hover:border-accent active:bg-accent/10 @md/settings:flex-row @md/settings:justify-start @md/settings:gap-2 @md/settings:px-3 @md/settings:py-3',
              tool.colour,
              selected ? 'border-accent ring-1 ring-accent' : 'border-divider',
              focusRing,
            )}
            onClick={() => {
              onPaneChange(tool.value);
            }}
          >
            <span
              className={cn(
                'relative grid size-9 shrink-0 place-items-center rounded-lg',
                tool.badge,
              )}
            >
              <Icon icon={tool.icon} />
              {count ? (
                <Text
                  as="span"
                  variant="caption"
                  className="absolute -top-1 -right-2 rounded-full bg-surface-raised px-1 font-semibold text-foreground shadow-sm @md/settings:hidden"
                >
                  {openComments > 99 ? '99+' : openComments}
                </Text>
              ) : null}
            </span>
            <Text as="span" variant="bodySmall" className="font-semibold">
              {tool.value === 'review' ? (
                <>
                  <span className="@md/settings:hidden">Review</span>
                  <span className="hidden @md/settings:inline">Review &amp; share</span>
                </>
              ) : (
                tool.label
              )}
            </Text>
            {count ? (
              <Text
                as="span"
                variant="note"
                className="ml-auto hidden rounded-full bg-surface-raised px-2 py-1 font-semibold @md/settings:inline"
              >
                {openComments}
              </Text>
            ) : null}
          </button>
        );
      })}
    </div>
  ) : null;
  const toolButtons = (
    <div role="group" aria-label="Item tools" className="flex flex-wrap items-center gap-1">
      {TOOLS.filter((tool) => sitesEnabled || tool.value !== 'site').map((tool) => (
        <Button
          key={tool.value}
          data-item-tool={tool.value}
          variant="ghost"
          aria-current={pane === tool.value ? 'true' : undefined}
          className={cn(pane === tool.value && 'bg-accent/10')}
          onClick={() => {
            onPaneChange(tool.value);
          }}
        >
          <Icon icon={tool.icon} size="sm" />
          {tool.label}
        </Button>
      ))}
    </div>
  );

  // A modal makes the editor inert. Close it before moving the caret or opening an anchor.
  const returnToNote = (jump: () => void): void => {
    onClose();
    requestAnimationFrame(jump);
  };
  const toolContent = configuring ? null : (
    <aside
      ref={activePanel}
      aria-label="Item tools"
      className="@container/settings -mx-1 flex min-h-0 min-w-0 flex-1 flex-col gap-2"
    >
      <Button
        variant="subtle"
        className="mx-1 shrink-0 self-start"
        aria-label="Back to item settings"
        onClick={() => {
          onPaneChange('details');
        }}
      >
        <span className="grid size-7 place-items-center rounded-md bg-accent/15 text-accent-text">
          <Icon icon={ArrowLeft} size="sm" />
        </span>
        <Text variant="bodySmall" as="span" className="font-semibold">
          Item settings
        </Text>
      </Button>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-1">
        <div className="flex min-w-0 shrink-0 flex-col gap-2">
          <Text as="h2" variant="h3" truncate title={itemTitle}>
            {itemTitle}
          </Text>
          {collaborating ? sections : toolButtons}
        </div>
        <div
          key={pane}
          className="flex min-w-0 shrink-0 flex-col gap-3 border-t border-divider pt-3"
        >
          {pane === 'catchup' && details.item && supportsReview(details.item.type) ? (
            <CollaborationActivity itemId={details.item.id} initialFilter="unseen" />
          ) : pane === 'review' && details.item && supportsReview(details.item.type) ? (
            <ReviewPanel
              draft={reviewDraft}
              itemId={details.item.id}
              title={itemTitle}
              textNote={details.item.type === 'note'}
              openComments={
                commentsAvailable
                  ? () => {
                      onPaneChange('comments');
                    }
                  : undefined
              }
              enableSuggestions={
                details.item.settings?.suggesting
                  ? undefined
                  : () => details.setSettings({ suggesting: true })
              }
              enableComments={
                commentsAvailable
                  ? undefined
                  : async () => {
                      const refused = await details.setSettings({ comments: true });
                      if (refused === null && details.item) readComments(details.item.id).refresh();
                      return refused;
                    }
              }
            />
          ) : pane === 'site' && sitesEnabled && details.item !== null ? (
            <SitePane itemId={details.item.id} title={details.item.title} />
          ) : pane === 'comments' && commentsAvailable ? (
            <CommentsPane
              itemId={details.item.id}
              focusThreadId={focusThreadId}
              onReturnToNote={returnToNote}
            />
          ) : pane === 'outline' ? (
            <OutlinePane onJump={returnToNote} />
          ) : pane === 'links' ? (
            <BacklinksPane itemId={details.item?.id ?? null} />
          ) : (
            <Text variant="note" tone="muted">
              This tool is unavailable.
            </Text>
          )}
        </div>
      </div>
    </aside>
  );
  if (!visitedSettings) return toolContent;
  // Keep pending field and view edits while a tool is open.
  return (
    <>
      {toolContent}
      <Activity mode={configuring ? 'visible' : 'hidden'}>
        <aside
          ref={configuring ? activePanel : undefined}
          aria-label="Item settings"
          className="@container/settings -mx-1 flex min-h-0 min-w-0 flex-1 flex-col gap-3"
        >
          {configuration === 'details' ? (
            <div className="mx-1 flex shrink-0 items-center gap-2 pr-12 any-pointer-coarse:min-h-(--control-lg)">
              <span className="grid size-7 place-items-center rounded-md bg-accent/15 text-accent-text">
                <Icon icon={Settings2} size="sm" />
              </span>
              <Text variant="bodySmall" as="span" className="font-semibold">
                Item settings
              </Text>
            </div>
          ) : null}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-1">
            {configuration === 'details' ? (
              <div className="flex min-w-0 shrink-0 items-center gap-3">
                <Text variant="h3" as="h3" className="min-w-0 break-words">
                  {itemTitle}
                </Text>
                {container.status === 'ready' ? (
                  <Text
                    as="span"
                    variant="note"
                    className="shrink-0 rounded-full bg-foreground/5 px-2 py-1"
                  >
                    {container.children.length}
                    {container.truncated ? '+' : ''}{' '}
                    {container.children.length === 1 && !container.truncated ? 'item' : 'items'}
                  </Text>
                ) : null}
              </div>
            ) : (
              <div className="flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-divider pb-3">
                <Segmented
                  label="What to configure"
                  options={SETTINGS}
                  value={configuration}
                  onChange={onPaneChange}
                />
                {details.item?.title ? (
                  <Text
                    variant="bodySmall"
                    tone="muted"
                    className="min-w-0 flex-1 truncate text-end"
                  >
                    {details.item.title}
                  </Text>
                ) : null}
              </div>
            )}
            <StructureDraftProvider container={container}>
              {configuration === 'details' ? (
                <SettingsOverview
                  container={container}
                  onClose={onClose}
                  onSelect={(next, id) => {
                    if (id !== undefined)
                      setSelection((current) => ({
                        ...current,
                        [next]: { id, revision: current[next].revision + 1 },
                      }));
                    onPaneChange(next);
                  }}
                />
              ) : null}
              <StructureEditors
                pane={configuration}
                container={container}
                selection={selection}
                onClose={onClose}
              />
              <StructureActions show={configuration !== 'details'} onClose={onClose} />
            </StructureDraftProvider>
            {configuration === 'details' && sections ? (
              <section className="flex shrink-0 flex-col gap-3 border-t border-divider pt-3">
                <Text as="h3" variant="h5">
                  Collaboration
                </Text>
                {sections}
              </section>
            ) : null}
            {configuration === 'details' ? (
              <section className="shrink-0 border-t border-divider pt-3">
                <Button
                  variant="ghost"
                  aria-current="true"
                  aria-expanded={showDetails}
                  onClick={() => {
                    setShowDetails(!showDetails);
                  }}
                >
                  This item{' '}
                  <Icon icon={ChevronDown} size="sm" className={showDetails ? 'rotate-180' : ''} />
                </Button>
                <div hidden={!showDetails}>
                  <div className="grid grid-cols-1 gap-5 p-1 @2xl/settings:grid-cols-2 @2xl/settings:gap-8">
                    <div className="flex min-w-0 flex-col gap-3">
                      <Text variant="note" tone="muted">
                        Changes here save immediately.
                      </Text>
                      <DetailsPane details={details} />
                      {toolButtons}
                    </div>
                    <ItemSettingsPane details={details} />
                  </div>
                </div>
              </section>
            ) : null}
          </div>
        </aside>
      </Activity>
    </>
  );
}

/** Keep the selected field, scroll and pending controls across tab changes without mounting
 * expensive editors on first open or running inactive subscriptions. */
function StructureEditors({
  pane,
  selection,
  container,
  onClose,
}: {
  readonly pane: ConfigurationPane;
  readonly selection: Record<
    'fields' | 'views',
    { readonly id: string | undefined; readonly revision: number }
  >;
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
            <SchemaEditor
              key={selection.fields.revision}
              initialFieldKey={selection.fields.id}
              container={container}
              open
              onClose={onClose}
              inline
            />
          </div>
        </Activity>
      ) : null}
      {visited.views ? (
        <Activity mode={pane === 'views' ? 'visible' : 'hidden'}>
          <div className="flex min-h-36 min-w-0 flex-1 flex-col overflow-hidden">
            <ViewEditor
              container={container}
              key={selection.views.revision}
              initialViewId={selection.views.id}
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
