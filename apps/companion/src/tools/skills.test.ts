import assert from 'node:assert/strict';

import {
  compileFields,
  compileView,
  entriesSpecSchema,
  viewSetupSpecSchema,
} from '@nix/structure-spec';
import { test } from 'vitest';

import { builtInSkills, parseSkill, skillsFor } from './skills.ts';

const names = (text: string): string[] =>
  builtInSkills()
    .filter((skill) => skill.triggers.test(text))
    .map((skill) => skill.name);

test('every shipped skill parses and has a body', () => {
  const skills = builtInSkills();
  assert.deepEqual(
    skills.map((skill) => skill.name),
    [
      'artifacts',
      'canvas',
      'capabilities',
      'cleanup',
      'collaboration',
      'design',
      'jobs',
      'looking',
      'planning',
      'records',
      'suggest',
      'views',
      'web',
    ],
  );
  for (const skill of skills) assert.ok(skill.body.length > 500, skill.name);
});

test('a skill loads only for a conversation on its subject', () => {
  assert.deepEqual(names('hello, how are you?'), []);
  assert.deepEqual(names('Rename this note to Budget'), []);
  assert.ok(names('Show my tasks as a board').includes('views'));
  assert.ok(names('Every Friday at 4pm draft my status note').includes('jobs'));
  assert.ok(
    names('When a recruiter message lands in my inbox, add it to Job leads').includes('jobs'),
  );
  assert.ok(names('Make me a tip calculator').includes('artifacts'));
  assert.ok(names('Export my finished books as a Word document').includes('views'));
});

// A missed trigger silently drops rules, so each realistic phrasing names the skills that must load.
const phrasings: [string, string[]][] = [
  ['catch me up on the team', ['collaboration']],
  ['what changed since yesterday?', ['collaboration']],
  ['which review requests need me?', ['collaboration']],
  ['summarize the decisions on this note', ['collaboration']],
  ['block out time for these', ['planning']],
  ['find time for my study sessions this week', ['planning']],
  ['plan my day', ['planning']],
  ['ping me every Friday', ['jobs']],
  ['remind me two days before each publish date', ['jobs']],
  ['text me weekdays at 7:30 about the bins', ['jobs']],
  ['tidy this up', ['cleanup', 'canvas']],
  ['declutter my workspace', ['cleanup']],
  ['are there any duplicates in here?', ['cleanup']],
  ['archive old stuff', ['cleanup']],
  ['sketch a flow', ['canvas']],
  ['draw a graph with five nodes', ['canvas', 'looking']],
  ['add an edge between these two nodes', ['canvas']],
  ['move the blue box under the other one', ['canvas']],
  ['what did I draw here?', ['canvas']],
  ['make the arrows go away', ['canvas']],
  ['make this page look nicer', ['views', 'looking']],
  ['turn this list into a board', ['views']],
  ['Convert this CSV note to rows in a sheet', ['views', 'records']],
  ['Add a sheet with Owner and Cost', ['views', 'looking']],
  ['Show the outline', ['views', 'looking']],
  ['Check if an invoice appears in Receivables', ['views', 'looking']],
  ['Check if the invoice appears in Overdue', ['views', 'looking']],
  ['Is the draft visible in Archive?', ['views', 'looking']],
  ['Does Taylor show up in Onboarding?', ['views', 'looking']],
  ['Is the invoice visible in Receivables?', ['views', 'looking']],
  ['get rid of the calendar view', ['views']],
  ['put the table first', ['views']],
  ['show how my notes link together as a graph', ['views']],
  ['link these two notes', ['views']],
  ['I keep forgetting who owes me money', ['suggest']],
  ['add these 40 emails to the contacts', ['records']],
  ['Resume the interrupted import of 200 children', ['records']],
  ['set up a system for my reading', ['design']],
  ['what does their pricing page say?', ['web']],
  ['what can you do?', ['capabilities']],
  ['show me overdue tasks', ['artifacts']],
  ['clean up the sketch', ['canvas', 'cleanup']],
  ['check https://example.com for the latest version', ['web']],
];

test.each(phrasings)('%s loads its skill', (message, expected) => {
  const loaded = names(message);
  for (const name of expected)
    assert.ok(loaded.includes(name), `${message}: ${name} in ${loaded.join()}`);
});

test('a view or a canvas always brings the looking rule with it', () => {
  for (const message of ['Add a board view', 'sketch a flow', 'redo the dashboard layout']) {
    assert.ok(names(message).includes('looking'), message);
  }
});

test('the suggested add-view specs match the tool schema', () => {
  const body = builtInSkills().find((skill) => skill.name === 'views')?.body ?? '';
  const examples = body
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('{"views":'));
  const views = examples.flatMap((example) => viewSetupSpecSchema.parse(JSON.parse(example)).views);
  for (const kind of ['board', 'calendar', 'timeline', 'sheet'])
    assert.ok(
      views.some((view) => view.kind === kind),
      kind,
    );
});

test('tabular note examples compile with the requested numeric column and keep zero values', () => {
  const body = builtInSkills().find((skill) => skill.name === 'views')?.body ?? '';
  const example = body
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.startsWith('{"entries":'));
  assert.ok(example);
  const entries = entriesSpecSchema.parse(JSON.parse(example)).entries;
  assert.deepEqual(entries, [{ title: 'Sample', values: { cost: 0 } }]);
  const setups = body
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('{"views":') && line.includes('"fields"'));
  const kinds = setups.map((text) => {
    const setup = viewSetupSpecSchema.parse(JSON.parse(text));
    const { properties } = compileFields(setup.fields ?? [], { existing: [] });
    assert.deepEqual(
      properties.map(({ key, type }) => ({ key, type })),
      [{ key: 'cost', type: 'number' }],
    );
    const first = setup.views[0];
    assert.ok(first);
    const view = compileView(first, properties, new Set());
    assert.deepEqual(view.columns, ['cost']);
    return view.kind;
  });
  assert.deepEqual(kinds.sort(), ['list', 'sheet']);
});

test('a notification draft includes only the requested action and no invented start date', () => {
  const example = builtInSkills()
    .find((skill) => skill.name === 'jobs')
    ?.body.split('\n')
    .find((line) => line.startsWith('{"name"') && line.includes('"freq":"daily"'));
  assert.ok(example);
  const body: unknown = JSON.parse(example);
  assert.deepEqual(body, {
    name: 'Reading break',
    enabled: false,
    scopeItemId: '<Reading list id>',
    trigger: {
      type: 'schedule',
      freq: 'daily',
      interval: 1,
      time: '18:00',
      timeZone: 'Europe/Paris',
    },
    conditions: [],
    actions: [{ type: 'notify', title: 'Reading break' }],
  });
});

test('a follow-up keeps the skill the conversation already loaded', () => {
  const block = skillsFor([
    'What is coming up?',
    "I'd suggest a calendar view. Want me to?",
    'yes',
  ]);
  assert.match(block, /# Skill: views/);
  assert.doesNotMatch(block, /# Skill: jobs/);
});

test('no match gives no block, and a broken file is refused', () => {
  assert.equal(skillsFor(['thanks']), '');
  assert.throws(() => parseSkill('no header'));
  assert.throws(() => parseSkill('---\nname: x\n---\nbody'));
});
