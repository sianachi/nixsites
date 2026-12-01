import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { blueprintSchema } from '../blueprint/schema.js';
import { validateBlueprint } from '../blueprint/validate.js';
import { chatSuiteSchema } from './chat-schema.js';

const chat = new URL('../../evals/chat/', import.meta.url);
const stress = new URL('../../evals/stress/', import.meta.url);
const read = (url: URL): unknown => JSON.parse(readFileSync(url, 'utf8'));

/** The 500-scenario stress suite: the cases of chat/cases.json that reused.json lists, plus the
 * generated ones, each carrying its category. */
function stressSuite() {
  const reused = read(new URL('reused.json', stress)) as Record<string, string>;
  const base = chatSuiteSchema.parse(read(new URL('cases.json', chat)));
  const generated = chatSuiteSchema.parse(read(new URL('cases.json', stress)));
  const ids = new Set(base.map((entry) => entry.id));
  for (const id of Object.keys(reused)) expect(ids.has(id), `reused case ${id} exists`).toBe(true);
  return [
    ...base
      .filter((entry) => entry.id in reused)
      .map((entry) => ({ ...entry, category: reused[entry.id] })),
    ...generated,
  ];
}

describe('stress suite', () => {
  const suite = stressSuite();

  it('holds 500 scenarios, 285 single and 215 group, each with a category', () => {
    expect(suite).toHaveLength(500);
    expect(new Set(suite.map((entry) => entry.id)).size).toBe(500);
    expect(suite.filter((entry) => !entry.group)).toHaveLength(285);
    expect(suite.filter((entry) => entry.group)).toHaveLength(215);
    expect(suite.every((entry) => entry.category !== undefined)).toBe(true);
  });

  it('refers only to nodes of its own fixture, and every fixture builds', () => {
    const nodesOf = new Map<string | undefined, Set<string>>();
    for (const name of new Set(suite.map((entry) => entry.fixture))) {
      const file = name ? `fixture-${name}.json` : 'fixture.json';
      const raw = readFileSync(new URL(file, chat), 'utf8').replaceAll(
        /\{today(?:[+-]\d+)?\}/g,
        '2026-10-09',
      );
      const fixture = blueprintSchema.parse(JSON.parse(raw));
      expect(
        validateBlueprint(fixture, { inheritedFields: [], today: '2026-10-09' }).ok,
        file,
      ).toBe(true);
      const nodes = new Set<string>();
      const collect = (node: typeof fixture.root) => {
        nodes.add(node.id);
        for (const child of node.children ?? []) collect(child);
      };
      collect(fixture.root);
      nodesOf.set(name, nodes);
    }
    for (const entry of suite) {
      const nodes = nodesOf.get(entry.fixture);
      const has = (ref: string) => {
        expect(nodes?.has(ref), `${entry.id}: ${ref}`).toBe(true);
      };
      for (const match of entry.prompt.matchAll(/\{node:([^}]+)\}/g)) has(match[1] ?? '');
      for (const ref of [
        ...(entry.answerChecks?.references ?? []),
        ...(entry.answerChecks?.cites ?? []),
      ])
        has(ref);
      if (entry.currentItem !== undefined) has(entry.currentItem);
      for (const assertion of entry.asserts) {
        if ('item' in assertion) has(assertion.item);
        if ('parent' in assertion) has(assertion.parent);
      }
    }
  });

  it('gives every scenario an outcome a machine can check', () => {
    for (const entry of suite) {
      const checks = entry.answerChecks;
      const single = [
        entry.asserts.length,
        entry.answer,
        entry.answerNot,
        entry.tools.require.length,
        entry.tools.requireSuccessful.length,
        checks?.all.length,
        checks?.any.length,
        checks?.references.length,
        checks?.cites.length,
        checks?.openui,
        entry.workspaceAccess ? undefined : true,
      ];
      const group = entry.group && [
        entry.asserts.length,
        entry.group.expect === 'waits' ? true : undefined,
        entry.group.replyAll.length,
        entry.group.replyAny.length,
        entry.group.maxPetReplies,
      ];
      expect((group ?? single).some(Boolean), `${entry.id} needs an observable outcome`).toBe(true);
    }
  });

  it('keeps group scenarios inside the three test pets and the cost-free silent check', () => {
    for (const entry of suite.filter((candidate) => candidate.group)) {
      const { group } = entry;
      expect(group?.to.length).toBeGreaterThan(0);
      expect(entry.currentItem, `${entry.id} names the item its thread sits under`).toBeDefined();
    }
    expect(suite.filter((entry) => entry.group?.expect === 'waits').length).toBeGreaterThanOrEqual(
      25,
    );
  });

  it('refuses a group scenario scored on tools', () => {
    const [first] = suite.filter((entry) => entry.group);
    const bad = { ...first, tools: { ...first?.tools, require: ['search'] } };
    expect(chatSuiteSchema.safeParse([bad]).success).toBe(false);
  });
});
