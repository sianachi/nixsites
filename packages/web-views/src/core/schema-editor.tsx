import { FieldSourceEditor } from '@nix/web-collections/properties/field-source-editor';
import { PropertyInput } from '@nix/web-collections/properties/property-input';
import { useBackDismiss } from '@nix/web-foundation/layout/use-back-dismiss';
import {
  FORMULA_FUNCTION_NAMES,
  PROPERTY_FORMULA_LIMITS,
  propertyFormulaProblem,
} from '@nix/sheet';
import { Button, Checkbox, Field, Icon, Input, Select, Text, cn } from '@nix/ui';
import {
  ArrowLeft,
  Calendar,
  ChevronDown,
  Hash,
  ListFilter,
  Lock,
  Plus,
  Sigma,
  SquareCheck,
  Trash2,
  Type,
  Undo2,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { keyForProperty } from '@nix/structure-spec';
import { useStructureDraft } from './structure-draft';
import { FieldImpact } from './field-impact';
import { SchemaChoices } from './schema-choices';
import {
  uniqueIdentifier,
  type PropertyDefinition,
} from '@nix/web-collections/core/container-model';
import { EditorShell } from './editor-shell';
import { LineListInput } from './line-list-input';
import {
  PROPERTY_TYPES,
  ROLLUP_AGGREGATES,
  foldNeedsProperty,
  isDateShaped,
  isComputedType,
  propertyTypeLabel,
  valueShapeOf,
} from '@nix/web-collections/core/property-types';
import type { ContainerData } from '@nix/web-collections/core/use-container';

/**
 * Declaring the properties a folder gives its contents.
 *
 * **Bound to what this container declares, never to what it inherits.** The effective schema is
 * the merge of every ancestor's; saving that back would copy the inherited properties onto this
 * item and silently turn inheritance into a copy, after which changing the parent's schema would
 * stop reaching anything below. So the inherited ones are shown, greyed and uneditable, purely so
 * a person can see why a property they did not declare is appearing on their notes.
 *
 * The server is the authority on what is storable and it refuses with a reason naming the property
 * at fault. That reason is shown verbatim rather than being second-guessed here - two validators
 * that disagree is worse than one that is occasionally slower.
 */

export interface SchemaEditorProps {
  readonly initialFieldKey?: string | undefined;
  readonly container: ContainerData;
  readonly open: boolean;
  readonly onClose: () => void;

  /** Renders as a column in the settings panel rather than as a dialog over the view. */
  readonly inline?: boolean;
}

function hasOptions(type: string): boolean {
  return type === 'select' || type === 'multi_select';
}

/**
 * Every key a formula in this dialog may refer to.
 *
 * **The inherited properties count, and leaving them out was a hint that contradicted the panel
 * below it.** Evaluation reads the *effective* schema, so a property declared three levels up is
 * perfectly referenceable - and this dialog already lists those under "Inherited from above", in
 * the same scroll. A hint that called a key unavailable while the panel underneath showed it would
 * be the exact mistake it exists to prevent.
 */
interface Referenceable {
  readonly here: readonly string[];
  readonly above: readonly string[];
  readonly all: ReadonlySet<string>;
}

/**
 * The key lists, built once per render rather than once per property row.
 *
 * A formula input asks for these on every keystroke, and asking per row made the work quadratic in
 * the number of properties - fine at the ten a schema has today, not fine at forty. The one key a
 * row has to exclude is its own, which {@link exceptSelf} takes off the shared list.
 */
function referenceable(
  drafted: readonly PropertyDefinition[],
  inherited: readonly PropertyDefinition[],
): Referenceable {
  const here = drafted
    .filter((property) => property.key.length > 0)
    .map((property) => property.key);
  const above = inherited.map((property) => property.key);

  return { here, above, all: new Set([...here, ...above]) };
}

/** The same lists without the property doing the asking, which cannot refer to itself. */
function exceptSelf(available: Referenceable, key: string): Referenceable {
  if (key.length === 0 || !available.all.has(key)) {
    return available;
  }

  const here = available.here.filter((candidate) => candidate !== key);
  const above = available.above.filter((candidate) => candidate !== key);

  return { here, above, all: new Set([...here, ...above]) };
}

/** What a formula may refer to, said in the words the person is looking at. */
function referenceHint(available: Referenceable): string {
  const opening = 'Write a property in square brackets, as [estimate] * 2.';

  if (available.here.length === 0 && available.above.length === 0) {
    // Named for what the dialog is about: these are the properties the *children* carry, which is
    // what its own title and lead sentence say.
    return `${opening} Nothing else inside this folder carries a property yet.`;
  }

  const parts: string[] = [];
  if (available.here.length > 0) {
    parts.push(`Available here: ${available.here.map((key) => `[${key}]`).join(', ')}.`);
  }
  if (available.above.length > 0) {
    parts.push(`Inherited: ${available.above.map((key) => `[${key}]`).join(', ')}.`);
  }

  return `${opening} ${parts.join(' ')}`;
}

const taskKeys = new Set([
  'due_date',
  'start_date',
  'completion',
  'priority',
  'estimate',
  'assignee',
  'reminder',
]);

export function typeIcon(type: string): typeof Type {
  if (hasOptions(type)) return ListFilter;
  if (isDateShaped(type)) return Calendar;
  if (isComputedType(type)) return Sigma;
  if (type === 'number') return Hash;
  if (type === 'checkbox') return SquareCheck;
  return Type;
}

interface Entry {
  readonly property: PropertyDefinition;
  readonly original: PropertyDefinition | null;
  readonly scope: 'local' | 'removed' | 'inherited' | 'hidden';
}

export function newField(
  container: ContainerData,
  structure: ReturnType<typeof useStructureDraft>,
): PropertyDefinition {
  const reserved = [
    ...(container.schema?.properties ?? []),
    ...structure.removedFields,
    ...structure.fields,
  ];
  const key = uniqueIdentifier('field', new Set(reserved.map((p) => p.key)));
  return { key, label: '', type: 'text', options: [], required: false };
}

export function SchemaEditor(props: SchemaEditorProps): ReactNode {
  return props.open ? <OpenSchemaEditor key={props.container.itemId} {...props} /> : null;
}

function OpenSchemaEditor({
  initialFieldKey,
  container,
  inline = false,
  onClose,
}: SchemaEditorProps): ReactNode {
  const structure = useStructureDraft(container);
  const {
    fields,
    setFields,
    inherit,
    setInherit,
    migrations,
    setMigrations,
    fills,
    setFills,
    saving,
    save,
  } = structure;
  const [search, setSearch] = useState('');
  const [picking, setPicking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const editor = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (initialFieldKey !== undefined) nameInput.current?.focus();
  }, [initialFieldKey]);
  const declared = structure.base.fields;
  const effective = container.schema?.properties ?? [];
  const byKey = new Map(declared.map((p) => [p.key, p]));
  const inherited = effective.filter((p) => !byKey.has(p.key));
  const removed = declared.filter((p) => !fields.some((f) => f.key === p.key));
  const archived = structure.removedFields.filter((p) => !effective.some((f) => f.key === p.key));
  const available = structure.effectiveFields;
  const entries: Entry[] = [
    ...fields.map((property) => ({
      property,
      original: byKey.get(property.key) ?? null,
      scope: 'local' as const,
    })),
    ...removed.map((property) => ({ property, original: property, scope: 'removed' as const })),
    ...inherited.map((property) => ({ property, original: property, scope: 'inherited' as const })),
    ...archived
      .filter((p) => !fields.some((f) => f.key === p.key))
      .map((property) => ({ property, original: property, scope: 'hidden' as const })),
  ];
  const [active, setActive] = useState(() =>
    Math.max(
      0,
      entries.findIndex((e) => e.property.key === initialFieldKey),
    ),
  );
  const index = Math.min(active, entries.length - 1);
  const entry = entries[index];
  const property = entry?.property;
  const original = entry?.original ?? null;
  const hidden =
    entry?.scope === 'removed' ||
    entry?.scope === 'hidden' ||
    (entry?.scope === 'inherited' && !inherit);
  const lockedKey = original !== null || archived.some((p) => p.key === property?.key);
  const filtered = entries.filter((e) =>
    (e.property.label + ' ' + propertyTypeLabel(e.property.type))
      .toLowerCase()
      .includes(search.toLowerCase().trim()),
  );

  useBackDismiss(picking, () => {
    choose(index);
  });

  function choose(i: number, creating = false): void {
    setActive(Math.max(0, i));
    setPicking(false);
    setSearch('');
    setProblem(null);
    queueMicrotask(() => {
      const pane = editor.current;
      if (!pane) return;
      pane.scrollTop = 0;
      if (!creating && pane.querySelector('button')?.getClientRects().length) {
        pane.querySelector('button')?.focus();
      } else {
        (
          pane.querySelector<HTMLElement>('input') ??
          pane.querySelector<HTMLElement>('button:last-child')
        )?.focus();
      }
    });
  }
  function update(patch: Partial<PropertyDefinition>): void {
    if (!property) return;
    const next = { ...property, ...patch };
    if (!lockedKey && (patch.label !== undefined || patch.type !== undefined)) {
      const taken = new Set(
        [...declared, ...inherited, ...archived, ...fields.filter((_, i) => index !== i)].map(
          (p) => p.key,
        ),
      );
      // Saved identities never follow their label. A new field cannot acquire another field's
      // identity briefly as its user types the prefix of a longer name.
      next.key = taskKeys.has(next.type)
        ? next.type
        : uniqueIdentifier(keyForProperty(next.label), taken);
      if (next.choiceSource?.itemId === null && next.choiceSource.field === property.key) {
        next.choiceSource = { itemId: null, field: next.key };
      }
    }
    if (Object.hasOwn(fills, property.key)) {
      const fill = fills[property.key];
      const invalidChoice =
        patch.options &&
        hasOptions(next.type) &&
        !next.choiceSource &&
        !(Array.isArray(fill) ? fill : [fill]).every(
          (option) => typeof option === 'string' && next.options.includes(option),
        );
      if (!next.required || next.type !== property.type || invalidChoice) {
        setFill(property.key, null);
      } else if (next.key !== property.key) {
        setFill(property.key, fill, next.key);
      }
    }
    setFields(fields.map((p, i) => (index === i ? next : p)));
    setProblem(null);
  }
  function setFill(key: string, value: unknown, destination = key): void {
    setFills((current) => {
      const next = Object.fromEntries(Object.entries(current).filter(([name]) => name !== key));
      if (value != null && value !== '' && !(Array.isArray(value) && value.length === 0))
        return { ...next, [destination]: value };
      return next;
    });
  }
  function remove(): void {
    if (!property) return;
    setFill(property.key, null);
    const rest = fields.filter((_, i) => i !== index);
    setFields(rest);
    setMigrations(migrations.filter((m) => m.key !== property.key));
    choose(
      original
        ? rest.length +
            declared.filter((p) => !rest.some((other) => p.key === other.key)).indexOf(original)
        : Math.min(index, rest.length - 1),
    );
  }
  function restore(): void {
    if (!original) return;
    const at =
      entry?.scope === 'hidden'
        ? fields.length
        : declared
            .slice(0, declared.indexOf(original))
            .filter((p) => fields.some((other) => other.key === p.key)).length;
    setFields([...fields.slice(0, at), original, ...fields.slice(at)]);
    choose(at);
  }
  function selectType(type: string): void {
    if (!property) return;
    if (!hasOptions(type)) setMigrations(migrations.filter((m) => m.key !== property.key));
    update({
      type,
      options: hasOptions(type)
        ? hasOptions(property.type)
          ? property.options
          : (original?.options ?? [])
        : [],
      ...(property.choiceSource && !['text', 'select', 'multi_select'].includes(type)
        ? { choiceSource: null }
        : {}),
      expression: type === 'formula' ? (property.expression ?? original?.expression ?? '') : null,
      aggregate: type === 'rollup' ? (property.aggregate ?? original?.aggregate ?? 'count') : null,
      source: type === 'rollup' ? (property.source ?? original?.source ?? null) : null,
      required: isComputedType(type) ? false : property.required,
    });
  }
  function add(): void {
    setFields([...fields, newField(container, structure)]);
    choose(fields.length, true);
  }
  function list(scope: Entry['scope'], title: string): ReactNode {
    const matches = filtered.filter((e) => e.scope === scope);
    if (!matches.length) return null;
    return (
      <div className="flex flex-col gap-1">
        <Text variant="note" as="h3" tone="muted" className="px-2">
          {title}
        </Text>
        {matches.map((e) => {
          const p = e.property;
          const selected = e === entry;
          const edited =
            scope === 'local' &&
            (Object.hasOwn(fills, p.key) || JSON.stringify(e.original) !== JSON.stringify(p));
          const uses = container.children.filter((item) => item.properties[p.key] != null).length;
          return (
            <Button
              key={p.key}
              aria-pressed={selected}
              variant="subtle"
              className={cn(
                'h-auto min-h-(--control-lg) justify-start px-2 py-1 text-left any-pointer-coarse:h-auto',
                selected ? 'bg-foreground/10 text-foreground' : 'text-foreground',
              )}
              onClick={() => {
                choose(entries.indexOf(e));
              }}
            >
              <Icon icon={scope === 'inherited' ? Lock : typeIcon(p.type)} size="sm" />
              <span className="min-w-0 flex-1">
                <Text variant="bodySmall" as="span" className="block truncate">
                  {p.label || 'New field'}
                </Text>{' '}
                <Text
                  variant="caption"
                  as="span"
                  tone={selected ? 'default' : 'muted'}
                  className="block truncate"
                >
                  {propertyTypeLabel(p.type)}
                  {isComputedType(p.type)
                    ? null
                    : ' · ' + String(uses) + (container.truncated ? '+' : '') + ' filled'}
                </Text>
              </span>
              {edited ? (
                <span
                  aria-label="Edited"
                  role="img"
                  className="size-2 shrink-0 rounded-full bg-accent-text"
                />
              ) : null}
            </Button>
          );
        })}
      </div>
    );
  }
  const form = (
    <div className="@container/fields flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="relative grid min-h-0 min-w-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)_auto] @2xl/fields:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] @2xl/fields:grid-rows-1 @4xl/fields:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_minmax(0,4fr)]">
        <aside
          aria-label="Fields for items inside"
          onKeyDownCapture={(e) => {
            if (picking && e.key === 'Escape') {
              e.stopPropagation();
              e.preventDefault();
              choose(index);
            }
          }}
          className={cn(
            'col-start-1 row-start-1 min-h-0 min-w-0 flex-col gap-3 overflow-y-auto overscroll-contain border-r border-divider p-3 @4xl/fields:flex',
            picking || !entry ? 'flex' : 'hidden',
          )}
        >
          {entry ? (
            <Button
              variant="ghost"
              className="self-start @4xl/fields:hidden"
              onClick={() => {
                choose(index);
              }}
            >
              <Icon icon={ArrowLeft} size="sm" />
              Back to field
            </Button>
          ) : null}
          {entries.length > 0 ? (
            <div className="flex shrink-0 items-center gap-1">
              <Input
                type="search"
                ref={picker}
                aria-label="Search fields"
                placeholder="Search fields"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                }}
              />
              {search ? (
                <Button
                  variant="subtle"
                  aria-label="Clear search"
                  onClick={() => {
                    setSearch('');
                    picker.current?.focus();
                  }}
                >
                  <Icon icon={X} size="sm" />
                </Button>
              ) : null}
            </div>
          ) : null}
          {list('local', 'For items inside')}
          {filtered.length === 0 && search ? (
            <Text variant="note" tone="muted">
              No matching fields.
            </Text>
          ) : null}
          <Button variant="ghost" className="self-start" onClick={add}>
            <Icon icon={Plus} size="sm" />
            {inline ? 'Add field' : 'Add a property'}
          </Button>
          {list('removed', 'Pending removal')}
          {list('inherited', 'Inherited from above')}
          {list('hidden', 'Hidden this session')}
          {!entry && !structure.base.inherit ? (
            <Checkbox
              label="Ignore fields from items above this one"
              checked={!inherit}
              onChange={(event) => {
                setInherit(!event.target.checked);
              }}
            />
          ) : null}
        </aside>
        <div
          ref={editor}
          className={cn(
            'col-start-1 row-start-1 min-h-0 min-w-0 flex-col gap-4 overflow-y-auto overscroll-contain p-4 @4xl/fields:col-start-2 @4xl/fields:flex',
            picking || !entry ? 'hidden' : 'flex',
            !entry ? '@2xl/fields:flex @2xl/fields:col-start-2' : '',
          )}
        >
          {property ? (
            <Button
              variant="secondary"
              className="shrink-0 justify-between @4xl/fields:hidden"
              aria-label="Choose a field"
              aria-expanded={picking}
              onClick={() => {
                setPicking(true);
                queueMicrotask(() => picker.current?.focus());
              }}
            >
              <Text as="span" variant="bodySmall" className="truncate">
                {property.label || 'New field'}
              </Text>
              <Icon icon={ChevronDown} size="sm" />
            </Button>
          ) : null}
          {!property ? (
            <Text variant="bodySmall" tone="muted">
              Add a field to describe the items inside this one.
            </Text>
          ) : entry.scope === 'removed' || entry.scope === 'hidden' ? (
            <>
              <Text variant="h4" as="h3">
                {property.label}
              </Text>
              <Text variant="bodySmall">
                {entry.scope === 'hidden'
                  ? 'Restore this field to show its stored values again. Review the changes before applying.'
                  : 'Removing this definition hides the field. Its stored values are kept.'}
              </Text>
              <Button variant="secondary" onClick={restore}>
                <Icon icon={Undo2} size="sm" />
                Restore field
              </Button>
            </>
          ) : entry.scope === 'inherited' ? (
            <>
              <Text variant="h4" as="h3">
                {property.label} · {propertyTypeLabel(property.type)}
              </Text>
              <Text variant="bodySmall" tone="muted">
                Edit this field in the item above that defines it. Changes there also apply to other
                items that inherit it.
              </Text>
            </>
          ) : (
            <>
              <Field label="Name">
                {(control) => (
                  <Input
                    {...control}
                    ref={nameInput}
                    value={property.label}
                    onChange={(event) => {
                      update({ label: event.target.value });
                    }}
                  />
                )}
              </Field>
              <Field label="Type">
                {(control) => (
                  <Select
                    {...control}
                    value={property.type}
                    onChange={(event) => {
                      selectType(event.target.value);
                    }}
                  >
                    {PROPERTY_TYPES.map((type) => (
                      <option
                        key={type.value}
                        value={type.value}
                        disabled={
                          taskKeys.has(type.value) &&
                          (lockedKey
                            ? property.key !== type.value
                            : available.some((p) => p !== property && p.key === type.value) ||
                              archived.some((p) => p.key === type.value) ||
                              byKey.has(type.value))
                        }
                      >
                        {type.label}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              {hasOptions(property.type) ? (
                original && hasOptions(original.type) ? (
                  <SchemaChoices
                    key={property.key}
                    field={property}
                    before={original}
                    migrations={migrations}
                    childrenItems={container.children}
                    truncated={container.truncated}
                    onChange={(options, edits) => {
                      update({ options });
                      setMigrations([
                        ...migrations.filter((m) => m.key !== property.key),
                        ...edits,
                      ]);
                    }}
                  />
                ) : (
                  <Field label="Options" hint="One choice per line.">
                    {(control) => (
                      <LineListInput
                        {...control}
                        rows={3}
                        value={property.options}
                        onChange={(options) => {
                          update({ options });
                        }}
                      />
                    )}
                  </Field>
                )
              ) : null}
              {['text', 'select', 'multi_select'].includes(property.type) ? (
                <FieldSourceEditor
                  property={property}
                  fields={available}
                  onChange={(choiceSource) => {
                    update({ choiceSource });
                  }}
                />
              ) : null}
              {property.type === 'rollup' ? (
                <RollupFields
                  property={property}
                  foldable={fields
                    .filter((p) => p.key !== property.key && !isComputedType(p.type))
                    .map((p) => p.key)}
                  onChange={update}
                />
              ) : null}
              {property.type === 'formula' ? (
                <FormulaField
                  property={property}
                  available={exceptSelf(
                    referenceable(fields, inherit ? inherited : []),
                    property.key,
                  )}
                  onChange={(expression) => {
                    update({ expression });
                  }}
                />
              ) : null}
              {!isComputedType(property.type) ? (
                <Checkbox
                  label="Required"
                  checked={property.required}
                  onChange={(event) => {
                    update({ required: event.target.checked });
                  }}
                />
              ) : null}
              {property.required && !isComputedType(property.type) ? (
                <div className="flex min-w-0 flex-col gap-1">
                  {valueShapeOf(property.type) === 'checkbox' ? (
                    <Field label="Fill empty values">
                      {(control) => (
                        <Select
                          {...control}
                          value={
                            fills[property.key] === true
                              ? 'true'
                              : fills[property.key] === false
                                ? 'false'
                                : ''
                          }
                          onChange={(event) => {
                            const value = event.target.value;
                            setFill(property.key, value === '' ? null : value === 'true');
                          }}
                        >
                          <option value="">Leave empty</option>
                          <option value="true">Checked</option>
                          <option value="false">Unchecked</option>
                        </Select>
                      )}
                    </Field>
                  ) : (
                    <PropertyInput
                      key={property.key + ':' + property.type}
                      property={{ ...property, label: 'Fill empty values', required: false }}
                      item={{
                        parentId: container.itemId,
                        title: property.label,
                        properties: fills,
                      }}
                      allowInputStorage={false}
                      onCommit={(value) => {
                        setFill(property.key, value);
                      }}
                    />
                  )}
                  <Text variant="note" tone="muted">
                    Applies once to existing items that inherit this field. Items with a value keep
                    it.
                  </Text>
                </div>
              ) : null}
              <Button
                variant="subtle"
                className="shrink-0 self-start text-danger"
                aria-label={'Remove ' + (property.label || 'this field')}
                onClick={remove}
              >
                <Icon icon={Trash2} size="sm" />
                Remove field
              </Button>
            </>
          )}
          {entry && (inherited.length || !structure.base.inherit) ? (
            <div className="border-t border-divider pt-3">
              <Checkbox
                label="Ignore fields from items above this one"
                checked={!inherit}
                onChange={(event) => {
                  setInherit(!event.target.checked);
                }}
              />
              <Text variant="note" tone="muted">
                This applies to every inherited field and affects items below this one.
              </Text>
            </div>
          ) : null}
        </div>
        {property ? (
          <FieldImpact
            container={container}
            field={hidden ? null : property}
            original={original}
            properties={available}
            inherit={inherit}
            structure={structure}
          />
        ) : null}
      </div>
    </div>
  );
  if (inline) return form;
  async function apply(): Promise<void> {
    const reason = await save();
    setProblem(reason);
    if (reason === null) onClose();
  }
  return (
    <EditorShell
      inline={false}
      open
      title="Fields for the items inside this one"
      onClose={onClose}
      onSave={() => void apply()}
      saving={saving}
      saveLabel="Save fields"
    >
      {problem ? (
        <Text variant="bodySmall" role="alert">
          {problem}
        </Text>
      ) : null}
      {form}
    </EditorShell>
  );
}
/**
 * One formula's expression box.
 *
 * Named per property rather than "Formula", because a schema with three formulas would otherwise
 * put three identically-named textboxes in one dialog - the same problem `PropertyInput` solves for
 * a control repeated once per row, and the same answer.
 */
function FormulaField({
  property,
  available,
  onChange,
}: {
  readonly property: PropertyDefinition;
  readonly available: Referenceable;
  readonly onChange: (expression: string) => void;
}): ReactNode {
  const expression = property.expression ?? '';
  const problem = propertyFormulaProblem(expression, available.all);

  return (
    <Field
      label={`Formula for ${property.label || 'this field'}`}
      hint={`${referenceHint(available)} Use field keys, without a leading =. Functions: ${FORMULA_FUNCTION_NAMES.join(', ')}.`}
      error={problem}
    >
      {(control) => (
        <Input
          {...control}
          value={expression}
          maxLength={PROPERTY_FORMULA_LIMITS.maxLength}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      )}
    </Field>
  );
}

/**
 * A rollup's two choices: how the children are folded, and which of their properties.
 *
 * **The property list is the schema being edited, because that is what the children carry.** A
 * rollup declared here folds the values of the items inside this one, and those items carry exactly
 * the properties this dialog declares - which is what its own title says. Computed properties are
 * left out: folding a formula would be a dependency walk over rows the server does not hold, and
 * folding a rollup would be folding a fold.
 *
 * **A count is offered alone**, because it is the one fold that answers a question about the
 * container rather than about a property of its contents - "how many things are in here". Choosing
 * it hides the property picker rather than disabling it, for the reason the Required checkbox is
 * hidden on a computed property: a control that cannot mean anything is a question with no answer.
 */
function RollupFields({
  property,
  foldable,
  onChange,
}: {
  readonly property: PropertyDefinition;
  readonly foldable: readonly string[];
  readonly onChange: (change: Partial<PropertyDefinition>) => void;
}): ReactNode {
  const aggregate = property.aggregate ?? 'count';
  const needsProperty = foldNeedsProperty(aggregate);
  const source = property.source ?? '';

  return (
    <div className="flex flex-col gap-2">
      <Field label={`How ${property.label || 'this field'} folds the children`}>
        {(control) => (
          <Select
            {...control}
            value={aggregate}
            onChange={(event) => {
              const next = event.target.value;
              onChange({
                aggregate: next,
                // A count of the children needs no property, and one left behind would be stored
                // against a fold that ignores it - then read back the day somebody changed the
                // fold, having been out of sight in between.
                source: foldNeedsProperty(next) ? (property.source ?? null) : null,
              });
            }}
          >
            {ROLLUP_AGGREGATES.map((entry) => (
              <option key={entry.value} value={entry.value}>
                {entry.label}
              </option>
            ))}
          </Select>
        )}
      </Field>

      {needsProperty ? (
        <Field
          label={`Which property ${property.label || 'this field'} folds`}
          hint="A property of the items inside this one."
          error={
            source.length === 0
              ? 'Choose a property to fold. Only "How many" can be taken of the children themselves.'
              : null
          }
        >
          {(control) => (
            <Select
              {...control}
              value={source}
              onChange={(event) => {
                onChange({ source: event.target.value.length === 0 ? null : event.target.value });
              }}
            >
              <option value="">Choose a property</option>
              {/* The stored key too, if the schema has moved on since the rollup was written -
                  dropping it would report the rollup as folding something else. */}
              {(source.length > 0 && !foldable.includes(source)
                ? [source, ...foldable]
                : foldable
              ).map((key) => (
                <option key={key} value={key}>
                  {key}
                </option>
              ))}
            </Select>
          )}
        </Field>
      ) : null}
    </div>
  );
}
