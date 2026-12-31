import { expect, it } from 'vitest';
import { followUps } from '../../pets/shared/follow-ups';

const labels = (reply: string) => followUps(reply).map((step) => step.label);
const link = (title: string, id: string) => `[${title}](/w/ws-1?item=${id})`;

it('opens the pages a reply points to, the last one first, each once', () => {
  expect(
    labels(`${link('Brief', 'a')} then ${link('Outreach', 'b')} and ${link('Brief', 'a')}`),
  ).toEqual(['Open Brief', 'Open Outreach']);
});

it('never turns a link that leaves the workspace into a step', () => {
  expect(
    followUps('[Open me](https://example.com) [x](//evil.test/w/a?item=b) [y](javascript:1)'),
  ).toEqual([]);
});

it('offers tasks for a list or table, a summary for a long reply, and nothing for a short one', () => {
  expect(labels('- one\n- two')).toEqual(['Turn this into tasks']);
  expect(labels('| a | b |\n| - | - |')).toEqual(['Turn this into tasks']);
  expect(labels('word '.repeat(200))).toEqual(['Summarise this']);
  expect(labels('Done.')).toEqual([]);
});
