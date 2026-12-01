import assert from 'node:assert/strict';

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
    ['artifacts', 'jobs', 'views'],
  );
  for (const skill of skills) assert.ok(skill.body.length > 500, skill.name);
});

test('a skill loads only for a conversation on its subject', () => {
  assert.deepEqual(names('hello, how are you?'), []);
  assert.deepEqual(names('Rename this note to Budget'), []);
  assert.deepEqual(names('Show my tasks as a board'), ['artifacts', 'views']);
  assert.deepEqual(names('Every Friday at 4pm draft my status note'), ['jobs']);
  assert.deepEqual(names('When a recruiter message lands in my inbox, add it to Job leads'), [
    'jobs',
  ]);
  assert.deepEqual(names('Make me a tip calculator'), ['artifacts']);
  assert.deepEqual(names('Export my finished books as a Word document'), ['views']);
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
