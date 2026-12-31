import { Button, Field, Icon, Input, Select, Text } from '@nix/ui';
import { ChevronDown, ChevronUp, Plus, Trash2 } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { useOptionalWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { workspaceRootPath } from '@nix/web-foundation/lib/item-link';

import { DOCUMENT_VIEW, type View } from '@nix/web-collections/core/container-model';
import { EditorShell } from './editor-shell';
import type { ContainerData } from '@nix/web-collections/core/use-container';
import { viewConfigureHref } from '@nix/web-collections/core/view-configure-route';
import { OpensAsSection } from './opens-as-section';
import { findViewKind } from './view-kinds';
import { ViewTypePicker } from './view-type-picker';
import { StudioPreview } from '../wizard/creation-studio-preview';
import { useStructureDraft } from './structure-draft';
import { StructuredViewConfiguration } from './structured-view-configuration';
import { viewDependencies } from './view-dependencies';

/**
 * Adding and configuring the ways a folder can be looked at.
 *
 * **Order is part of what is being edited**, which is why this saves the whole set rather than one
 * view at a time: a switcher's entries get dragged into an order about as often as an individual
 * view gets renamed, and per-view saves would make a reorder a sequence of writes that can
 * half-apply.
 *
 * The configuration a view needs depends on its kind, and only the fields that apply are shown. A
 * board offered a date property, or a calendar offered a grouping property, would be an invitation
 * to configure something the renderer ignores.
 */

export interface ViewEditorProps {
  readonly container: ContainerData;
  readonly open: boolean;
  readonly onClose: () => void;

  /** Renders as a column in the settings panel rather than as a dialog over the view. */
  readonly inline?: boolean;
  readonly initialViewId?: string | undefined;
}

export function ViewEditor(props: ViewEditorProps): ReactNode {
  return props.inline ? <SettingsViews {...props} /> : <StandaloneViews {...props} />;
}

function StandaloneViews({ container, open, onClose }: ViewEditorProps): ReactNode {
  const stored = container.views?.views ?? [];
  const [draft, setDraft] = useState<readonly View[]>(stored);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const navigate = useNavigate();
  const root = workspaceRootPath(useOptionalWorkspace()?.workspaceId);

  const [openedWith, setOpenedWith] = useState(open);
  if (open !== openedWith) {
    setOpenedWith(open);
    if (open) {
      setDraft(stored);
      setError(null);
    }
  }

  async function save(): Promise<void> {
    setSaving(true);
    setError(null);

    // **The first view an item is given becomes what it opens on.** Building a board and watching
    // the screen not change is the whole of the bug this exists to prevent: the item kept opening
    // on its document, because that is what it had always said, and the person had no reason to
    // suspect a switcher had appeared above the thing they were already looking at.
    //
    // Only the first. Once an item offers views, "document" is a choice somebody can have made
    // deliberately, and adding a second view must not overrule it.
    const first = stored.length === 0 && draft.length > 0 ? draft[0]?.id : undefined;

    const refusal =
      first === undefined
        ? await container.setViews(draft)
        : await container.setViews(draft, first);

    setSaving(false);

    if (refusal === null) {
      onClose();
      return;
    }

    setError(refusal);
  }

  return (
    <EditorShell
      inline={false}
      open={open}
      title="Views for this item"
      onClose={onClose}
      onSave={() => {
        void save();
      }}
      saving={saving}
      saveLabel="Save views"
    >
      <div className="flex flex-col gap-4">
        <Text variant="bodySmall" tone="muted">
          A view is a way of looking at this item. Everybody who can see it sees the same views.
        </Text>

        <OpensAsSection container={container} />

        {error === null ? null : (
          <Text variant="bodySmall" role="alert" className="border border-foreground px-3 py-2">
            {error}
          </Text>
        )}

        {draft.length === 0 ? (
          <Text variant="bodySmall" tone="muted">
            No child-item views yet. The item still opens its document.
          </Text>
        ) : null}

        {draft.map((view, index) => (
          <div key={view.id} className="flex flex-col gap-2 border border-divider p-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <div className="min-w-0 flex-1 basis-full">
                <Text variant="bodySmall" className="truncate">
                  {view.name}
                </Text>
                <Text variant="caption" tone="muted">
                  {findViewKind(view.kind)?.label ?? view.kind}
                  {view.companionViewId === null ? '' : ' · Has companion'}
                </Text>
              </div>

              {view.kind === 'custom' ? (
                <Text variant="caption" tone="muted">
                  Managed by AI
                </Text>
              ) : (
                <Button
                  variant="secondary"
                  disabled={viewConfigureHref(container.itemId, view) === null}
                  onClick={() => {
                    const href = viewConfigureHref(container.itemId, view);
                    if (href !== null) {
                      onClose();
                      void navigate(root + href);
                    }
                  }}
                >
                  Configure
                </Button>
              )}

              <OrderActions views={draft} index={index} onChange={setDraft} />
            </div>
          </div>
        ))}

        <AddView itemId={container.itemId} />
      </div>
    </EditorShell>
  );
}

function AddView({
  itemId,
  onLeave,
  disabled = false,
}: {
  readonly itemId: string | null;
  readonly onLeave?: () => void;
  readonly disabled?: boolean;
}): ReactNode {
  const navigate = useNavigate();
  const root = workspaceRootPath(useOptionalWorkspace()?.workspaceId);
  return (
    <ViewTypePicker
      trigger={(trigger) => (
        <Button {...trigger} variant="secondary" disabled={itemId === null || disabled}>
          <Icon icon={Plus} size="sm" />
          Add a view
        </Button>
      )}
      onChoose={(recipe) => {
        if (itemId === null) return;
        onLeave?.();
        void navigate(root + '/items/' + itemId + '/views/new/' + recipe.id);
      }}
    />
  );
}

function OrderActions({
  views,
  index,
  onChange,
}: {
  readonly views: readonly View[];
  readonly index: number;
  readonly onChange: (next: readonly View[]) => void;
}): ReactNode {
  const view = views[index];
  if (!view) return null;
  function move(by: number): void {
    const next = [...views];
    const other = next[index + by];
    if (!view || !other) return;
    next[index] = other;
    next[index + by] = view;
    onChange(next);
  }
  return (
    <>
      <Button
        variant="icon"
        aria-label={'Move ' + view.name + ' earlier'}
        title="Move earlier"
        disabled={index === 0}
        onClick={() => {
          move(-1);
        }}
      >
        <Icon icon={ChevronUp} size="sm" />
      </Button>
      <Button
        variant="icon"
        aria-label={'Move ' + view.name + ' later'}
        title="Move later"
        disabled={index === views.length - 1}
        onClick={() => {
          move(1);
        }}
      >
        <Icon icon={ChevronDown} size="sm" />
      </Button>
      <Button
        variant="icon"
        aria-label={'Remove ' + view.name}
        title="Remove view"
        onClick={() => {
          onChange(
            views
              .filter((candidate) => candidate.id !== view.id)
              .map((candidate) =>
                candidate.companionViewId === view.id
                  ? { ...candidate, companionViewId: null, companionPlacement: null }
                  : candidate,
              ),
          );
        }}
      >
        <Icon icon={Trash2} size="sm" />
      </Button>
    </>
  );
}

function Companion({
  view,
  views,
  onChange,
}: {
  readonly view: View;
  readonly views: readonly View[];
  readonly onChange: (next: View) => void;
}): ReactNode {
  const offered = views.filter(
    (candidate) => candidate.id !== view.id && candidate.companionViewId == null,
  );
  if (views.some((candidate) => candidate.companionViewId === view.id) || offered.length === 0)
    return null;
  return (
    <>
      <Field label="Companion view" hint="Show another saved view alongside this one.">
        {(control) => (
          <Select
            {...control}
            value={view.companionViewId ?? ''}
            onChange={(event) => {
              const target = event.target.value;
              onChange({
                ...view,
                companionViewId: target || null,
                companionPlacement: target ? (view.companionPlacement ?? 'below') : null,
              });
            }}
          >
            <option value="">None</option>
            {offered.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {view.companionViewId ? (
        <Field label="Placement">
          {(control) => (
            <Select
              {...control}
              value={view.companionPlacement ?? 'below'}
              onChange={(event) => {
                onChange({
                  ...view,
                  companionPlacement: event.target.value === 'beside' ? 'beside' : 'below',
                });
              }}
            >
              <option value="below">Below</option>
              <option value="beside">Side by side</option>
            </Select>
          )}
        </Field>
      ) : null}
    </>
  );
}

/** The settings dialog owns one draft shared by Fields and Views, including the opening choice. */
function SettingsViews({ container, onClose, initialViewId }: ViewEditorProps): ReactNode {
  const {
    views,
    setViews,
    resolvedViews,
    defaultView,
    setDefaultView,
    hideDocument,
    setHideDocument,
    effectiveFields,
    migrations,
    dirty,
    impact,
  } = useStructureDraft(container);
  const [selected, setSelected] = useState(initialViewId ?? defaultView);
  const [message, setMessage] = useState('');
  const picker = useRef<HTMLSelectElement>(null);
  const empty = useRef<HTMLDivElement>(null);
  const preview = useRef<HTMLElement>(null);
  const current = views.find((view) => view.id === selected) ?? views[0];
  const index = current === undefined ? -1 : views.indexOf(current);
  const visible = resolvedViews[index];
  const companion = resolvedViews.find((view) => view.id === visible?.companionViewId);
  const fields = current
    ? effectiveFields.flatMap((field) => {
        const uses = viewDependencies(current, field.key);
        return uses.length ? [{ field, uses }] : [];
      })
    : [];
  const sample = new Map(impact?.items.map((row) => [row.id, row.after]));
  const children = sample.size
    ? container.children.map((child) => {
        const after = sample.get(child.id);
        return after ? { ...child, properties: { ...after } } : child;
      })
    : container.children;
  function update(next: View): void {
    const configured =
      current?.groupBy !== next.groupBy ? { ...next, groupLimits: [], collapsedGroups: [] } : next;
    setViews((all) => all.map((entry) => (entry.id === next.id ? configured : entry)));
    setMessage('');
  }
  function order(next: readonly View[]): void {
    if (!current) return;
    if (next.length === views.length) {
      setSelected(current.id);
      setMessage(
        current.name +
          ' moved to position ' +
          String(next.indexOf(current) + 1) +
          ' of ' +
          String(next.length) +
          '.',
      );
    } else {
      const fallback = next[index] ?? next.at(-1);
      setSelected(fallback?.id ?? DOCUMENT_VIEW);
      if (current.id === defaultView)
        setDefaultView(hideDocument ? (next[0]?.id ?? DOCUMENT_VIEW) : DOCUMENT_VIEW);
      if (next.length === 0) setHideDocument(false);
      setMessage('Removed ' + current.name + ' from the draft. Its items stay in place.');
      queueMicrotask(() => (picker.current ?? empty.current)?.focus());
    }
    setViews(next);
  }
  if (initialViewId !== undefined && selected === initialViewId && current?.id !== initialViewId) {
    return (
      <Text variant="bodySmall" role="status">
        This view is missing from your pending changes. Discard the draft to reload the saved views.
      </Text>
    );
  }
  const openingPreferences = (
    <OpensAsSection
      container={{
        ...container,
        views: {
          ...container.views,
          views: [...views],
          default: defaultView,
          hideDocument,
          unrenderable: container.views?.unrenderable ?? [],
        },
        setDefaultView: (id) => {
          setDefaultView(id);
          return Promise.resolve(null);
        },
        setDocumentHidden: (hidden) => {
          if (hidden && defaultView === DOCUMENT_VIEW && views[0]) setDefaultView(views[0].id);
          setHideDocument(hidden);
          return Promise.resolve(null);
        },
      }}
    />
  );
  return (
    <div className="@container/viewSettings min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
      <div className="grid min-w-0 grid-cols-1 gap-4 @2xl/viewSettings:grid-cols-2 @2xl/viewSettings:gap-6">
        <section aria-label="Manage views" className="flex min-w-0 flex-col gap-4 p-1">
          {initialViewId === undefined ? (
            <div className="border-b border-divider pb-3">{openingPreferences}</div>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Text variant="h4" as="h3">
              Saved views
            </Text>
            <AddView itemId={container.itemId} onLeave={onClose} disabled={dirty} />
          </div>
          {dirty ? (
            <Text variant="note" tone="muted">
              Apply or discard your changes before starting a new view.
            </Text>
          ) : null}
          {message && dirty ? (
            <Text variant="note" role="status">
              {message}
            </Text>
          ) : null}
          {current === undefined ? (
            <div ref={empty} tabIndex={-1}>
              <Text variant="bodySmall" tone="muted">
                No child-item views yet. The item still opens its document.
              </Text>
            </div>
          ) : (
            <>
              <Field label="View to edit">
                {(control) => (
                  <Select
                    {...control}
                    ref={picker}
                    value={current.id}
                    onChange={(event) => {
                      setSelected(event.target.value);
                      setMessage('');
                    }}
                  >
                    {views.map((view) => (
                      <option key={view.id} value={view.id}>
                        {view.name || 'Untitled'} · {findViewKind(view.kind)?.label ?? view.kind}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <div className="flex flex-wrap items-center gap-2">
                <Text variant="note" tone="muted" className="flex-1">
                  {String(index + 1)} of {String(views.length)}
                </Text>
                <OrderActions views={views} index={index} onChange={order} />
              </div>
              <Field label="View name">
                {(control) => (
                  <Input
                    {...control}
                    value={current.name}
                    onChange={(event) => {
                      update({ ...current, name: event.target.value });
                    }}
                  />
                )}
              </Field>
              {current.kind === 'custom' ? (
                <Text variant="note" tone="muted">
                  Managed by AI
                </Text>
              ) : (
                <>
                  <Button
                    variant="ghost"
                    className="self-start @2xl/viewSettings:hidden"
                    onClick={() => {
                      preview.current?.focus();
                    }}
                  >
                    Show preview
                  </Button>
                  {migrations.some(({ key }) => viewDependencies(current, key).length > 0) ? (
                    <Text variant="note" tone="muted">
                      The preview includes your choice changes. Saved rules and column names update
                      when you apply them.
                    </Text>
                  ) : null}
                  <StructuredViewConfiguration
                    savedItemId={
                      container.views?.views.some(
                        (saved) => saved.id === current.id && saved.kind === current.kind,
                      )
                        ? container.itemId
                        : null
                    }
                    key={current.id}
                    view={current}
                    fields={effectiveFields}
                    showColumns={[
                      'list',
                      'board',
                      'sheet',
                      'gallery',
                      'calendar',
                      'timeline',
                      'form',
                    ].includes(current.kind)}
                    showSort={[
                      'list',
                      'board',
                      'sheet',
                      'gallery',
                      'calendar',
                      'timeline',
                      'drive',
                    ].includes(current.kind)}
                    onChange={update}
                  />
                </>
              )}
              <Companion view={current} views={views} onChange={update} />
            </>
          )}
          {initialViewId !== undefined ? (
            <div className="border-t border-divider pt-3">{openingPreferences}</div>
          ) : null}
        </section>
        {visible ? (
          <section
            ref={preview}
            tabIndex={-1}
            aria-label="View preview"
            className="flex min-w-0 flex-col gap-3 rounded-md bg-surface p-3 @2xl/viewSettings:sticky @2xl/viewSettings:top-0 @2xl/viewSettings:self-start"
          >
            {visible.kind === 'custom' ? (
              <>
                <Text variant="h4" as="h3">
                  Preview
                </Text>
                <Text variant="note" tone="muted">
                  Open this view to see the custom layout.
                </Text>
              </>
            ) : (
              <StudioPreview
                liveHeading="h3"
                draft={{
                  title: visible.name,
                  properties: effectiveFields,
                  view: visible,
                  companionKind: companion?.kind ?? null,
                  companionView: companion ?? null,
                  companionViewId: companion?.id ?? '',
                  companionPlacement: visible.companionPlacement ?? 'below',
                  publish: false,
                }}
                previewItems={children}
                previewTruncated={container.truncated}
                itemId={container.itemId}
              />
            )}
            {fields.length ? (
              <div className="flex min-w-0 flex-col gap-3 border-t border-divider pt-3">
                <Text variant="bodySmall" as="h4">
                  Fields used by this view
                </Text>
                {fields.map(({ field, uses }) => (
                  <div key={field.key} className="flex flex-wrap justify-between gap-2">
                    <Text variant="bodySmall" className="wrap-anywhere">
                      {field.label}
                    </Text>
                    <Text variant="note" tone="muted">
                      {uses.join(' · ')}
                    </Text>
                  </div>
                ))}
              </div>
            ) : null}
            <Button
              variant="ghost"
              className="self-start @2xl/viewSettings:hidden"
              onClick={() => {
                picker.current?.focus();
              }}
            >
              Back to settings
            </Button>
          </section>
        ) : null}
      </div>
    </div>
  );
}
