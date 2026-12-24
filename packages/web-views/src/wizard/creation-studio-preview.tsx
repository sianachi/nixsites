import { Checkbox, Field, Icon, Input, Segmented, Text, cn } from '@nix/ui';
import { ChevronRight, File, FileText, Image } from 'lucide-react';
import { useDeferredValue, useState, type ReactNode } from 'react';

import { resolveConfiguredColumns } from '@nix/web-collections/core/columns';
import {
  firstLine,
  readPropertyText,
  type Item,
  type PropertyDefinition,
  type PropertyValue,
  type View,
} from '@nix/web-collections/core/container-model';
import { isComputedType } from '@nix/web-collections/core/property-types';
import { useRuleContext } from '@nix/web-collections/core/use-rule-context';
import {
  driveBodyKindLabel,
  groupItems,
  resolveViewAxis,
} from '@nix/web-collections/core/view-axis';
import { decorateItems } from '@nix/web-collections/properties/computed';
import { PropertyInput } from '@nix/web-collections/properties/property-input';
import { useOptionalApiClient } from '@nix/web-platform/api/api-client-provider';
import { viewColour, viewPanel } from '../core/view-colour';
import { Drawing } from '../chart/chart-drawing';
import { chartCaption, chartKindOf, chartLabels } from '../chart/chart-model';
import { InteractiveFormRespondentPreview } from '../form/interactive-form-editor';
import { FormResults } from '../form/form-results';
import { resolveCardSize, CARD_SIZE_COVER } from '../gallery/card-size';
import { CoverPane } from '../gallery/cover-pane';
import { companionView, mergedFields, type StudioDraft } from './creation-studio-model';
import { exampleItems, previewChart, previewRows } from './studio-preview-data';
import {
  BoardPreview,
  CalendarPreview,
  MatrixPreview,
  TimelinePreview,
} from './studio-preview-layouts';
import { HabitPreview, RemotePreview } from './studio-preview-remote';

interface PreviewProps {
  readonly liveHeading?: 'h2' | 'h3' | undefined;
  readonly draft: StudioDraft;
  readonly itemId?: string | null | undefined;
  readonly existingProperties?: readonly PropertyDefinition[] | undefined;
  readonly previewItems?: readonly Item[] | undefined;
  readonly previewTruncated?: boolean | undefined;
  readonly compact?: boolean | undefined;
}

const SAMPLE_LIMIT = 100;

export function StudioPreview({
  draft: live,
  liveHeading,
  existingProperties = [],
  previewItems,
  previewTruncated = false,
  itemId,
  compact = false,
}: PreviewProps): ReactNode {
  const draft = useDeferredValue(live);
  const fields = mergedFields(draft.properties, existingProperties);
  const companion = companionView(draft, existingProperties);
  const [source, setSource] = useState<'examples' | 'empty'>('examples');
  const { view } = draft;
  const remote = view.kind === 'query' || view.kind === 'graph';
  const form = view.kind === 'form' || view.kind === 'interactive_form';
  const creating = previewItems === undefined && !itemId;
  const sample = creating && !remote && !form && source === 'examples';
  const items = sample ? exampleItems(view, fields) : (previewItems ?? []).slice(0, SAMPLE_LIMIT);
  const partial = previewTruncated || (previewItems?.length ?? 0) > SAMPLE_LIMIT;
  const context = { fields, items, compact, sample, itemId };
  const beside = companion !== null && draft.companionPlacement === 'beside';
  return (
    <div className="@container/preview grid min-w-0 gap-3 wrap-anywhere">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        {liveHeading ? (
          <Text
            variant="bodySmall"
            as={liveHeading}
            className="flex min-w-0 items-center gap-2 font-semibold"
          >
            <span className="size-2 shrink-0 rounded-full bg-accent-fill" />
            Live preview
            <Text variant="note" as="span" tone="muted" className="truncate">
              {draft.title.trim() || 'Untitled'}
            </Text>
          </Text>
        ) : (
          <div className="flex min-w-0 flex-col gap-1">
            <Text as="span" variant="note" className="flex items-center gap-1.5 font-medium">
              <span className="size-1.5 rounded-full bg-accent-fill" />
              Live preview
            </Text>
            <Text as="h2" variant="h4">
              {draft.title.trim() || 'Untitled'}
            </Text>
          </div>
        )}
        {!creating && ((!remote && !form) || companion !== null) ? (
          <Text variant="caption" tone="muted">
            {partial
              ? 'Partial preview · first ' + String(items.length) + ' loaded items'
              : String(items.length) + (items.length === 1 ? ' existing item' : ' existing items')}
          </Text>
        ) : null}

        {creating && !form && !remote ? (
          <Segmented
            label="Preview data"
            value={source}
            options={[
              { value: 'examples', label: 'Examples' },
              { value: 'empty', label: 'Empty' },
            ]}
            onChange={setSource}
          />
        ) : null}
      </div>
      {sample ? (
        <Text variant="caption" tone="muted">
          Example items won’t be created.
        </Text>
      ) : null}
      {form ? <Text variant="note">Test answers won’t be saved.</Text> : null}
      <div className={cn('grid min-w-0 gap-4', beside && '@xl/preview:grid-cols-2')}>
        <PreviewView {...context} view={view} />
        {companion !== null ? (
          <div className="grid min-w-0 content-start gap-2">
            <Text variant="note" as="h3">
              {companion.name} · {beside ? 'Beside on wider screens' : 'Below'}
            </Text>
            <PreviewView {...context} view={companion} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

interface ViewPreviewProps {
  readonly fields: readonly PropertyDefinition[];
  readonly items: readonly Item[];
  readonly view: View;
  readonly itemId?: string | null | undefined;
  readonly sample: boolean;
  readonly compact: boolean;
}

function PreviewView({
  fields,
  items,
  view,
  itemId,
  sample,
  compact,
}: ViewPreviewProps): ReactNode {
  const remote = view.kind === 'query' || view.kind === 'graph';
  const { context, principal, needsPrincipal } = useRuleContext(remote ? [] : view.filters);
  const limit = compact ? 2 : 6;
  if (remote) return <RemotePreview view={view} fields={fields} itemId={itemId} limit={limit} />;
  if (view.kind === 'interactive_form' && view.interactiveForm)
    return <InteractiveFormRespondentPreview form={view.interactiveForm} schema={fields} />;
  const { keys, definitions } = resolveConfiguredColumns(view, {
    properties: [...fields],
    declared: [],
    inherit: true,
  });
  if (view.kind === 'form')
    return (
      <QuickForm
        view={view}
        fields={fields}
        offered={keys.flatMap((k) => definitions.get(k) ?? [])}
      />
    );
  if (needsPrincipal && context.principalId === null)
    return (
      <Text variant="note">
        {principal === 'loading'
          ? 'Checking your filters…'
          : 'Can’t resolve filters that refer to you.'}
      </Text>
    );
  const rows = previewRows(decorateItems(items, fields), fields, view, context);
  const layout = { view, rows, fields, compact };
  const shown = rows.slice(0, limit);
  function label(key: string): string {
    return definitions.get(key)?.label ?? key;
  }
  function card(row: Item): ReactNode {
    const visible =
      view.kind === 'properties'
        ? fields.map((f) => f.key)
        : keys.filter((key) => key !== view.groupBy && key !== view.coverProperty);
    const detail = visible.slice(0, compact ? 1 : 5).flatMap((key) => {
      const value = firstLine(readPropertyText(row, key));
      return value || view.kind === 'properties' ? [label(key) + ' · ' + (value || 'Empty')] : [];
    });
    return (
      <div
        key={row.id}
        className="flex min-w-0 flex-col gap-1 rounded-md border border-divider bg-view-card p-2 shadow-sm"
      >
        {view.kind === 'gallery' && view.coverProperty ? (
          <Cover
            key={view.coverProperty}
            view={view}
            src={readPropertyText(row, view.coverProperty)}
            label={label(view.coverProperty)}
            sample={sample}
          />
        ) : null}
        <Text variant="bodySmall" className="line-clamp-2">
          {row.title || 'Untitled'}
        </Text>
        {detail.map((line, i) => (
          <Text key={i} variant="caption" tone="muted" className="line-clamp-2">
            {line}
          </Text>
        ))}
      </div>
    );
  }
  function body(): ReactNode {
    switch (view.kind) {
      case 'board':
        return <BoardPreview {...layout} card={card} />;
      case 'calendar':
        return <CalendarPreview {...layout} />;
      case 'timeline':
        return <TimelinePreview {...layout} />;
      case 'matrix':
        return <MatrixPreview {...layout} />;
      case 'chart': {
        const chart = previewChart(view, fields, rows);
        const labels = chartLabels(fields);
        const caption = chartCaption(chart, labels);
        return (
          <>
            <Text variant="note">{caption}</Text>
            {chart.buckets.length > 0 ? (
              <div className="min-w-0 overflow-x-auto">
                <Drawing
                  chart={chart}
                  kind={chartKindOf(chart.chartKind)}
                  labels={labels}
                  caption={caption}
                />
              </div>
            ) : null}
            {chart.unplaced > 0 ? (
              <Text variant="caption">{chart.unplaced} without dates</Text>
            ) : null}
            {chart.outsideWindow > 0 ? (
              <Text variant="caption">{chart.outsideWindow} outside this range</Text>
            ) : null}
            {chart.truncated ? (
              <Text variant="caption">Showing the first {chart.buckets.length} groups.</Text>
            ) : null}
          </>
        );
      }
      case 'sheet':
        return (
          <div className="min-w-0 overflow-x-auto">
            <table className="min-w-full text-left">
              <thead>
                <tr>
                  {['title', ...keys].map((k) => (
                    <th scope="col" className="border border-divider p-2" key={k}>
                      <Text variant="note">{k === 'title' ? 'Title' : label(k)}</Text>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.map((item) => (
                  <tr key={item.id}>
                    {['title', ...keys].map((k) => (
                      <td
                        className="max-w-44 min-w-24 border border-divider bg-background p-2"
                        key={k}
                      >
                        <Text className="line-clamp-2" variant="bodySmall">
                          {k === 'title' ? item.title || 'Untitled' : readPropertyText(item, k)}
                        </Text>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case 'checklist':
        return <Checklist key={view.doneProperty} view={view} fields={fields} items={shown} />;
      case 'habit_tracker':
        return rows.length ? <HabitPreview rows={shown} sample={sample} /> : null;
      case 'drive':
        return (
          <div
            className={cn(
              'grid gap-2',
              view.layout === 'grid' && 'grid-cols-2 @sm/preview:grid-cols-3',
            )}
          >
            {shown.map((item) => (
              <div
                className={cn(
                  'flex items-center gap-2 rounded-md bg-background p-2',
                  view.layout === 'grid' && 'flex-col text-center',
                )}
                key={item.id}
              >
                <Icon icon={item.type === 'file' ? File : FileText} />
                <Text variant="note">
                  {item.title || 'Untitled'} · {driveBodyKindLabel(item.type)}
                </Text>
              </div>
            ))}
            {view.sortBy === 'size' || view.sortBy === 'kind' ? (
              <Text variant="caption">Detailed file metadata loads when the drive opens.</Text>
            ) : null}
          </div>
        );
      case 'outline':
        return shown.map((item, i) => (
          <div
            key={item.id}
            className={cn('flex items-center gap-1', sample && i % 3 !== 0 && 'ps-5')}
          >
            {item.hasChildren || (sample && i % 3 === 0) ? (
              <Icon icon={ChevronRight} size="sm" />
            ) : null}
            <Text variant="bodySmall">{item.title || 'Untitled'}</Text>
          </div>
        ));
      default: {
        const axis = resolveViewAxis(fields, view.groupBy, { allowType: true });
        const size = resolveCardSize(view.cardSize);
        const grid =
          view.kind === 'gallery'
            ? cn(
                'grid gap-2',
                size === 'small'
                  ? 'grid-cols-3'
                  : size === 'medium'
                    ? 'grid-cols-2'
                    : 'grid-cols-1',
              )
            : 'grid min-w-0 gap-2';
        if (axis.kind !== 'ready') return <div className={grid}>{shown.map(card)}</div>;
        return groupItems(axis.axis, rows, view.groupOrder)
          .slice(0, limit)
          .map((group) => (
            <div
              key={group.group}
              className={cn(
                viewPanel,
                viewColour(axis.axis.declared.indexOf(group.group)).panel,
                'grid min-w-0 gap-2',
              )}
            >
              <Text variant="note">
                {group.label} ({group.items.length})
              </Text>
              {view.collapsedGroups?.includes(group.group) ? null : (
                <div className={grid}>{group.items.slice(0, compact ? 1 : 3).map(card)}</div>
              )}
            </div>
          ));
      }
    }
  }
  return (
    <div className="grid min-w-0 content-start gap-2">
      {rows.length === 0 ? (
        <Text variant="note">
          {items.length ? 'No items in this preview match the filters.' : 'No items yet.'}
        </Text>
      ) : null}
      {view.filters.length && rows.length ? (
        <Text variant="caption">
          {rows.length} of {items.length} match
        </Text>
      ) : null}
      {body()}
      {rows.length > limit && !['board', 'matrix', 'chart', 'calendar'].includes(view.kind) ? (
        <Text variant="caption" tone="muted">
          Preview limited to {limit} of {rows.length} items.
        </Text>
      ) : null}
    </div>
  );
}

function Cover({
  view,
  src,
  label,
  sample,
}: {
  readonly view: View;
  readonly src: string;
  readonly label: string;
  readonly sample: boolean;
}): ReactNode {
  const [failed, setFailed] = useState(false);
  const size = resolveCardSize(view.cardSize);
  const client = useOptionalApiClient();
  if (sample || !client)
    return (
      <div className={cn('flex items-center justify-center bg-surface', CARD_SIZE_COVER[size])}>
        <Icon icon={Image} />
        <Text variant="caption">{label}</Text>
      </div>
    );
  return (
    <CoverPane
      src={src}
      label={label}
      size={size}
      failed={failed}
      onFailure={() => {
        setFailed(true);
      }}
    />
  );
}

function Checklist({
  view,
  fields,
  items,
}: Pick<ViewPreviewProps, 'view' | 'fields' | 'items'>): ReactNode {
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const key =
    view.doneProperty ?? fields.find((f) => f.key === 'done' || f.type === 'completion')?.key;
  if (!key) return <Text variant="note">Choose a completion field.</Text>;
  const detail = view.columns.find((k) => k !== 'title' && k !== key);
  const checked = (row: Item) => overrides[row.id] ?? row.properties[key] === true;
  return (
    <>
      <Text variant="note">
        {items.filter(checked).length} of {items.length} done · Try checking a preview item
      </Text>
      {items.map((row) => (
        <Checkbox
          key={row.id}
          label={[row.title || 'Untitled', detail && readPropertyText(row, detail)]
            .filter(Boolean)
            .join(' · ')}
          checked={checked(row)}
          onChange={(e) => {
            const next = e.target.checked;
            setOverrides((current) => ({ ...current, [row.id]: next }));
          }}
        />
      ))}
    </>
  );
}

function QuickForm({
  fields,
  view,
  offered,
}: {
  readonly fields: readonly PropertyDefinition[];
  readonly view: View;
  readonly offered: readonly PropertyDefinition[];
}): ReactNode {
  const [values, setValues] = useState<Record<string, PropertyValue>>({});
  return (
    <div className="grid min-w-0 content-start gap-2">
      {view.mode === 'temporary' ? (
        <Text variant="note">Temporary calculations</Text>
      ) : (
        <Field label="Title" required>
          {(control) => <Input {...control} />}
        </Field>
      )}
      {offered
        .filter((f) => !isComputedType(f.type))
        .map((field) =>
          field.type === 'image' ? (
            <Text key={field.key} variant="note">
              {field.label} · Uploads are off in the preview.
            </Text>
          ) : (
            <PropertyInput
              key={field.key}
              item={{ title: '', properties: values }}
              property={field}
              allowInputStorage={false}
              onCommit={(value) => {
                setValues((current) => ({ ...current, [field.key]: value }));
              }}
            />
          ),
        )}
      <FormResults values={values} properties={fields} />
    </div>
  );
}
