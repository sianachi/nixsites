import { type FormulaNode } from './ast.js';
import { type Argument, type EvaluationContext, MAX_TEXT_LENGTH } from './eval-types.js';
import { FORMULA_FUNCTION_ARITIES, SHEET_FUNCTIONS } from './functions.js';
import { normalizeRange } from './refs.js';

/**
 * Every function name a formula may call: `SHEET_FUNCTIONS`'s keys plus `IF` and `IFERROR`, which are not in
 * that map because they evaluate only their taken branch and are dispatched by name below
 * instead. Exported, sorted, so a consumer that only needs the names - the pet's capability
 * catalog (`@nix/structure-spec`) is the first one - does not need to know about `IF`'s special
 * case or import the function implementations themselves.
 */
export const FORMULA_FUNCTION_NAMES: readonly string[] = [...FORMULA_FUNCTION_ARITIES.keys()].sort(
  (a, b) => a.localeCompare(b),
);
import {
  type CellValue,
  compareValues,
  isSheetError,
  sheetError,
  toBoolean,
  toNumber,
  toText,
} from './values.js';

/**
 * Walks one parsed formula against a cell reader. Every node visit spends one
 * op from the shared budget, so evaluation time is bounded by SheetLimits
 * rather than by whatever the formula author had in mind.
 *
 * IF and IFERROR are evaluated here because their unchosen branches must not run: =IF(TRUE, 1, 1/0) is 1, not
 * #DIV/0!. AND and OR are eager, matching the incumbents.
 */
export function evaluateFormula(node: FormulaNode, ctx: EvaluationContext): CellValue {
  const arg = evaluateArgument(node, ctx);
  if (arg.kind === 'range') {
    // A bare range in scalar position (=A1:B2) has no single value. Spilling
    // is not in v1.
    return sheetError('#VALUE!');
  }
  return typeof arg.value === 'number' ? finiteOrValueError(arg.value) : arg.value;
}

function evaluateArgument(node: FormulaNode, ctx: EvaluationContext): Argument {
  ctx.charge(1);
  switch (node.kind) {
    case 'number':
      return { kind: 'value', value: node.value };
    case 'string':
      return { kind: 'value', value: node.value };
    case 'boolean':
      return { kind: 'value', value: node.value };
    case 'ref':
    case 'field': {
      const value =
        node.kind === 'ref'
          ? ctx.readCell(node.ref.row, node.ref.col)
          : ctx.readField === undefined
            ? sheetError('#NAME?')
            : ctx.readField(node.name);
      return {
        kind: 'value',
        value: typeof value === 'number' ? finiteOrValueError(value) : value,
      };
    }
    case 'range':
      return { kind: 'range', range: normalizeRange(node.start, node.end) };
    case 'unary': {
      const operand = evaluateFormula(node.operand, ctx);
      const n = toNumber(operand);
      if (isSheetError(n)) {
        return { kind: 'value', value: n };
      }
      return { kind: 'value', value: node.op === '-' ? -n : n };
    }
    case 'percent': {
      const operand = evaluateFormula(node.operand, ctx);
      const n = toNumber(operand);
      if (isSheetError(n)) {
        return { kind: 'value', value: n };
      }
      return { kind: 'value', value: n / 100 };
    }
    case 'binary':
      return { kind: 'value', value: evaluateBinary(node, ctx) };
    case 'call':
      return { kind: 'value', value: evaluateCall(node, ctx) };
  }
}

function evaluateBinary(
  node: Extract<FormulaNode, { kind: 'binary' }>,
  ctx: EvaluationContext,
): CellValue {
  const left = evaluateFormula(node.left, ctx);
  const right = evaluateFormula(node.right, ctx);
  switch (node.op) {
    case '&': {
      const l = toText(left);
      if (isSheetError(l)) {
        return l;
      }
      const r = toText(right);
      if (isSheetError(r)) {
        return r;
      }
      const joined = l + r;
      return joined.length > MAX_TEXT_LENGTH ? sheetError('#LIMIT!') : joined;
    }
    case '=': {
      const order = compareValues(left, right);
      return isSheetError(order) ? order : order === 0;
    }
    case '<>': {
      const order = compareValues(left, right);
      return isSheetError(order) ? order : order !== 0;
    }
    case '<': {
      const order = compareValues(left, right);
      return isSheetError(order) ? order : order < 0;
    }
    case '<=': {
      const order = compareValues(left, right);
      return isSheetError(order) ? order : order <= 0;
    }
    case '>': {
      const order = compareValues(left, right);
      return isSheetError(order) ? order : order > 0;
    }
    case '>=': {
      const order = compareValues(left, right);
      return isSheetError(order) ? order : order >= 0;
    }
    default: {
      const l = toNumber(left);
      if (isSheetError(l)) {
        return l;
      }
      const r = toNumber(right);
      if (isSheetError(r)) {
        return r;
      }
      switch (node.op) {
        case '+':
          return finiteOrValueError(l + r);
        case '-':
          return finiteOrValueError(l - r);
        case '*':
          return finiteOrValueError(l * r);
        case '/':
          return r === 0 ? sheetError('#DIV/0!') : finiteOrValueError(divide(l, r));
        case '^':
          return finiteOrValueError(l ** r);
      }
    }
  }
}

// Decimal inputs such as 2.1 and 0.3 should divide like 21 and 3. Use a common
// unit only while both exact digits fit in safe integers. An epsilon applied
// at ROUNDUP would also erase genuine quantities just over a boundary.
function divide(left: number, right: number): number {
  if (Number.isInteger(left) && Number.isInteger(right)) return left / right;
  const a = decimalParts(left);
  const b = decimalParts(right);
  const unit = Math.min(a.power, b.power);
  const numerator = a.coefficient * 10 ** (a.power - unit);
  const denominator = b.coefficient * 10 ** (b.power - unit);
  return Number.isSafeInteger(numerator) && Number.isSafeInteger(denominator)
    ? numerator / denominator
    : left / right;
}

function decimalParts(value: number): { coefficient: number; power: number } {
  const [digits = '', exponent = '0'] = value.toExponential().split('e');
  const point = digits.indexOf('.');
  return {
    coefficient: Number(digits.replace('.', '')),
    power: Number(exponent) - (point < 0 ? 0 : digits.length - point - 1),
  };
}

function finiteOrValueError(value: number): CellValue {
  return Number.isFinite(value) ? value : sheetError('#VALUE!');
}

function evaluateCall(
  node: Extract<FormulaNode, { kind: 'call' }>,
  ctx: EvaluationContext,
): CellValue {
  const arity = FORMULA_FUNCTION_ARITIES.get(node.name);
  if (arity === undefined) return sheetError('#NAME?');
  if (node.args.length < arity[0] || (arity[1] !== null && node.args.length > arity[1])) {
    return sheetError('#VALUE!');
  }
  if (node.name === 'IFERROR') {
    const value = node.args[0];
    const fallback = node.args[1];
    if (value === undefined || fallback === undefined) return sheetError('#VALUE!');
    const result = evaluateFormula(value, ctx);
    return isSheetError(result) ? evaluateFormula(fallback, ctx) : result;
  }
  if (node.name === 'IF') {
    const first = node.args[0];
    if (first === undefined || node.args.length > 3) {
      return sheetError('#VALUE!');
    }
    const condition = toBoolean(evaluateFormula(first, ctx));
    if (isSheetError(condition)) {
      return condition;
    }
    if (condition) {
      const then = node.args[1];
      return then === undefined ? true : evaluateFormula(then, ctx);
    }
    const otherwise = node.args[2];
    return otherwise === undefined ? false : evaluateFormula(otherwise, ctx);
  }
  const fn = SHEET_FUNCTIONS.get(node.name);
  if (fn === undefined) {
    return sheetError('#NAME?');
  }
  const args: Argument[] = [];
  for (const argNode of node.args) {
    const arg = evaluateArgument(argNode, ctx);
    if (arg.kind === 'value' && isSheetError(arg.value)) {
      // Errors propagate into eager functions; IF and IFERROR handle their branches above.
      return arg.value;
    }
    args.push(arg);
  }
  return fn(args, ctx);
}
