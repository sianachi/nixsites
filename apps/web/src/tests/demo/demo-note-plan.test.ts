import { describe, expect, it } from 'vitest';
import { DEMO_NOTES, PICNIC } from '../../demo/demo-core';
import { planNote } from '../../demo/demo-note-plan';

describe('the local demo companion', () => {
  it('gets the picnic rows, names and completed item from the note itself', () => {
    const plan = planNote(DEMO_NOTES[PICNIC] ?? '');
    expect(plan.grouping).toBe('person');
    expect(plan.rows.map((row) => [row.title, row.group, row.done])).toEqual([
      ['Sandwiches', 'You', false],
      ['Lemonade', 'You', false],
      ['Picnic blanket', 'Sam', true],
      ['Cups', 'Sam', false],
      ['Strawberries', 'Jo', false],
    ]);
  });

  it('uses names and the actual words in a completely different note', () => {
    const plan = planNote(
      'Ava will book the studio. Ben will print flyers and invite guests.\nMina: bring tea, fruit and cakes',
    );
    expect(plan.grouping).toBe('person');
    expect(plan.rows.map((row) => [row.title, row.group])).toEqual([
      ['Book the studio', 'Ava'],
      ['Print flyers', 'Ben'],
      ['Invite guests', 'Ben'],
      ['Tea', 'Mina'],
      ['Fruit', 'Mina'],
      ['Cakes', 'Mina'],
    ]);
  });

  it('keeps a plain list in order, honors ticks and falls back to progress', () => {
    const plan = planNote(
      '1. Book flights\n- [x] Check passports\n* Find a hotel\n- [ ] Book flights',
    );
    expect(plan.grouping).toBe('status');
    expect(plan.rows.map((row) => [row.title, row.group, row.done])).toEqual([
      ['Book flights', 'To do', false],
      ['Check passports', 'Done', true],
      ['Find a hotel', 'To do', false],
    ]);
  });

  it('uses section headings for groups and keeps arbitrary free text as ideas', () => {
    expect(
      planNote('Kitchen:\nFix tap\nSweep floor\nGarden:\nWater herbs').rows.map((row) => row.group),
    ).toEqual(['Kitchen', 'Kitchen', 'Garden']);
    expect(
      planNote('Explore Lake Tekapo. 見たいもの。\n3.5 hours on the train').rows.map(
        (row) => row.title,
      ),
    ).toEqual(['Explore Lake Tekapo', '見たいもの', '3.5 hours on the train']);
    expect(planNote('Shopping list:\nBread\nMilk').grouping).toBe('status');
    expect(planNote('[ ] [x] Check passports').rows).toEqual([
      { title: 'Check passports', group: 'Done', done: true },
    ]);
    expect(planNote('  \n\t- [ ]  ').rows).toEqual([]);
    expect(
      planNote('I need to call Dad, book a train and buy flowers.').rows.map((row) => row.title),
    ).toEqual(['Call Dad', 'Book a train', 'Buy flowers']);
  });
});
