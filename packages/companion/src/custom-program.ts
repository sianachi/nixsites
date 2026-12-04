import { createParser, tokenize, type ASTNode } from '@openuidev/lang-core';

import type { Problem, StructureProperty } from '@nix/structure-spec';

import { OPENUI_LIBRARY } from './generated/openui-library.js';

/**
 * Whether a custom view's openui-lang program can be drawn, checked with the parser the web
 * renders with (`@openuidev/lang-core`) against the component library the web writes beside
 * this file (`generated/openui-library.ts`). A problem names the line, so the pet can fix that
 * line in the same turn.
 *
 * Property keys are checked only where the program provably reads this container's own children:
 * every Query is `list_items` over `$container`. Any other read (another container, a view, an
 * item) has fields this schema says nothing about, so then no key is refused.
 *
 * shortcut: `item.properties.<key>` is found by token shape, whatever the variable is called, and
 * `properties["key"]` is not looked at; resolve the loop variable properly if a program can
 * mix properties of two containers.
 */

const parser = createParser(OPENUI_LIBRARY);

// lang-core's token kinds are a `const enum`, which cannot be imported under isolatedModules;
// these are the numbers it declares (designer-model.ts repeats them the same way).
const IDENT = 16;
const DOT = 19;

const ITEM_ID = /^[a-f0-9-]{36}$/;
/** Row fields that are not custom properties, which a Query may filter or list by name. */
const ROW_FIELDS = new Set(['title', 'type', 'id', 'dueDate', 'startDate', 'completed']);

function lineOf(program: string, pattern: RegExp): string {
  const index = program.split('\n').findIndex((line) => pattern.test(line));
  return index === -1 ? '' : ` (line ${String(index + 1)})`;
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The statement a parser error or element belongs to, as " (line N)". */
function statementLine(program: string, statementId: string | undefined): string {
  return statementId === undefined
    ? ''
    : lineOf(program, new RegExp(`^\\s*${escape(statementId)}\\s*=`));
}

interface Element {
  typeName: string;
  props: Record<string, unknown>;
  statementId?: string;
}
const isElement = (value: unknown): value is Element =>
  typeof value === 'object' &&
  value !== null &&
  (value as { type?: unknown }).type === 'element' &&
  typeof (value as { typeName?: unknown }).typeName === 'string';

/** Every element under `value`, with the statement it sits in. */
function elements(value: unknown, statementId: string | undefined, out: Element[]): Element[] {
  if (Array.isArray(value)) for (const entry of value) elements(entry, statementId, out);
  else if (isElement(value)) {
    const own = value.statementId ?? statementId;
    out.push({ ...value, ...(own === undefined ? {} : { statementId: own }) });
    for (const prop of Object.values(value.props)) elements(prop, own, out);
  }
  return out;
}

/** Strings a Query argument names a field with, from its AST. */
function queryFields(node: ASTNode | null | undefined, out: string[]): string[] {
  if (node === undefined || node === null) return out;
  if (node.k === 'Obj') {
    for (const [key, value] of node.entries) {
      if ((key === 'property' || key === 'groupBy') && value.k === 'Str') out.push(value.v);
      else if (key === 'properties' && value.k === 'Arr')
        for (const entry of value.els) if (entry.k === 'Str') out.push(entry.v);
      queryFields(value, out);
    }
  } else if (node.k === 'Arr') for (const entry of node.els) queryFields(entry, out);
  return out;
}

export function checkCustomProgram(
  program: string,
  effective: readonly StructureProperty[],
  path: string,
): Problem[] {
  const problems: Problem[] = [];
  const add = (code: string, message: string): void => {
    problems.push({ path, code, message });
  };
  const result = parser.parse(program);

  for (const error of result.meta.errors) {
    if (error.severity === 'warning' && error.code !== 'no-root') continue;
    add(
      'program-parse',
      error.code === 'no-root'
        ? 'The program has no root statement. Start it with root = Stack([...]).'
        : `${error.message}${statementLine(program, error.statementId)}`,
    );
  }
  if (result.meta.incomplete)
    add('program-parse', 'The program is cut off: a bracket, parenthesis or string is not closed.');
  for (const name of result.meta.unresolved)
    add(
      'program-parse',
      `'${name}' is used but never defined${lineOf(program, new RegExp(`\\b${escape(name)}\\b`))}.`,
    );

  // Files and links in a literal must be what the component accepts; an expression is checked
  // when it runs.
  for (const element of elements(result.root, undefined, [])) {
    const at = statementLine(program, element.statementId);
    const file = element.props.file;
    if (
      (element.typeName === 'Image' || element.typeName === 'Video') &&
      typeof file === 'string'
    ) {
      if (!ITEM_ID.test(file))
        add(
          'program-file',
          `${element.typeName} takes the item id of a file in this workspace, not a URL or a name${at}.`,
        );
    }
    const to = element.props.to;
    if (element.typeName === 'Link' && typeof to === 'string' && !ITEM_ID.test(to)) {
      let https = false;
      try {
        https = new URL(to).protocol === 'https:';
      } catch {
        // Not an address at all: refused below.
      }
      if (!https)
        add('program-link', `Link takes an item id or a full https address, not '${to}'${at}.`);
    }
  }

  // Property keys, only when every read is of this container's children.
  const queries = result.queryStatements;
  const ownChildrenOnly =
    queries.length > 0 &&
    queries.every(
      (query) =>
        query.toolAST?.k === 'Str' &&
        query.toolAST.v === 'list_items' &&
        query.argsAST?.k === 'Obj' &&
        query.argsAST.entries.some(
          ([key, value]) =>
            key === 'parentId' && value.k === 'StateRef' && value.n === '$container',
        ),
    );
  if (!ownChildrenOnly) return problems;
  const keys = new Set(effective.map((property) => property.key));
  const names = new Set([...keys, ...effective.map((property) => property.label.toLowerCase())]);
  const missing = (key: string): string =>
    `'${key}' is not a field of this item. Its fields are: ${[...keys].join(', ') || 'none'}.`;
  const tokens = tokenize(program) as { t: number; v?: string | number }[];
  for (let at = 0; at + 4 < tokens.length; at++) {
    const [dot, member, access, key] = [tokens[at], tokens[at + 1], tokens[at + 2], tokens[at + 3]];
    if (
      dot?.t === DOT &&
      member?.t === IDENT &&
      member.v === 'properties' &&
      access?.t === DOT &&
      key?.t === IDENT &&
      typeof key.v === 'string' &&
      !keys.has(key.v)
    )
      add(
        'program-key',
        `${missing(key.v)}${lineOf(program, new RegExp(`properties\\.${escape(key.v)}\\b`))}`,
      );
  }
  for (const query of queries)
    for (const name of queryFields(query.argsAST, [])) {
      if (!name.startsWith('$') && !ROW_FIELDS.has(name) && !names.has(name.toLowerCase()))
        add('program-key', `${missing(name)}${statementLine(program, query.statementId)}`);
    }
  return problems;
}
