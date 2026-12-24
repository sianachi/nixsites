import {
  cn,
  focusRing,
  Button,
  Checkbox,
  ChoiceButton,
  Field,
  Icon,
  Input,
  Segmented,
  Select,
  Text,
  useUndo,
} from '@nix/ui';
import { Check, ChevronDown, ChevronUp, Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';

import {
  uniqueIdentifier,
  type PropertyDefinition as PropertyDefinitionType,
  type View,
  type FormBlock,
} from '@nix/web-collections/core/container-model';
import { insertAt } from '../core/use-undo-remove';
import { LineListInput } from '../core/line-list-input';
import {
  PROPERTY_TYPES,
  isComputedType,
  isDateShaped,
  propertyTypeLabel,
} from '@nix/web-collections/core/property-types';
import type { ViewConfiguration } from '../core/view-kinds';
import { StructuredViewConfiguration } from '../core/structured-view-configuration';
import { FilterRulesEditor } from '../core/filter-rules-editor';
import {
  companionView,
  mergedFields,
  refreshViewProperties,
  type StudioDraft,
  type StudioIntent,
} from './creation-studio-model';
import { ViewIllustration } from '../core/view-illustration';
import { ViewTypePicker } from '../core/view-type-picker';
import {
  findStructuredRecipe,
  SMART_LIST_STARTERS,
  keyForProperty,
  type StructuredRecipe,
} from './structured-recipes';

export function BasicsStep({
  recipe,
  draft,
  onChange,
  showFields = true,
  onLayoutChange,
  existingProperties = [],
  intent = 'create',
}: {
  readonly recipe: StructuredRecipe;
  readonly draft: StudioDraft;
  readonly onChange: (draft: StudioDraft) => void;
  readonly showFields?: boolean;
  readonly onLayoutChange?: ((next: StructuredRecipe) => void) | undefined;
  readonly existingProperties?: readonly PropertyDefinitionType[];
  readonly intent?: StudioIntent;
}): ReactNode {
  const fields = mergedFields(draft.properties, existingProperties);
  const quick = !showFields || intent === 'edit';
  const editProperties = (properties: readonly PropertyDefinitionType[]): void => {
    const view = refreshViewProperties(
      draft.view,
      properties,
      existingProperties,
      draft.properties,
    );
    onChange({ ...draft, properties, view });
  };
  return (
    <section className="@container flex min-w-0 flex-col gap-4">
      {showFields ? (
        <Text variant="h3" as="h2">
          Basics
        </Text>
      ) : null}
      {!onLayoutChange ? (
        <div className="flex max-w-prose items-center gap-3">
          <span className="w-16 shrink-0">
            <ViewIllustration small kind={recipe.viewKind} />
          </span>
          <Text variant="note" tone="muted">
            {setupDescription(recipe)}
          </Text>
        </div>
      ) : null}
      <Field label="Name" className={showFields ? '' : '[&>label]:sr-only'}>
        {(control) => (
          <Input
            {...control}
            tone={showFields ? 'default' : 'plain'}
            placeholder={intent === 'create' ? 'Name this item' : 'Name this view'}
            value={draft.title}
            onChange={(event) => {
              onChange({ ...draft, title: event.target.value });
            }}
            className={
              showFields
                ? ''
                : 'min-h-(--control-lg) px-1 text-2xl font-semibold tracking-tight hover:bg-foreground/5'
            }
          />
        )}
      </Field>
      {onLayoutChange ? (
        intent === 'create' || showFields ? (
          <ViewTypePicker
            label="Change layout"
            trigger={(trigger) => (
              <ChoiceButton
                {...trigger}
                aria-label="Change layout"
                title="Change layout"
                label={recipe.label}
                detail={setupDescription(recipe)}
                illustration={<ViewIllustration small kind={recipe.viewKind} />}
                indicator={ChevronDown}
              />
            )}
            onChoose={onLayoutChange}
          />
        ) : (
          <LayoutChoices recipe={recipe} onChange={onLayoutChange} />
        )
      ) : null}
      {draft.view.kind === 'query' ? (
        <SmartListSetup draft={draft} fields={fields} onChange={onChange} />
      ) : (
        <>
          {quick ? (
            <QuickSetup
              draft={draft}
              fields={fields}
              onChange={onChange}
              editProperties={editProperties}
              showFields={showFields}
              collapseDisplay={intent === 'add' && !!onLayoutChange && !showFields}
            />
          ) : null}
          {showFields || ['form', 'sheet', 'properties'].includes(draft.view.kind) ? (
            <>
              {intent === 'create' ? null : (
                <Text variant="note" tone="muted">
                  Add fields here for the items inside. Manage existing fields in Item settings.
                </Text>
              )}
              <FieldsEditor
                properties={draft.properties}
                existingProperties={existingProperties}
                onChange={editProperties}
              />
            </>
          ) : null}
        </>
      )}
    </section>
  );
}

const layouts = ['board', 'list', 'sheet', 'calendar', 'timeline', 'gallery'].flatMap((id) => {
  const recipe = findStructuredRecipe(id);
  return recipe ? [recipe] : [];
});

function LayoutChoices({
  recipe,
  onChange,
}: {
  readonly recipe: StructuredRecipe;
  readonly onChange: (next: StructuredRecipe) => void;
}): ReactNode {
  const common = layouts.some((layout) => layout.id === recipe.id);
  return (
    <div role="group" aria-label="View layout" className="grid gap-2">
      <div className="flex items-center justify-between">
        <Text as="h2" variant="bodySmall" className="font-semibold">
          Layout
        </Text>
        <ViewTypePicker
          label="More layouts"
          trigger={(trigger) => (
            <Button {...trigger} variant="ghost">
              {common ? 'More layouts' : recipe.label}
              <Icon icon={ChevronDown} size="sm" />
            </Button>
          )}
          onChoose={onChange}
        />
      </div>
      <div className="grid grid-cols-3 gap-2 @xl:grid-cols-6">
        {layouts.map((layout) => {
          const active = layout.id === recipe.id;
          return (
            <button
              key={layout.id}
              type="button"
              aria-pressed={active}
              onClick={() => {
                onChange(layout);
              }}
              className={cn(
                'relative flex min-w-0 flex-col items-center gap-1 rounded-lg border p-2 transition-colors hover:border-accent active:bg-accent/15',
                active
                  ? 'border-accent bg-accent/10 ring-1 ring-accent'
                  : 'border-divider bg-surface-raised hover:bg-accent/5',
                focusRing,
              )}
            >
              <ViewIllustration small kind={layout.viewKind} />
              <Text as="span" variant="bodySmall" className="max-w-full truncate">
                {layout.id === 'sheet' ? 'Table' : layout.label}
              </Text>
              {active ? (
                <span className="absolute top-1 right-1 grid size-4 place-items-center rounded-full bg-accent-fill text-background">
                  <Icon icon={Check} size="sm" />
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function OptionsStep({
  draft,
  existingProperties,
  onChange,
}: {
  readonly draft: StudioDraft;
  readonly existingProperties: readonly PropertyDefinitionType[];
  readonly intent?: StudioIntent;
  readonly onChange: (draft: StudioDraft) => void;
}): ReactNode {
  const fields = mergedFields(draft.properties, existingProperties);
  return (
    <section className="@container flex min-w-0 flex-col gap-4">
      <div className="max-w-prose">
        <Text variant="h3" as="h2">
          Options
        </Text>
      </div>
      {draft.view.kind === 'query' ? null : (
        <StructuredViewConfiguration
          view={draft.view}
          fields={fields}
          showColumns={['board', 'list', 'sheet', 'form', 'gallery'].includes(draft.view.kind)}
          showSort={['list', 'sheet', 'drive'].includes(draft.view.kind)}
          showKindFilters={false}
          onChange={(view) => {
            onChange({ ...draft, view });
          }}
        />
      )}
      <CompanionSetup draft={draft} onChange={onChange} fields={fields} />
    </section>
  );
}

function CompanionSetup({
  draft,
  onChange,
  fields,
}: {
  readonly draft: StudioDraft;
  readonly onChange: (draft: StudioDraft) => void;
  readonly fields: readonly PropertyDefinitionType[];
}): ReactNode {
  const hasSelect = fields.some((property) => property.type === 'select');
  const hasDate = fields.some((property) => isDateShaped(property.type));
  const configuredCompanion = companionView(draft, fields);
  const offeredKinds = new Set(['list', 'sheet', 'board', 'calendar', 'gallery']);
  return (
    <>
      {draft.view.kind === 'interactive_form' ? (
        <Checkbox
          label="Publish a public response link"
          checked={draft.publish}
          onChange={(event) => {
            onChange({ ...draft, publish: event.target.checked });
          }}
        />
      ) : null}
      <Field
        label="Companion"
        hint={
          draft.view.kind === 'interactive_form'
            ? 'Show submitted responses alongside the form in this workspace.'
            : 'Show the same items in a second view.'
        }
      >
        {(control) => (
          <Select
            {...control}
            value={draft.companionKind ?? ''}
            onChange={(event) => {
              const companionKind = event.target.value.length === 0 ? null : event.target.value;
              onChange({
                ...draft,
                companionKind,
                companionView:
                  companionKind === null
                    ? null
                    : draft.companionView?.kind === companionKind
                      ? draft.companionView
                      : null,
              });
            }}
          >
            <option value="">None</option>
            {draft.companionKind !== null && !offeredKinds.has(draft.companionKind) ? (
              <option value={draft.companionKind}>
                {configuredCompanion?.name ?? draft.companionKind}
              </option>
            ) : null}
            <option value="list">List</option>
            <option value="sheet">Spreadsheet</option>
            <option value="board" disabled={!hasSelect}>
              Board
            </option>
            <option value="calendar" disabled={!hasDate}>
              Calendar
            </option>
            <option value="gallery">Gallery</option>
          </Select>
        )}
      </Field>
      {draft.companionKind === null ? null : (
        <Segmented
          label="Placement"
          value={draft.companionPlacement}
          options={[
            { value: 'below', label: 'Below' },
            { value: 'beside', label: 'Side by side' },
          ]}
          onChange={(companionPlacement) => {
            onChange({ ...draft, companionPlacement });
          }}
        />
      )}
    </>
  );
}

function setupDescription(recipe: StructuredRecipe): string {
  switch (recipe.id) {
    case 'board':
      return 'Each choice becomes a column. Moving a card changes its value. Cards without a value appear in Unset.';
    case 'calendar':
      return 'Choose the date that places each item on the calendar. Items without it stay in Unscheduled.';
    case 'timeline':
      return 'Each item starts on its first date. Add an end date to show a span. Items without a start stay in Unscheduled.';
    case 'gallery':
      return 'Choose a picture for each card or use titles alone.';
    case 'chart':
      return 'Count items or total a number for each group. Group by a date to see trends over time.';
    case 'form':
      return 'Pick the questions people answer. Each saved response becomes an item here.';
    case 'interactive-form':
      return 'Start with a question. Customize the form to add pages, branching and a confirmation message.';
    case 'sheet':
      return 'Each item becomes a row. Editing a cell updates the field on that item.';
    case 'query':
      return 'Save a search across the workspace. Matching items stay in their original locations.';
    case 'drive':
      return 'Choose how to display and sort the files and other items inside.';
    case 'habit-tracker':
      return 'Track habits in a weekly grid. Choose the days for each habit when you add it.';
    default:
      return recipe.detail;
  }
}

const FIELD_DEFAULTS = {
  groupBy: ['Stage', 'select'],
  rowBy: ['Category', 'select'],
  dateProperty: ['Start', 'date'],
  endDateProperty: ['End', 'date'],
  coverProperty: ['Picture', 'image'],
  doneProperty: ['Complete', 'checkbox'],
  measureProperty: ['Amount', 'number'],
} as const;

const CARD_FIELDS: readonly PropertyDefinitionType[] = [
  { key: 'owner', label: 'Owner', type: 'text', options: [], required: false },
  { key: 'due_date', label: 'Due date', type: 'due_date', options: [], required: false },
];

function DisplayOptions({
  collapsible,
  children,
}: {
  readonly collapsible: boolean;
  readonly children: ReactNode;
}): ReactNode {
  if (!collapsible) return children;
  return (
    <details className="group/display">
      <summary
        className={cn(
          'flex min-h-(--control-lg) cursor-pointer list-none items-center gap-2 rounded-md px-1 hover:bg-foreground/5 active:bg-foreground/10',
          focusRing,
        )}
      >
        <Icon icon={ChevronDown} size="sm" className="-rotate-90 group-open/display:rotate-0" />
        <Text variant="bodySmall" as="span" className="font-semibold">
          Display
        </Text>
      </summary>
      <div className="flex flex-col gap-3 p-2">{children}</div>
    </details>
  );
}

function QuickSetup({
  draft,
  fields,
  onChange,
  editProperties,
  showFields,
  collapseDisplay,
}: {
  readonly draft: StudioDraft;
  readonly fields: readonly PropertyDefinitionType[];
  readonly onChange: (draft: StudioDraft) => void;
  readonly editProperties: (properties: readonly PropertyDefinitionType[]) => void;
  readonly showFields: boolean;
  readonly collapseDisplay: boolean;
}): ReactNode {
  const { view, properties } = draft;
  const { kind } = view;
  const onView = (next: View): void => {
    onChange({ ...draft, view: next });
  };
  const card = kind === 'board' || kind === 'gallery';
  const shown = fields.filter(
    (field) =>
      !(kind === 'board' && field.key === view.groupBy) &&
      !(kind === 'gallery' && field.key === view.coverProperty) &&
      !(kind === 'form' && isComputedType(field.type)),
  );
  const visible =
    view.columns.length === 0 && !card ? ['title', ...fields.map((x) => x.key)] : view.columns;

  function quickField(slot: ViewConfiguration): ReactNode {
    const key = slot.field;
    const [suggestion, type] = FIELD_DEFAULTS[key];
    const measure = key === 'measureProperty';
    const title = measure
      ? 'Measure'
      : kind === 'board'
        ? 'What sets the columns?'
        : kind === 'calendar' && key === 'dateProperty'
          ? 'Which date places each item?'
          : slot.label;
    const selected = measure && view.measure !== 'sum' ? '' : (view[key] ?? '');
    const pairedKey =
      key === 'endDateProperty'
        ? 'dateProperty'
        : key === 'dateProperty'
          ? 'endDateProperty'
          : kind === 'matrix'
            ? key === 'rowBy'
              ? 'groupBy'
              : 'rowBy'
            : null;
    const other = pairedKey ? view[pairedKey] : null;
    const required =
      (key === 'groupBy' && kind !== 'list') || key === 'rowBy' || key === 'dateProperty';
    const usable = fields.filter(slot.accepts);
    const createValue = '$new';
    function bind(value: string): void {
      const create = value === createValue;
      const keySet = new Set(fields.map((field) => field.key));
      const label = uniqueIdentifier(suggestion, new Set(fields.map((field) => field.label)));
      const nextKey = create ? uniqueIdentifier(keyForProperty(label), keySet) : value || null;
      const extra: PropertyDefinitionType[] =
        create && nextKey !== null
          ? [
              {
                key: nextKey,
                label,
                type,
                required: false,
                options: type === 'select' ? ['To do', 'Doing', 'Done'] : [],
              },
            ]
          : [];
      const next: View = {
        ...view,
        ...slot.clears,
        [key]: nextKey,
        ...(pairedKey && nextKey && nextKey === other ? { [pairedKey]: selected || null } : {}),
        ...(kind === 'matrix' && nextKey === other ? { groupOrder: [] } : {}),
        ...(measure ? { measure: nextKey === null ? 'count' : 'sum' } : {}),
      };
      onChange({
        ...draft,
        properties: [...properties, ...extra],
        view: slot.normalize?.(next, [...fields, ...extra]) ?? next,
      });
    }
    return (
      <Field key={key} label={title}>
        {(control) => (
          <Select
            {...control}
            value={selected}
            onChange={(event) => {
              bind(event.target.value);
            }}
          >
            {required && selected !== '' ? null : (
              <option value="" disabled={required}>
                {measure ? 'Count items' : slot.emptyChoice}
              </option>
            )}
            {usable.map((field) => (
              <option key={field.key} value={field.key} disabled={field.key === other && !selected}>
                {measure ? 'Total of ' : ''}
                {field.label}
                {properties.some((x) => x.key === field.key) ? ' (new)' : ''}
                {field.key === other && selected ? ' (swap)' : ''}
              </option>
            ))}
            {slot.extraChoices?.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
            <option value={createValue}>Create a field · {propertyTypeLabel(type)}</option>
          </Select>
        )}
      </Field>
    );
  }

  return (
    <>
      <StructuredViewConfiguration
        view={view}
        fields={fields}
        onChange={onView}
        quickField={quickField}
        showColumns={false}
        showSort={['drive', 'list', 'sheet'].includes(kind)}
        showFilters={false}
      />
      <DisplayOptions
        collapsible={
          collapseDisplay &&
          (kind === 'board' || (shown.length > 0 && (card || kind === 'list' || kind === 'sheet')))
        }
      >
        {!showFields &&
        [
          'board',
          'calendar',
          'timeline',
          'gallery',
          'matrix',
          'checklist',
          'chart',
          'list',
        ].includes(kind) ? (
          <FieldsEditor
            properties={properties}
            existingProperties={fields.filter((field) => !properties.includes(field))}
            onChange={editProperties}
            quickView={view}
          />
        ) : null}
        {(card || kind === 'list' || kind === 'sheet' || kind === 'form') && shown.length > 0 ? (
          <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="mb-1">
              <Text as="span" variant="bodySmall">
                {card
                  ? 'Show on cards'
                  : kind === 'form'
                    ? 'Questions'
                    : kind === 'list'
                      ? 'Show beside each title'
                      : 'Visible columns'}
              </Text>
            </legend>
            {shown.map((field) => (
              <Checkbox
                key={field.key}
                label={field.label}
                checked={visible.includes(field.key)}
                onChange={(event) => {
                  const keys = event.target.checked
                    ? [...visible, field.key]
                    : visible.filter((key) => key !== field.key);
                  onView({ ...view, columns: keys.length === 0 ? ['title'] : keys });
                }}
              />
            ))}
          </fieldset>
        ) : null}
      </DisplayOptions>
      {kind === 'interactive_form' ? (
        <>
          <FirstQuestion view={view} onChange={onView} />
          <CompanionSetup draft={draft} fields={fields} onChange={onChange} />
        </>
      ) : null}
    </>
  );
}

function FirstQuestion({
  view,
  onChange,
}: {
  readonly view: View;
  readonly onChange: (view: View) => void;
}): ReactNode {
  const form = view.interactiveForm;
  const question = form?.pages
    .flatMap((page) => page.blocks)
    .find((block) => block.kind === 'field');
  if (!form || !question) return null;
  const update = (patch: Partial<FormBlock>): void => {
    const pages = form.pages.map((page) => ({
      ...page,
      blocks: page.blocks.map((block) => (block === question ? { ...block, ...patch } : block)),
    }));
    onChange({ ...view, interactiveForm: { ...form, pages } });
  };
  return (
    <>
      <Field label="First question">
        {(control) => (
          <Input
            {...control}
            value={question.text}
            onChange={(event) => {
              update({ text: event.target.value });
            }}
          />
        )}
      </Field>
      <Checkbox
        label="Require an answer"
        checked={question.required}
        onChange={(event) => {
          update({ required: event.target.checked });
        }}
      />
    </>
  );
}

function FieldsEditor({
  properties,
  existingProperties,
  quickView,
  onChange,
}: {
  readonly quickView?: View;
  readonly properties: readonly PropertyDefinitionType[];
  readonly existingProperties: readonly PropertyDefinitionType[];
  readonly onChange: (properties: readonly PropertyDefinitionType[]) => void;
}): ReactNode {
  const undo = useUndo();
  const taken = new Set(['title', ...existingProperties.map((field) => field.key)]);
  const all = [...properties, ...existingProperties];
  const suggestions =
    quickView?.kind === 'board'
      ? CARD_FIELDS.filter(
          (candidate) =>
            !all.some(
              (field) =>
                field.key === candidate.key ||
                field.label.toLowerCase() === candidate.label.toLowerCase() ||
                field.type === (candidate.key === 'owner' ? 'assignee' : 'due_date'),
            ),
        )
      : [];
  const latest = useRef({ properties, onChange });
  useEffect(() => {
    latest.current = { properties, onChange };
  });
  // Each undo reverses only its own change, applied to the fields as they are now.
  function apply(
    update: (current: readonly PropertyDefinitionType[]) => readonly PropertyDefinitionType[],
  ): void {
    latest.current.onChange(update(latest.current.properties));
  }
  function add(added: PropertyDefinitionType): void {
    onChange([...properties, added]);
    undo.push(`Added field “${added.label}”`, () => {
      apply((current) => current.filter((entry) => entry.key !== added.key));
    });
  }
  function swap(key: string, offset: number): void {
    apply((current) => {
      const next = [...current];
      const from = next.findIndex((entry) => entry.key === key);
      const a = next[from];
      const b = next[from + offset];
      if (a === undefined || b === undefined) return next;
      next[from] = b;
      next[from + offset] = a;
      return next;
    });
  }
  function move(property: PropertyDefinitionType, index: number, offset: number): void {
    swap(property.key, offset);
    undo.push(
      `Moved “${property.label || 'field'}” to position ${String(index + offset + 1)} of ${String(properties.length)}`,
      () => {
        swap(property.key, -offset);
      },
    );
  }
  function change(
    property: PropertyDefinitionType,
    label: string,
    forward: Partial<PropertyDefinitionType>,
    back: Partial<PropertyDefinitionType>,
  ): void {
    const set = (patch: Partial<PropertyDefinitionType>): void => {
      apply((current) =>
        current.map((entry) => (entry.key === property.key ? { ...entry, ...patch } : entry)),
      );
    };
    set(forward);
    undo.push(label, () => {
      set(back);
    });
  }
  return (
    <div className="@container/fields flex min-w-0 flex-col gap-3">
      {properties.map((property, index) => {
        if (quickView?.kind === 'list' && property.type !== 'select') return null;
        const unused =
          quickView &&
          ![
            quickView.groupBy,
            quickView.rowBy,
            quickView.dateProperty,
            quickView.endDateProperty,
            quickView.measureProperty,
            quickView.doneProperty,
            quickView.coverProperty,
            quickView.sortBy,
          ].includes(property.key) &&
          !(
            ['board', 'gallery', 'list'].includes(quickView.kind) &&
            quickView.columns.includes(property.key)
          );
        return (
          <div
            key={index}
            data-enter=""
            className="flex min-w-0 flex-col gap-3 rounded-md bg-surface p-3"
          >
            {unused ? (
              <Text variant="note" tone="muted">
                This field will still be created. Remove it if you no longer need it.
              </Text>
            ) : null}
            <div className="flex min-w-0 flex-wrap items-end gap-2 @md/fields:flex-nowrap">
              <div className="flex min-w-0 basis-full items-end gap-2 @md/fields:basis-0 @md/fields:flex-1">
                <Field
                  label={
                    quickView ? `New field · ${propertyTypeLabel(property.type)}` : 'Field name'
                  }
                  className="min-w-0 flex-1"
                >
                  {(control) => (
                    <Input
                      {...control}
                      value={property.label}
                      onChange={(event) => {
                        const label = event.target.value;
                        const keys = new Set(
                          all.filter((field) => field !== property).map((field) => field.key),
                        );
                        keys.add('title');
                        onChange(
                          properties.map((entry, position) =>
                            position === index
                              ? {
                                  ...entry,
                                  label,
                                  key: uniqueIdentifier(keyForProperty(label), keys),
                                }
                              : entry,
                          ),
                        );
                      }}
                    />
                  )}
                </Field>
                <Button
                  variant="icon"
                  title="Remove field"
                  aria-label={`Remove ${property.label || 'field'}`}
                  onClick={() => {
                    onChange(properties.filter((_, position) => position !== index));
                    undo.push(`Removed field “${property.label || 'field'}”`, () => {
                      apply((current) => insertAt(current, index, property));
                    });
                  }}
                >
                  <Icon icon={Trash2} size="sm" />
                </Button>
              </div>
              {quickView ? null : (
                <div className="flex min-w-0 basis-full items-end gap-2 @md/fields:basis-0 @md/fields:flex-1">
                  <Field label="Type" className="min-w-0 flex-1">
                    {(control) => (
                      <Select
                        {...control}
                        value={property.type}
                        onChange={(event) => {
                          const type = event.target.value;
                          const keepsOptions = type === 'select' || type === 'multi_select';
                          change(
                            property,
                            `Changed “${property.label || 'field'}” to ${PROPERTY_TYPES.find((entry) => entry.value === type)?.label ?? type}`,
                            { type, options: keepsOptions ? property.options : [] },
                            { type: property.type, options: property.options },
                          );
                        }}
                      >
                        {PROPERTY_TYPES.map((type) => (
                          <option key={type.value} value={type.value}>
                            {type.label}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                  <Button
                    variant="icon"
                    aria-label={`Move ${property.label || 'field'} earlier`}
                    title="Move earlier"
                    disabled={index === 0}
                    onClick={() => {
                      move(property, index, -1);
                    }}
                  >
                    <Icon icon={ChevronUp} size="sm" />
                  </Button>
                  <Button
                    variant="icon"
                    aria-label={`Move ${property.label || 'field'} later`}
                    title="Move later"
                    disabled={index === properties.length - 1}
                    onClick={() => {
                      move(property, index, 1);
                    }}
                  >
                    <Icon icon={ChevronDown} size="sm" />
                  </Button>
                </div>
              )}
            </div>
            {property.type === 'select' || property.type === 'multi_select' ? (
              <Field
                label={
                  quickView?.kind === 'board' && property.key === quickView.groupBy
                    ? 'Column names'
                    : quickView
                      ? `Choices for ${property.label}`
                      : 'Options'
                }
                hint="One option per line."
              >
                {(control) => (
                  <LineListInput
                    {...control}
                    rows={3}
                    value={property.options}
                    onChange={(options) => {
                      onChange(
                        properties.map((entry, position) =>
                          position === index
                            ? {
                                ...entry,
                                options,
                              }
                            : entry,
                        ),
                      );
                    }}
                  />
                )}
              </Field>
            ) : null}
            {quickView ? null : (
              <Checkbox
                label="Required"
                checked={property.required}
                onChange={(event) => {
                  const required = event.target.checked;
                  change(
                    property,
                    `Made “${property.label || 'field'}” ${required ? 'required' : 'optional'}`,
                    { required },
                    { required: !required },
                  );
                }}
              />
            )}
          </div>
        );
      })}
      {suggestions.length ? (
        <div className="flex flex-wrap gap-2">
          {suggestions.map((field) => (
            <Button
              key={field.key}
              variant="secondary"
              onClick={() => {
                add(field);
              }}
            >
              <Icon icon={Plus} size="sm" />
              Add {field.label} field
            </Button>
          ))}
        </div>
      ) : null}
      {quickView ? null : (
        <Button
          variant="secondary"
          className="self-start"
          onClick={() => {
            const added: PropertyDefinitionType = {
              key: uniqueIdentifier(
                `field_${String(properties.length + 1)}`,
                new Set([...taken, ...properties.map((field) => field.key)]),
              ),
              label: `Field ${String(properties.length + 1)}`,
              type: 'text',
              options: [],
              required: false,
            };
            add(added);
          }}
        >
          <Icon icon={Plus} size="sm" />
          Add field
        </Button>
      )}
    </div>
  );
}

function SmartListSetup({
  draft,
  fields,
  onChange,
}: {
  readonly draft: StudioDraft;
  readonly fields: readonly PropertyDefinitionType[];
  readonly onChange: (draft: StudioDraft) => void;
}): ReactNode {
  return (
    <div className="flex flex-col gap-4">
      <div>
        <Text variant="note" tone="muted">
          Start with
        </Text>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              onChange({ ...draft, view: { ...draft.view, filters: [] } });
            }}
          >
            Blank
          </Button>
          {SMART_LIST_STARTERS.map((starter) => (
            <Button
              key={starter.id}
              variant="secondary"
              onClick={() => {
                onChange({ ...draft, view: { ...draft.view, filters: [...starter.filters] } });
              }}
            >
              {starter.label}
            </Button>
          ))}
        </div>
      </div>
      <FilterRulesEditor
        rules={draft.view.filters}
        schema={fields}
        onChange={(filters) => {
          onChange({ ...draft, view: { ...draft.view, filters: [...filters] } });
        }}
      />
    </div>
  );
}
