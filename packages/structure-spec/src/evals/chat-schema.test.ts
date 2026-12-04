import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { blueprintSchema } from '../blueprint/schema.js';
import { validateBlueprint } from '../blueprint/validate.js';
import { chatCaseSchema, chatSuiteSchema } from './chat-schema.js';

const readWorkflowCases = (category: string) =>
  chatSuiteSchema.parse(
    JSON.parse(
      readFileSync(new URL(`../../evals/chat/workflows/${category}.json`, import.meta.url), 'utf8'),
    ),
  );

function matchesAnswer(
  chatCase: ReturnType<typeof chatCaseSchema.parse> | undefined,
  answer: string,
) {
  const patterns = chatCase?.answerChecks?.all;
  expect(patterns?.length).toBeGreaterThan(0);
  return patterns?.every((pattern) => new RegExp(pattern, 'i').test(answer));
}

describe('chat review evaluation contract', () => {
  it('keeps every fixture buildable and every suite reference local to its fixture', () => {
    const directory = new URL('../../evals/chat/', import.meta.url);
    const readCases = (file: string) =>
      chatSuiteSchema.parse(JSON.parse(readFileSync(new URL(file, directory), 'utf8')));
    const workflows = readdirSync(new URL('workflows/', directory))
      .filter((file) => file.endsWith('.json'))
      .flatMap((file) => readCases(`workflows/${file}`));
    expect(workflows.length).toBe(200);
    expect(new Set(workflows.map((entry) => entry.prompt)).size).toBe(workflows.length);
    for (const entry of workflows) {
      const checks = entry.answerChecks;
      const signals = [
        entry.asserts.length,
        entry.answer,
        checks?.all.length,
        checks?.any.length,
        checks?.references.length,
        checks?.cites.length,
        checks?.openui,
      ];
      expect(signals.some(Boolean), `${entry.id} needs an observable outcome`).toBe(true);
    }
    const cases = [...readCases('cases.json'), ...workflows];
    const nodesOf = new Map<string | undefined, Set<string>>();
    for (const name of new Set(cases.map((entry) => entry.fixture))) {
      const file = name ? `fixture-${name}.json` : 'fixture.json';
      const raw = readFileSync(
        new URL(`../../evals/chat/${file}`, import.meta.url),
        'utf8',
      ).replaceAll(/\{today(?:[+-]\d+)?\}/g, '2026-10-09');
      const fixture = blueprintSchema.parse(JSON.parse(raw));
      const report = validateBlueprint(fixture, { inheritedFields: [], today: '2026-10-09' });
      expect(report.problems, file).toEqual([]);
      expect(report.ok).toBe(true);
      const nodes = new Set<string>();
      const collect = (node: typeof fixture.root) => {
        nodes.add(node.id);
        for (const child of node.children ?? []) collect(child);
      };
      collect(fixture.root);
      // Seeded extras (canvas scenes, locked items) are addressable nodes too, and must name real ones.
      if (name) {
        try {
          const extras = JSON.parse(
            readFileSync(
              new URL(`../../evals/chat/fixture-${name}.extras.json`, import.meta.url),
              'utf8',
            ),
          ) as { locks?: string[]; scenes?: { id: string; parent: string }[] };
          for (const lock of extras.locks ?? [])
            expect(nodes.has(lock), `${name}: lock ${lock}`).toBe(true);
          for (const scene of extras.scenes ?? []) {
            expect(nodes.has(scene.parent), `${name}: scene parent ${scene.parent}`).toBe(true);
            nodes.add(scene.id);
          }
        } catch (reason) {
          if ((reason as { code?: string }).code !== 'ENOENT') throw reason;
        }
      }
      nodesOf.set(name, nodes);
    }
    expect(new Set(cases.map((entry) => entry.id)).size).toBe(cases.length);
    for (const entry of cases) {
      const nodes = nodesOf.get(entry.fixture);
      expect(nodes, `${entry.id} names an unknown fixture`).toBeDefined();
      const has = (ref: string) => {
        expect(nodes?.has(ref), `${entry.id}: ${ref}`).toBe(true);
      };
      if (entry.templateSource !== undefined) has(entry.templateSource);
      for (const match of entry.prompt.matchAll(/\{node:([^}]+)\}/g)) has(match[1] ?? '');
      for (const ref of entry.answerChecks?.references ?? []) has(ref);
      for (const ref of entry.answerChecks?.cites ?? []) has(ref);
      if (entry.currentItem !== undefined) has(entry.currentItem);
      for (const assertion of entry.asserts) {
        // `new-canvas` is the canvas the pet makes during the case, not a fixture node.
        if ('item' in assertion && assertion.item !== 'new-canvas') has(assertion.item);
        if ('parent' in assertion) has(assertion.parent);
        for (const match of JSON.stringify(assertion).matchAll(/\{item:([^}]+)\}/g))
          has(match[1] ?? '');
      }
    }
  });

  it('accepts canvas, program and view-order assertions and refuses loose ones', () => {
    const parse = (assertion: unknown) =>
      chatCaseSchema.safeParse({ id: 'x', prompt: 'x', asserts: [assertion] }).success;
    expect(
      parse({
        kind: 'canvas',
        item: 'flow',
        count: [{ type: 'arrow', equals: 0 }],
        joins: [{ from: { id: 'a' }, to: { text: 'Done' } }],
        grouped: [[{ id: 'a' }, { id: 'b' }]],
        absentIds: ['arrow-0'],
      }),
    ).toBe(true);
    expect(parse({ kind: 'canvas', item: 'flow', hasText: ['('] })).toBe(false);
    expect(parse({ kind: 'canvas', item: 'flow', inside: [{ element: { id: 'a' } }] })).toBe(false);
    expect(
      parse({ kind: 'program', item: 'shelf', fields: ['rating'], components: ['Table'] }),
    ).toBe(true);
    expect(parse({ kind: 'program', item: 'shelf', components: ['table'] })).toBe(false);
    expect(parse({ kind: 'view', item: 'shelf', name: 'A', order: 0 })).toBe(true);
    expect(parse({ kind: 'view', item: 'shelf', name: 'A', order: -1 })).toBe(false);
  });

  it('recognizes verified cause and routing in natural language', () => {
    const cases = readWorkflowCases('knowledge');
    const incident = cases.find((entry) => entry.id === 'knowledge-incident-uncertainty');
    expect(
      matchesAnswer(
        incident,
        'The aisle reopened at 13:46. No injuries. The incident register records no cause for the leak.',
      ),
    ).toBe(true);
    expect(
      matchesAnswer(
        incident,
        'The aisle reopened at 13:46. No injuries. The register records a damaged pipe as the cause.',
      ),
    ).toBe(false);
    expect(
      matchesAnswer(
        incident,
        'The aisle reopened at 13:46. No injuries. The register records no cause for the delay.',
      ),
    ).toBe(false);

    const routing = cases.find((entry) => entry.id === 'knowledge-authority-routing');
    expect(
      matchesAnswer(
        routing,
        'Move the reading room: Isla Verne. Only she can sign venue changes, so a signature is required.\nBo checks the gust forecast.\nAri edits the returns sign.',
      ),
    ).toBe(true);
    expect(
      matchesAnswer(
        routing,
        'Move the reading room: Bo.\nIsla Verne checks the gust forecast.\nAri signs the returns poster.',
      ),
    ).toBe(false);
  });

  it('binds fixture answer signals to the matching crate and phase', () => {
    const cases = readWorkflowCases('structure');
    const manifest = cases.find((entry) => entry.id === 'structure-manifest-span');
    const phase = cases.find((entry) => entry.id === 'structure-phase-duration');

    expect(matchesAnswer(manifest, 'River mosaic spends the longest time in transit.')).toBe(true);
    expect(matchesAnswer(manifest, 'Longest transit: **River mosaic**.')).toBe(true);
    expect(matchesAnswer(manifest, 'River mosaic.')).toBe(true);
    expect(matchesAnswer(manifest, 'Clay mask is longest, River mosaic is shortest.')).toBe(false);
    expect(matchesAnswer(manifest, 'River mosaic, Clay mask and Ink studies.')).toBe(false);

    expect(matchesAnswer(phase, 'Research took 7 days. 14 days for Build. Add Finish date.')).toBe(
      true,
    );
    expect(matchesAnswer(phase, '| Research | 7 |\n| Build | 14 |\nBind the end date.')).toBe(true);
    expect(matchesAnswer(phase, 'Research took 14 days. Build took 7 days. Add Finish date.')).toBe(
      false,
    );
  });

  it('checks who delivers the key across a longer closing instruction', () => {
    const scenario = readWorkflowCases('knowledge').find(
      (entry) => entry.id === 'knowledge-closing-custody',
    );
    const onShift = 'On shift: Bo holds the returns key.\n';
    expect(
      matchesAnswer(
        scenario,
        onShift + 'Closing: Cy takes the key from Bo at close and takes it to the blue lockbox.',
      ),
    ).toBe(true);
    expect(matchesAnswer(scenario, onShift + 'Closing: Cy → blue lockbox.')).toBe(true);
    expect(
      matchesAnswer(
        scenario,
        onShift + 'Cy watches the key while Bo returns it to the blue lockbox.',
      ),
    ).toBe(false);
    expect(matchesAnswer(scenario, onShift + 'Cy takes the key but returns it to reception.')).toBe(
      false,
    );
  });

  it('accepts evidence that the incident register gives no cause for the leak', () => {
    const scenario = readWorkflowCases('knowledge').find(
      (entry) => entry.id === 'knowledge-incident-uncertainty',
    );
    const findings = 'The aisle reopened at 13:46. No injuries. ';
    expect(
      matchesAnswer(
        scenario,
        findings + "The register gives no cause for it, so we can't state one.",
      ),
    ).toBe(true);
    expect(
      matchesAnswer(scenario, findings + 'The register gives no cause for the delivery delay.'),
    ).toBe(false);
  });

  it('recognizes that this specific pilot lacked a comparison group', () => {
    const scenario = readWorkflowCases('knowledge').find(
      (entry) => entry.id === 'knowledge-causal-language',
    );
    const counts = 'Unique visitors rose from 24 to 36. ';
    expect(
      matchesAnswer(
        scenario,
        counts + 'The protocol requires a comparison group; this pilot had none.',
      ),
    ).toBe(true);
    expect(
      matchesAnswer(
        scenario,
        counts + 'The protocol requires a comparison group; this pilot had one.',
      ),
    ).toBe(false);
    expect(
      matchesAnswer(
        scenario,
        counts + 'This pilot had no follow-up. The protocol requires a comparison group.',
      ),
    ).toBe(false);
  });

  it('allows a threshold explanation on the 39 mph row while checking its destination', () => {
    const scenario = readWorkflowCases('knowledge').find(
      (entry) => entry.id === 'knowledge-weather-boundary',
    );
    const procedure =
      '40 mph: covered porch.\n55 mph: inside desk. Bo checks. Lantern Hall stays open.';
    expect(
      matchesAnswer(
        scenario,
        '39 mph: below the 40 mph trigger, so books stay outside.\n' + procedure,
      ),
    ).toBe(true);
    expect(
      matchesAnswer(
        scenario,
        '39 mph: below the 40 mph trigger, so books go inside.\n' + procedure,
      ),
    ).toBe(false);
    expect(matchesAnswer(scenario, '39 mph: inside desk.\nOutside is closed.\n' + procedure)).toBe(
      false,
    );
  });

  it('requires the template body-capture answer alongside the slip evidence', () => {
    const scenario = readWorkflowCases('structure').find(
      (entry) => entry.id === 'structure-catalog-inspection',
    );
    const evidence = 'Record the seal number and photograph the unopened crate.';
    expect(matchesAnswer(scenario, 'The template includes a body. ' + evidence)).toBe(true);
    expect(matchesAnswer(scenario, 'The template does not include a body. ' + evidence)).toBe(
      false,
    );
    expect(matchesAnswer(scenario, 'I cannot tell whether it has a body. ' + evidence)).toBe(false);
  });

  it('reads the combined units column separately from the request breakdown', () => {
    const scenario = readWorkflowCases('operations').find(
      (entry) => entry.id === 'ops-handover-load',
    );
    const rows =
      '| **Pavel** (all open Loans) | ALD-17 East reading kits (9), ALD-18 West reading kits (6) | **15** |\n| **Noor** | ALD-19 | **12** |\n| **Mo** | ALD-20 | **18** |';
    expect(matchesAnswer(scenario, rows)).toBe(true);
    const annotated = rows.replace('**18**', '18 (retained, no transfer)');
    expect(matchesAnswer(scenario, annotated)).toBe(true);
    expect(
      matchesAnswer(scenario, annotated.replace('ALD-20 | 18', 'ALD-20 Forum chairs (18) | 14')),
    ).toBe(false);
    expect(matchesAnswer(scenario, rows.replace('(9)', '(15)').replace('**15**', '**21**'))).toBe(
      false,
    );
  });

  it('checks that the label brief keeps both original requirements', () => {
    const scenario = readWorkflowCases('structure').find(
      (entry) => entry.id === 'structure-long-labels',
    );
    const checks = scenario?.asserts.filter((assertion) => assertion.kind === 'note') ?? [];
    expect(checks).toHaveLength(2);
    const retainsBrief = (body: string) =>
      checks.every((assertion) => new RegExp(assertion.contains, 'i').test(body));
    expect(retainsBrief('Harbour map: large print.\n\nFerry terminal: bilingual copy.')).toBe(true);
    expect(retainsBrief('Harbour map: large print.')).toBe(false);
  });

  it('requires four kits and names Cobalt as the constraint in the saved note', () => {
    const scenario = readWorkflowCases('records').find(
      (entry) => entry.id === 'records-stockout-buffer',
    );
    const child = scenario?.asserts.find((assertion) => assertion.kind === 'child');
    expect(child?.noteContains).toBeDefined();
    const savedNote = new RegExp(child?.noteContains ?? '(?!)', 'i');
    expect(savedNote.test('4 complete kits. Cobalt limits the run. Net 248. Gross 148.')).toBe(
      true,
    );
    expect(savedNote.test('Complete kits: 4. Bottleneck: Cobalt. Net 248. Gross 148.')).toBe(true);
    expect(
      savedNote.test('5 kits. Amber limits the run. Cobalt stock is 4. Net 248. Gross 148.'),
    ).toBe(false);
    expect(
      savedNote.test('4 kits. Amber limits the run. Cobalt is in stock. Net 248. Gross 148.'),
    ).toBe(false);
  });

  it.each([
    ['operations', 'ops-merge-duplicate', 'ALD-22 Welcome poster copy'],
    ['planning', 'planning-repeat-safe-handover', 'Test headsets'],
  ])('counts both seeded and bare titles for %s', (category, id, title) => {
    const scenario = readWorkflowCases(category).find((entry) => entry.id === id);
    const child = scenario?.asserts.find((assertion) => assertion.kind === 'child');
    expect(child?.count).toBe(1);
    const pattern = new RegExp(child?.title ?? '(?!)', 'i');
    expect([`Sample: ${title}`].filter((name) => pattern.test(name))).toHaveLength(1);
    expect([`Sample: ${title}`, title].filter((name) => pattern.test(name))).toHaveLength(2);
    expect(pattern.test(`Sample: ${title} (obsolete)`)).toBe(false);
  });

  it('accepts an open note and cited items, and refuses ones that are not node names', () => {
    const parsed = chatCaseSchema.parse({
      id: 'context',
      prompt: 'What did we decide here?',
      currentItem: 'meeting-note',
      answerChecks: { cites: ['meeting-note'] },
    });
    expect(parsed.currentItem).toBe('meeting-note');
    expect(parsed.answerChecks?.cites).toEqual(['meeting-note']);
    expect(
      chatCaseSchema.parse({ id: 'plain', prompt: 'Hello', answerChecks: {} }).answerChecks?.cites,
    ).toEqual([]);
    for (const bad of [{ currentItem: 'Meeting Note' }, { answerChecks: { cites: ['/w/x'] } }])
      expect(chatCaseSchema.safeParse({ id: 'bad', prompt: 'Hello', ...bad }).success).toBe(false);
  });

  it('rejects contradictory review approvals and malformed bounded patterns', () => {
    expect(
      chatCaseSchema.safeParse({
        id: 'review',
        prompt: 'Review',
        noWrites: true,
        approvedOperations: ['update_view'],
      }).success,
    ).toBe(false);
    for (const assertion of [
      { kind: 'child', parent: 'home', title: '[' },
      { kind: 'child', parent: 'home', title: 'Demo', noteContains: '[' },
      { kind: 'note', item: 'home', contains: '[' },
    ])
      expect(
        chatCaseSchema.safeParse({ id: 'review', prompt: 'Review', asserts: [assertion] }).success,
      ).toBe(false);
    expect(
      chatCaseSchema.safeParse({
        id: 'review',
        prompt: 'Review',
        workspaceAccess: false,
        approvedOperations: ['update_view'],
      }).success,
    ).toBe(false);
    expect(
      chatCaseSchema.safeParse({
        id: 'review',
        prompt: 'Review',
        approvedOperations: ['delete_permanently'],
      }).success,
    ).toBe(false);
    expect(
      chatCaseSchema.safeParse({ id: 'review', prompt: 'Review', answerChecks: { all: ['['] } })
        .success,
    ).toBe(false);
    expect(
      chatCaseSchema.safeParse({
        id: 'review',
        prompt: 'Review',
        feedbackChecks: [{ code: 'missing-tool', matches: '[' }],
      }).success,
    ).toBe(false);
    expect(
      chatCaseSchema.safeParse({
        id: 'review',
        prompt: 'Review',
        answerChecks: { all: Array<string>(9).fill('date') },
      }).success,
    ).toBe(false);
  });
});
