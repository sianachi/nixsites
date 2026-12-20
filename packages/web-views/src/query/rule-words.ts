import {
  isFilterGroup,
  type PropertyDefinition,
  type ViewFilterCondition,
  type ViewFilterRule,
} from '@nix/web-collections/core/container-model';
import { operatorTakesValue } from '@nix/web-collections/core/filter-rules';
import { formatCalendarDay } from '@nix/web-foundation/lib/date-format';

const OPERATOR_WORDS: Readonly<Record<string, string>> = {
  equals: 'is',
  'not-equals': 'is not',
  on: 'is on',
  before: 'is before',
  'on-or-after': 'is on or after',
  'within-next': 'is within the next (days)',
  'within-last': 'is within the last (days)',
  contains: 'contains',
  'not-contains': 'does not contain',
  'greater-than': 'is more than',
  'less-than': 'is less than',
  'is-empty': 'is empty',
  'is-not-empty': 'is not empty',
};

function conditionWords(rule: ViewFilterCondition, schema: readonly PropertyDefinition[]): string {
  const label = schema.find((candidate) => candidate.key === rule.property)?.label ?? rule.property;
  const operator = OPERATOR_WORDS[rule.operator] ?? rule.operator;
  if (!operatorTakesValue(rule.operator)) return `${label} ${operator}`;
  return `${label} ${operator} ${formatCalendarDay(rule.value) ?? rule.value}`;
}

/** One rule as the plain words a chip shows: "Due is before today", or "Any of: A or B". */
export function ruleWords(rule: ViewFilterRule, schema: readonly PropertyDefinition[]): string {
  return isFilterGroup(rule)
    ? `Any of: ${rule.any.map((condition) => conditionWords(condition, schema)).join(' or ')}`
    : conditionWords(rule, schema);
}
