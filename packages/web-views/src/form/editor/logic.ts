import type {
  FormBlock,
  FormCondition,
  PropertyDefinition,
} from '@nix/web-collections/core/container-model';

const RULES: Readonly<Record<string, string>> = {
  equals: 'is',
  not_equals: 'is not',
  contains: 'contains',
  checked: 'is checked',
  not_checked: 'is not checked',
};

/** "Priority is High", worded from the earlier field's own label. */
export function conditionText(condition: FormCondition, earlier: readonly FormBlock[]): string {
  const field = earlier.find((block) => block.id === condition.fieldBlockId)?.text ?? 'An answer';
  const rule = RULES[condition.operator] ?? condition.operator;
  return condition.operator === 'checked' || condition.operator === 'not_checked'
    ? `${field} ${rule}`
    : `${field} ${rule} ${condition.value ?? ''}`.trimEnd();
}

export function conditionsText(
  conditions: readonly FormCondition[],
  earlier: readonly FormBlock[],
): string {
  return conditions.map((condition) => conditionText(condition, earlier)).join(' and ');
}

/** The earlier field's real options, or null when it takes free text. */
export function optionsOf(
  fieldBlockId: string,
  earlier: readonly FormBlock[],
  schema: readonly PropertyDefinition[],
): readonly string[] | null {
  const key = earlier.find((block) => block.id === fieldBlockId)?.propertyKey;
  const property = schema.find((candidate) => candidate.key === key);
  return property !== undefined &&
    (property.type === 'select' || property.type === 'multi_select') &&
    property.options.length > 0
    ? property.options
    : null;
}
