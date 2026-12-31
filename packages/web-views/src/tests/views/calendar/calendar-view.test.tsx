import { useState } from 'react';
import { Link } from 'react-router';
import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { StatusLine, UndoProvider } from '@nix/ui';
import { renderAt } from '@nix/web-editor/testing/render-with-router';
import { stubViewport } from '@nix/web-foundation/testing/stub-viewport';
import { aView } from '@nix/web-collections/testing/view-fixture';
import { ROW_HEIGHT } from '../../../calendar/hours/geometry';
import { CalendarView } from '../../../calendar/calendar-view';
import { ContainerView } from '../../../core/container-view';
import type { EffectiveSchema, Item, View } from '@nix/web-collections/core/container-model';
import { aContainer, views } from '@nix/web-collections/testing/container-fixture';
import type { ContainerData } from '@nix/web-collections/core/use-container';

/**
 * The calendar, driven the way a person drives it.
 *
 * **The whole suite runs ten hours west of UTC, on purpose.** Placement bugs in calendars are
 * timezone bugs: `new Date('2026-03-01')` is UTC midnight, and in Honolulu that is the afternoon of
 * the 28th of February. A suite that runs in UTC cannot tell a calendar that compares date text
 * from one that quietly shifts every item back a day for half the world, because in UTC the two
 * behave identically. Running here means every assertion below is also an assertion that no stored
 * date was turned into an instant.
 */
process.env.TZ = 'Pacific/Honolulu';

const SCHEMA: EffectiveSchema = {
  properties: [
    { key: 'due', label: 'Due', type: 'date', options: [], required: false },
    {
      key: 'status',
      label: 'Status',
      type: 'select',
      options: ['open', 'blocked'],
      required: false,
    },
  ],
  declared: [],
  inherit: true,
};

const VIEW: View = aView({
  id: 'view-schedule',
  name: 'Schedule',
  kind: 'calendar',
  columns: ['title', 'status'],
  dateProperty: 'due',
});

function itemOf(id: string, title: string, properties: Record<string, unknown>): Item {
  return {
    id,
    workspaceId: 'a1000000-0000-4000-8000-000000000001',
    parentId: 'folder-1',
    type: 'note',
    title,
    hasChildren: false,
    seq: 1000,
    lifecycleState: 'active',
    properties,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
}

const KICKOFF = itemOf('item-kickoff', 'Kickoff', { due: '2026-03-17', status: 'open' });

function containerOf(overrides: Partial<ContainerData> = {}): ContainerData {
  return aContainer({
    schema: SCHEMA,
    views: views([VIEW]),
    setProperties: vi.fn(() => Promise.resolve(null)),
    reload: vi.fn(() => Promise.resolve()),
    ...overrides,
  });
}

interface RenderOptions {
  readonly view?: View;
  readonly url?: string;
}

function renderCalendar(container: Partial<ContainerData> = {}, options: RenderOptions = {}) {
  const onOpen = vi.fn();
  const data = containerOf(container);

  renderAt(
    <CalendarView container={data} view={options.view ?? VIEW} onOpen={onOpen} />,
    options.url ?? '/',
  );

  return { onOpen, setProperties: data.setProperties };
}

beforeEach(() => {
  // Pinned to a Sunday in the middle of March 2026, so "which month opens" is a fact rather than a
  // property of the day the suite happens to run. Constructed from local parts, never from a
  // string: a parsed instant would be a different day here than on a CI box in UTC.
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date(2026, 2, 15, 12, 0, 0));
});

afterEach(() => {
  vi.useRealTimers();
});

function user() {
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
}

describe('the calendar view', () => {
  it('selects an event from its box without making that box draggable', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const data = containerOf({ children: [KICKOFF] });
    renderAt(<ContainerView container={data} view={VIEW} onOpen={vi.fn()} />);

    const checkbox = await screen.findByRole('checkbox', { name: 'Select Kickoff' });
    expect(checkbox.closest('[draggable]')).toBeNull();
    await user.click(checkbox);
    expect(screen.getByRole('toolbar', { name: 'Selected items' })).toHaveTextContent('1 selected');
  });

  it('collapses a busy day until its accessible overflow control is opened', async () => {
    const busy = Array.from({ length: 8 }, (_unused, index) =>
      itemOf(`busy-${String(index)}`, `Busy ${String(index + 1)}`, { due: '2026-03-17' }),
    );
    renderCalendar({ children: busy });
    const day = screen.getByRole('cell', { name: 'Tuesday 17 March 2026' });

    // Three to a day, so every row of the month is the same height until one is opened.
    expect(within(day).getAllByRole('listitem')).toHaveLength(3);
    await user().click(within(day).getByRole('button', { name: 'Show 5 more' }));
    expect(within(day).getAllByRole('listitem')).toHaveLength(8);
    expect(within(day).getByRole('button', { name: 'Show fewer' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it('opens the current date of a linked event and still lets the reader browse', async () => {
    const id = '77777777-7777-4777-8777-777777777777';
    renderCalendar(
      { children: [itemOf(id, 'Review', { due: '2026-06-20' })] },
      { url: '/?view=' + VIEW.id + '&event=' + id },
    );
    expect(screen.getByRole('heading', { name: 'June 2026' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Review' })).toBeVisible();
    await user().click(screen.getByRole('button', { name: 'Previous month' }));
    expect(screen.getByRole('heading', { name: 'May 2026' })).toBeVisible();
  });

  it('returns to a linked event after browsing and following the same link again', async () => {
    const id = '77777777-7777-4777-8777-777777777777';
    const url = '/?view=' + VIEW.id + '&event=' + id;
    const data = containerOf({ children: [itemOf(id, 'Review', { due: '2026-06-20' })] });
    renderAt(
      <>
        <Link to={url}>Open event</Link>
        <CalendarView container={data} view={VIEW} onOpen={vi.fn()} />
      </>,
      url,
    );
    const person = user();
    await person.click(screen.getByRole('button', { name: 'Previous month' }));
    expect(screen.getByRole('heading', { name: 'May 2026' })).toBeVisible();
    await person.click(screen.getByRole('link', { name: 'Open event' }));
    expect(screen.getByRole('heading', { name: 'June 2026' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Review' })).toBeVisible();
  });

  it('follows a linked row to its new month when the saved event moves', async () => {
    const id = '77777777-7777-4777-8777-777777777777';
    function MovingEvent() {
      const [due, setDue] = useState('2026-06-20');
      const data = containerOf({ children: [itemOf(id, 'Review', { due })] });
      return (
        <>
          <button
            type="button"
            onClick={() => {
              setDue('2026-09-10');
            }}
          >
            Reschedule event
          </button>
          <CalendarView container={data} view={VIEW} onOpen={vi.fn()} />
        </>
      );
    }
    renderAt(<MovingEvent />, '/?view=' + VIEW.id + '&event=' + id);
    expect(screen.getByRole('heading', { name: 'June 2026' })).toBeVisible();
    await user().click(screen.getByRole('button', { name: 'Reschedule event' }));
    expect(screen.getByRole('heading', { name: 'September 2026' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Review' })).toBeVisible();
  });

  it('stays on today for missing or out-of-view event links', () => {
    renderCalendar(
      { children: [KICKOFF] },
      { url: '/?view=' + VIEW.id + '&event=77777777-7777-4777-8777-777777777777' },
    );
    expect(screen.getByRole('heading', { name: 'March 2026' })).toBeVisible();
  });

  it('moves to the next month and back again', async () => {
    const person = user();
    renderCalendar({
      // Well into April: the March grid shows the first days of April in its last row, so an
      // item on the 2nd would already be on screen.
      children: [itemOf('item-review', 'Review', { due: '2026-04-20', status: 'open' })],
    });

    expect(screen.queryByRole('button', { name: 'Review' })).not.toBeInTheDocument();

    await person.click(screen.getByRole('button', { name: 'Next month' }));

    expect(screen.getByRole('heading', { name: 'April 2026' })).toBeVisible();
    const day = screen.getByRole('cell', { name: 'Monday 20 April 2026' });
    expect(within(day).getByRole('button', { name: 'Review' })).toBeVisible();

    await person.click(screen.getByRole('button', { name: 'Previous month' }));
    expect(screen.getByRole('heading', { name: 'March 2026' })).toBeVisible();
  });

  it('crosses a year boundary rather than stopping at December', async () => {
    // Opened on the boundary itself rather than walked to it: the calendar takes its opening month
    // from the clock, so naming December is both cheaper and clearer than ten clicks whose only
    // proof that they land on December is that somebody counted them correctly.
    vi.setSystemTime(new Date(2026, 11, 15, 12, 0, 0));

    const person = user();
    renderCalendar({ children: [KICKOFF] });

    // The step across the boundary is the behaviour under test, so it stays a real click.
    await person.click(screen.getByRole('button', { name: 'Next month' }));

    expect(screen.getByRole('heading', { name: 'January 2027' })).toBeVisible();
  });

  it('returns to the current month when today is asked for', async () => {
    const person = user();
    renderCalendar({ children: [KICKOFF] });

    await person.click(screen.getByRole('button', { name: 'Next month' }));
    await person.click(screen.getByRole('button', { name: 'Today' }));

    expect(screen.getByRole('heading', { name: 'March 2026' })).toBeVisible();
  });

  it('offers opening and rescheduling on a secondary click of an entry', async () => {
    const person = user();
    renderCalendar({ children: [KICKOFF] });

    fireEvent.contextMenu(screen.getByRole('button', { name: 'Kickoff' }), {
      clientX: 20,
      clientY: 20,
    });
    const menu = screen.getByRole('menu', { name: 'Kickoff actions' });
    expect(within(menu).getByRole('menuitem', { name: 'Open' })).toBeInTheDocument();
    await person.click(within(menu).getByRole('menuitem', { name: 'Reschedule…' }));

    expect(screen.getByRole('dialog', { name: 'Reschedule Kickoff' })).toBeInTheDocument();
  });

  it('reschedules an item from the keyboard, writing the day the person named', async () => {
    const person = user();
    const { setProperties } = renderCalendar({ children: [KICKOFF] });

    await person.click(screen.getByRole('button', { name: 'Reschedule Kickoff' }));

    const field = screen.getByLabelText('New date');
    await person.clear(field);
    await person.type(field, '2026-03-20');
    await person.click(screen.getByRole('button', { name: 'Move' }));

    expect(setProperties).toHaveBeenCalledWith('item-kickoff', { due: '2026-03-20' });
  });

  it('closes the reschedule dialog when the platform reports Escape, and writes nothing', async () => {
    const person = user();
    const { setProperties } = renderCalendar({ children: [KICKOFF] });

    await person.click(screen.getByRole('button', { name: 'Reschedule Kickoff' }));

    // Escape reaches a modal <dialog> as a cancellable `cancel` event; jsdom does not translate
    // the key itself, so the event is dispatched the way Dialog.test.tsx's own pressEscape does.
    const dialog = screen.getByRole('dialog', { name: 'Reschedule Kickoff' });
    fireEvent(dialog, new Event('cancel', { cancelable: true }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(setProperties).not.toHaveBeenCalled();
  });

  it('keeps the Escape press inside the dialog instead of letting outer layers see it', async () => {
    // ADR-0029's layering rule: the innermost open layer owns Escape. A window-level listener -
    // the sidebar drawer's - must never receive the same press that closed this dialog, or one
    // key would close two things at once.
    const person = user();
    renderCalendar({ children: [KICKOFF] });

    await person.click(screen.getByRole('button', { name: 'Reschedule Kickoff' }));

    const seenByWindow = vi.fn();
    window.addEventListener('keydown', seenByWindow);
    try {
      fireEvent.keyDown(screen.getByLabelText('New date'), { key: 'Escape' });
      expect(seenByWindow).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', seenByWindow);
    }
  });

  it('takes a date off an item from the keyboard, so the mouse has no gesture the keyboard lacks', async () => {
    const person = user();
    const { setProperties } = renderCalendar({ children: [KICKOFF] });

    await person.click(screen.getByRole('button', { name: 'Reschedule Kickoff' }));
    await person.click(screen.getByRole('button', { name: 'Remove date' }));

    expect(setProperties).toHaveBeenCalledWith('item-kickoff', { due: null });
  });

  it('refuses an incomplete date rather than sending it to be rejected', async () => {
    const person = user();
    const { setProperties } = renderCalendar({ children: [KICKOFF] });

    await person.click(screen.getByRole('button', { name: 'Reschedule Kickoff' }));

    // The field opens holding the item's current date, so the incomplete draft has to be made:
    // emptied, the way somebody who cleared the value and pressed Move would leave it.
    await person.clear(screen.getByLabelText('New date'));
    await person.click(screen.getByRole('button', { name: 'Move' }));

    expect(setProperties).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a date as year, month and day.');
  });

  it('surfaces a refused write instead of swallowing it, and keeps the calendar on screen', () => {
    renderCalendar({
      children: [KICKOFF],
      writeError: 'You do not have permission to change this item.',
    });

    expect(screen.getByRole('alert')).toHaveTextContent(
      'You do not have permission to change this item.',
    );
    expect(screen.getByRole('button', { name: 'Kickoff' })).toBeVisible();
  });

  it('says the filters hide everything, which is not the same as an empty folder', () => {
    renderCalendar({ children: [KICKOFF] }, { url: '/?f.status=blocked' });

    const panel = screen.getByRole('status');
    expect(panel).toHaveTextContent('No items match the current filters');
    expect(panel).not.toHaveTextContent('Nothing in here yet');
    expect(screen.getByRole('button', { name: 'Clear filters' })).toBeVisible();
  });

  it('explains that it cannot be drawn when its date property is gone from the schema', () => {
    renderCalendar({ children: [KICKOFF] }, { view: { ...VIEW, dateProperty: 'delivered' } });

    // Not an empty month: an empty calendar and a broken calendar look identical if you let them.
    expect(screen.getByRole('alert')).toHaveTextContent('that property is not in this item');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('explains that it cannot be drawn when its date property is not a date', () => {
    renderCalendar({ children: [KICKOFF] }, { view: { ...VIEW, dateProperty: 'status' } });

    expect(screen.getByRole('alert')).toHaveTextContent(
      'which is a select property rather than a date',
    );
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('explains that it cannot be drawn when the view names no date property at all', () => {
    renderCalendar({ children: [KICKOFF] }, { view: { ...VIEW, dateProperty: null } });

    expect(screen.getByRole('alert')).toHaveTextContent(
      'A calendar places items by a date property, and this view does not name one.',
    );
  });

  it('believes Core when it says the view can no longer be drawn', () => {
    renderCalendar({
      children: [KICKOFF],
      views: { views: [VIEW], unrenderable: [VIEW.id], default: 'document', hideDocument: false },
    });

    expect(screen.getByRole('alert')).toHaveTextContent('can no longer be drawn');
  });

  it('creates an item already dated to the day it was added on', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const create = vi.fn(() => Promise.resolve(null));

    renderAt(
      <CalendarView
        container={containerOf({ children: [KICKOFF], create })}
        view={VIEW}
        onOpen={vi.fn()}
      />,
    );

    const day = screen.getByRole('cell', { name: 'Friday 27 March 2026' });
    await user.click(within(day).getByRole('button', { name: /add an item on friday 27 march/i }));
    await user.type(
      screen.getByRole('textbox', { name: /add an item on friday 27 march/i }),
      'Retro{Enter}',
    );

    // The same write a drop onto that day makes. Written as text, never as an instant - the suite
    // runs ten hours west of UTC precisely so a date turned into a moment would land on the 26th.
    expect(create).toHaveBeenCalledWith('Retro', { due: '2026-03-27' });
  });
});

describe('the day cell create control by keyboard', () => {
  it('opens its naming field with the keyboard alone', async () => {
    renderCalendar({ children: [KICKOFF] });

    screen.getByRole('button', { name: 'Add an item on Tuesday 17 March 2026' }).focus();
    await user().keyboard('{Enter}');

    expect(
      screen.getByRole('textbox', { name: 'Add an item on Tuesday 17 March 2026' }),
    ).toHaveFocus();
  });
});

/**
 * Scheduling by dropping onto an hour, which is the gesture a week view exists for.
 *
 * These run against a `timestamp` property rather than the `date` the rest of the suite uses,
 * because an hour is a thing only a moment can carry. Still ten hours west of UTC: a slot writes a
 * wall clock in the reader's zone, so every assertion here is also an assertion that the offset was
 * derived rather than assumed.
 */
describe('dropping an unscheduled item onto an hour', () => {
  const TIMED_SCHEMA: EffectiveSchema = {
    properties: [
      { key: 'starts', label: 'Starts', type: 'timestamp', options: [], required: false },
    ],
    declared: [],
    inherit: true,
  };

  const WEEK: View = aView({
    id: 'view-week',
    name: 'This week',
    kind: 'calendar',
    columns: ['title'],
    dateProperty: 'starts',
    mode: 'week',
  });

  const LOOSE = itemOf('item-loose', 'Loose end', {});

  function renderWeek(children: readonly Item[]) {
    const onOpen = vi.fn();
    const data = aContainer({
      schema: TIMED_SCHEMA,
      views: views([WEEK]),
      setProperties: vi.fn(() => Promise.resolve(null)),
      reload: vi.fn(() => Promise.resolve()),
      children: [...children],
    });

    renderAt(<CalendarView container={data} view={WEEK} onOpen={onOpen} />, '/');

    return { setProperties: data.setProperties };
  }

  /**
   * The slot itself carries no role and no name, and deliberately: 168 named empty cells would be
   * 168 things a screen reader has to walk past to reach the grid's content. It is found through
   * the create control it holds, then up to the element the roving grid already marks as a cell -
   * an existing structural hook rather than ARIA invented for a test to query.
   */
  function slotAt(label: string): HTMLElement {
    const control = screen.getByRole('button', { name: label });
    const slot = control.closest('[data-roving-row]');

    expect(slot).toBeInstanceOf(HTMLElement);
    return slot as HTMLElement;
  }

  it('writes the hour the slot stands for, as a moment in the reader own zone', () => {
    const { setProperties } = renderWeek([LOOSE]);

    const dataTransfer = { effectAllowed: '', setData: vi.fn(), getData: vi.fn() };
    fireEvent.dragStart(screen.getByRole('button', { name: 'Loose end' }), { dataTransfer });
    fireEvent.drop(slotAt('Add an item at 09:00 on Thursday 12 March 2026'), { dataTransfer });

    expect(setProperties).toHaveBeenCalledWith('item-loose', {
      starts: '2026-03-12T09:00:00-10:00[Pacific/Honolulu]',
    });
  });

  it('leaves the unscheduled list alone when nothing is being dragged', () => {
    const { setProperties } = renderWeek([LOOSE]);

    fireEvent.drop(slotAt('Add an item at 09:00 on Thursday 12 March 2026'), {
      dataTransfer: { effectAllowed: '', setData: vi.fn(), getData: vi.fn() },
    });

    expect(setProperties).not.toHaveBeenCalled();
  });

  it('counts an item that has a time as scheduled, not as unscheduled', () => {
    renderWeek([
      itemOf('item-standup', 'Standup', { starts: '2026-03-12T09:00:00-10:00[Pacific/Honolulu]' }),
    ]);

    // The heading counts what is left. A timestamp read only as a plain date would fail to parse
    // and the item would be listed here as well as drawn on the grid - in two places at once,
    // which is the state a drop used to leave it in.
    expect(screen.getByRole('heading', { name: 'Unscheduled (0)' })).toBeVisible();
  });

  it('offers the keyboard a time of day, not only a date, when the calendar places by the hour', async () => {
    renderWeek([LOOSE]);

    await user().click(screen.getByRole('button', { name: 'Reschedule Loose end' }));

    expect(screen.getByLabelText('New date and time')).toHaveAttribute('type', 'datetime-local');
  });
});

/**
 * A calendar view whose `endDateProperty` is configured: the length between two properties, which
 * used to answer to nothing at all - no drag drew a shape with two ends, so none resized one, and
 * there was no keyboard path either. `RescheduleDialog` draws a second field for exactly this view
 * and nothing changes for one that never named an end.
 */
describe('an end-date property on a month-grain view', () => {
  const SPAN_SCHEMA: EffectiveSchema = {
    properties: [
      { key: 'due', label: 'Due', type: 'date', options: [], required: false },
      { key: 'ends', label: 'Ends', type: 'date', options: [], required: false },
    ],
    declared: [],
    inherit: true,
  };

  const SPAN_VIEW: View = aView({
    id: 'view-span',
    name: 'Sprints',
    kind: 'calendar',
    columns: ['title'],
    dateProperty: 'due',
    endDateProperty: 'ends',
  });

  const SPRINT = itemOf('item-sprint', 'Sprint', { due: '2026-03-17', ends: '2026-03-19' });

  function renderSpan(children: readonly Item[]) {
    const onOpen = vi.fn();
    const data = aContainer({
      schema: SPAN_SCHEMA,
      views: views([SPAN_VIEW]),
      setProperties: vi.fn(() => Promise.resolve(null)),
      reload: vi.fn(() => Promise.resolve()),
      children: [...children],
    });

    renderAt(<CalendarView container={data} view={SPAN_VIEW} onOpen={onOpen} />, '/');

    return { setProperties: data.setProperties };
  }

  /**
   * SPRINT now draws a card on every day it covers (see the multi-day test below), so a bare
   * `getByRole` for its title or its reschedule control matches three times over. Every one of
   * them reaches the same item and the same write, so these tests pin down the occurrence on the
   * start day - the one every pre-existing assertion here was already written against.
   */
  function startDayCard(name: string): HTMLElement {
    return within(screen.getByRole('cell', { name: 'Tuesday 17 March 2026' })).getByRole('button', {
      name,
    });
  }

  it('changes an item length by editing the end date alone, with no drag involved', async () => {
    const person = user();
    const { setProperties } = renderSpan([SPRINT]);

    await person.click(startDayCard('Reschedule Sprint'));

    const field = screen.getByLabelText('New end date');
    await person.clear(field);
    await person.type(field, '2026-03-21');
    await person.click(screen.getByRole('button', { name: 'Move' }));

    // One call, both properties: the start is unchanged and the end is the new draft, stored
    // together rather than as two writes that could land or be refused independently.
    expect(setProperties).toHaveBeenCalledWith('item-sprint', {
      due: '2026-03-17',
      ends: '2026-03-21',
    });
  });

  it('refuses an end before the start, inline, and writes nothing', async () => {
    const person = user();
    const { setProperties } = renderSpan([SPRINT]);

    await person.click(startDayCard('Reschedule Sprint'));

    const field = screen.getByLabelText('New end date');
    await person.clear(field);
    await person.type(field, '2026-03-10');
    await person.click(screen.getByRole('button', { name: 'Move' }));

    expect(setProperties).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('The end must be on or after the start.');
  });

  it('takes both the start and the end off together when a date is removed', async () => {
    const person = user();
    const { setProperties } = renderSpan([SPRINT]);

    await person.click(startDayCard('Reschedule Sprint'));
    await person.click(screen.getByRole('button', { name: 'Remove date' }));

    expect(setProperties).toHaveBeenCalledWith('item-sprint', { due: null, ends: null });
  });

  it('shifts the whole span, start and end together, when the start day is dragged', () => {
    // Dragging the card drawn on the start day (the 17th) to the 19th used to write only `due:
    // '2026-03-19'`, leaving `ends` at its own 19th - a start after its end, which collapsed the
    // three-day span to one. The whole span now moves by the same two days the pointer did.
    const { setProperties } = renderSpan([SPRINT]);

    const target = screen.getByRole('cell', { name: 'Thursday 19 March 2026' });
    const card = startDayCard('Sprint');

    const dataTransfer = { effectAllowed: '', setData: vi.fn(), getData: vi.fn() };
    fireEvent.dragStart(card, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });

    expect(setProperties).toHaveBeenCalledWith('item-sprint', {
      due: '2026-03-19',
      ends: '2026-03-21',
    });
  });

  it('shifts the whole span by the same amount when a middle day is dragged', () => {
    // The card drawn on the 18th - neither end of the span - dragged to the 20th: two days later,
    // so the start moves from the 17th to the 19th and the end from the 19th to the 21st, the span
    // keeping its three-day length throughout.
    const { setProperties } = renderSpan([SPRINT]);

    const middleCell = screen.getByRole('cell', { name: 'Wednesday 18 March 2026' });
    const card = within(middleCell).getByRole('button', { name: 'Sprint' });
    const target = screen.getByRole('cell', { name: 'Friday 20 March 2026' });

    const dataTransfer = { effectAllowed: '', setData: vi.fn(), getData: vi.fn() };
    fireEvent.dragStart(card, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });

    expect(setProperties).toHaveBeenCalledWith('item-sprint', {
      due: '2026-03-19',
      ends: '2026-03-21',
    });
  });

  it('writes only the start when the item has no end set, exactly as before', () => {
    // A view can name `endDateProperty` while a particular item never got one - the ordinary
    // single-day case, which must keep answering to the same single write.
    const { setProperties } = renderSpan([
      itemOf('item-open', 'Open-ended', { due: '2026-03-17' }),
    ]);

    const card = within(screen.getByRole('cell', { name: 'Tuesday 17 March 2026' })).getByRole(
      'button',
      { name: 'Open-ended' },
    );
    const target = screen.getByRole('cell', { name: 'Thursday 19 March 2026' });

    const dataTransfer = { effectAllowed: '', setData: vi.fn(), getData: vi.fn() };
    fireEvent.dragStart(card, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });

    expect(setProperties).toHaveBeenCalledWith('item-open', { due: '2026-03-19' });
  });
});

/** The same field, on a view that places by the hour rather than by the day. */
describe('an end-date property on a week-grain view', () => {
  const SPAN_SCHEMA: EffectiveSchema = {
    properties: [
      { key: 'starts', label: 'Starts', type: 'timestamp', options: [], required: false },
      { key: 'ends', label: 'Ends', type: 'timestamp', options: [], required: false },
    ],
    declared: [],
    inherit: true,
  };

  const SPAN_VIEW: View = aView({
    id: 'view-span-week',
    name: 'This week',
    kind: 'calendar',
    columns: ['title'],
    dateProperty: 'starts',
    endDateProperty: 'ends',
    mode: 'week',
  });

  // Thursday the 12th, in the same week the top-level clock opens on (a Sunday the 15th, whose week
  // runs Monday the 9th to Sunday the 15th) - a date outside that window would not be drawn at all.
  // `title` is repeated into the property bag because the hour grid's own card reads it there
  // (`readPropertyText`), unlike the month card, which reads the item's own `title` field.
  const STANDUP = itemOf('item-standup', 'Standup', {
    title: 'Standup',
    starts: '2026-03-12T09:00:00-10:00[Pacific/Honolulu]',
    ends: '2026-03-12T10:00:00-10:00[Pacific/Honolulu]',
  });

  function renderSpan(children: readonly Item[]) {
    const onOpen = vi.fn();
    const data = aContainer({
      schema: SPAN_SCHEMA,
      views: views([SPAN_VIEW]),
      setProperties: vi.fn(() => Promise.resolve(null)),
      reload: vi.fn(() => Promise.resolve()),
      children: [...children],
    });

    renderAt(<CalendarView container={data} view={SPAN_VIEW} onOpen={onOpen} />, '/');

    return { setProperties: data.setProperties };
  }

  it('moves both ends of a one-hour meeting on a month drop, and reopens them on the new date', async () => {
    const person = user();
    const view = { ...SPAN_VIEW, mode: 'month' };
    const starts = '2026-03-12T10:00:00-10:00[Pacific/Honolulu]';
    const ends = '2026-03-12T11:00:00-10:00[Pacific/Honolulu]';
    const original = { ...STANDUP, properties: { title: 'Standup', starts, ends } };
    const setProperties = vi.fn(() => Promise.resolve(null));
    const renderMeeting = (meeting: Item) => (
      <CalendarView
        container={aContainer({
          schema: SPAN_SCHEMA,
          views: views([view]),
          children: [meeting],
          setProperties,
        })}
        view={view}
        onOpen={vi.fn()}
      />
    );
    const first = renderAt(renderMeeting(original), '/');
    const dataTransfer = { effectAllowed: '', setData: vi.fn(), getData: vi.fn() };
    fireEvent.dragStart(screen.getByRole('button', { name: /^(?!Reschedule).*Standup/ }), {
      dataTransfer,
    });
    fireEvent.drop(screen.getByRole('cell', { name: 'Friday 13 March 2026' }), { dataTransfer });
    const moved = { starts: starts.replace('-12T', '-13T'), ends: ends.replace('-12T', '-13T') };
    expect(setProperties).toHaveBeenCalledWith(original.id, moved);
    first.unmount();
    renderAt(renderMeeting({ ...original, properties: { ...original.properties, ...moved } }), '/');
    await person.click(screen.getByRole('button', { name: /Reschedule Standup/ }));
    expect(screen.getByLabelText('New end date and time')).toHaveValue('2026-03-13T11:00');
  });

  it('reports the new end after resizing, and undoes only the end', async () => {
    const person = user();
    const setProperties = vi.fn(() => Promise.resolve(null));
    const data = aContainer({
      schema: SPAN_SCHEMA,
      views: views([SPAN_VIEW]),
      setProperties,
      children: [STANDUP],
    });
    renderAt(
      <UndoProvider>
        <CalendarView container={data} view={SPAN_VIEW} onOpen={vi.fn()} />
        <StatusLine />
      </UndoProvider>,
      '/',
    );
    const handle = screen.getByRole('button', { name: 'Reschedule Standup' }).nextElementSibling;
    if (!handle) throw new Error('Missing resize handle');
    const pointer = { pointerId: 8, pointerType: 'mouse', button: 0 };
    fireEvent.pointerDown(handle, { ...pointer, clientY: 10 * ROW_HEIGHT });
    fireEvent.pointerMove(window, { ...pointer, clientY: 11.5 * ROW_HEIGHT });
    fireEvent.pointerUp(window, pointer);
    expect(setProperties).toHaveBeenCalledWith(STANDUP.id, {
      ends: '2026-03-12T11:30:00-10:00[Pacific/Honolulu]',
    });
    expect(await screen.findByText(/Standup now ends .*11:30/)).toBeVisible();
    await person.click(screen.getByRole('button', { name: 'Undo' }));
    expect(setProperties).toHaveBeenLastCalledWith(STANDUP.id, { ends: STANDUP.properties.ends });
  });

  it('changes a timed item length by editing the end time alone, with no drag involved', async () => {
    const person = user();
    const { setProperties } = renderSpan([STANDUP]);

    await person.click(screen.getByRole('button', { name: 'Reschedule Standup' }));

    const field = screen.getByLabelText('New end date and time');
    await person.clear(field);
    await person.type(field, '2026-03-12T11:30');
    await person.click(screen.getByRole('button', { name: 'Move' }));

    expect(setProperties).toHaveBeenCalledWith('item-standup', {
      starts: '2026-03-12T09:00:00-10:00[Pacific/Honolulu]',
      ends: '2026-03-12T11:30:00-10:00[Pacific/Honolulu]',
    });
  });

  it('refuses an end before the start for a timed item, inline', async () => {
    const person = user();
    const { setProperties } = renderSpan([STANDUP]);

    await person.click(screen.getByRole('button', { name: 'Reschedule Standup' }));

    const field = screen.getByLabelText('New end date and time');
    await person.clear(field);
    await person.type(field, '2026-03-12T08:00');
    await person.click(screen.getByRole('button', { name: 'Move' }));

    expect(setProperties).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('The end must be after the start.');
  });
});

/**
 * A calendar without a pointer: an always-visible way to add something, whether the calendar draws
 * as a grid or - on a phone, its default - as the agenda.
 */
describe('adding an item without a hover or a drag', () => {
  it('offers a way to add an item from the toolbar, regardless of the width on screen', async () => {
    const person = user();
    const create = vi.fn(() => Promise.resolve(null));
    renderCalendar({ children: [KICKOFF], create });

    await person.click(screen.getByRole('button', { name: 'Add to today' }));
    await person.type(screen.getByRole('textbox', { name: 'Add to today' }), 'Toolbar pick{Enter}');

    // Named for the day it adds to, and dated to it: one tap and a name, on every width.
    expect(create).toHaveBeenCalledWith('Toolbar pick', { due: '2026-03-15' });
  });

  describe('the agenda, which is what a phone opens on', () => {
    beforeEach(() => {
      stubViewport(false);
    });

    it('formats a day heading the way the rest of the calendar formats a date, not as raw stored text', () => {
      renderCalendar({ children: [KICKOFF] });

      expect(screen.queryByText('2026-03-17')).not.toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Tue 17 Mar', level: 3 })).toBeVisible();
    });

    it('drops the picked day when the grain changes', async () => {
      const person = user();
      renderCalendar({ children: [KICKOFF] });

      await person.click(screen.getByRole('button', { name: 'Monday 16 March 2026' }));
      expect(screen.getByRole('heading', { name: 'Mon 16 Mar', level: 3 })).toBeVisible();
      await person.click(screen.getByRole('button', { name: 'Week' }));
      await person.click(screen.getByRole('button', { name: 'Month' }));

      expect(screen.getByRole('heading', { name: 'Tue 17 Mar', level: 3 })).toBeVisible();
    });

    it('shows only the chosen day below the strip, empty or not, and goes back on a second tap', async () => {
      const person = user();
      renderCalendar({ children: [KICKOFF] });

      await person.click(screen.getByRole('button', { name: 'Monday 16 March 2026' }));

      expect(screen.getByRole('heading', { name: 'Mon 16 Mar', level: 3 })).toBeVisible();
      expect(screen.getByText('Nothing on this day.')).toBeVisible();
      expect(screen.queryByRole('heading', { name: 'Tue 17 Mar' })).not.toBeInTheDocument();

      await person.click(screen.getByRole('button', { name: 'Monday 16 March 2026' }));

      expect(screen.getByRole('heading', { name: 'Tue 17 Mar', level: 3 })).toBeVisible();
    });
  });
});

describe('moving an item to another day', () => {
  const MOMENT_SCHEMA: EffectiveSchema = {
    properties: [
      { key: 'starts', label: 'Starts', type: 'timestamp', options: [], required: false },
    ],
    declared: [],
    inherit: true,
  };
  const MOMENT_VIEW: View = aView({
    id: 'view-moments',
    name: 'Moments',
    kind: 'calendar',
    columns: ['title'],
    dateProperty: 'starts',
  });
  const DENTIST = itemOf('item-dentist', 'Dentist', {
    starts: '2026-03-17T14:00:00-10:00[Pacific/Honolulu]',
  });

  function renderMoments() {
    const data = aContainer({
      schema: MOMENT_SCHEMA,
      views: views([MOMENT_VIEW]),
      setProperties: vi.fn(() => Promise.resolve(null)),
      reload: vi.fn(() => Promise.resolve()),
      children: [DENTIST],
    });
    renderAt(
      <UndoProvider>
        <CalendarView container={data} view={MOMENT_VIEW} onOpen={vi.fn()} />
      </UndoProvider>,
      '/',
    );
    return data.setProperties;
  }

  it('keeps the time of day when a card is dropped on another day', () => {
    const setProperties = renderMoments();

    const dataTransfer = { effectAllowed: '', setData: vi.fn(), getData: vi.fn() };
    fireEvent.dragStart(screen.getByRole('button', { name: /^(?!Reschedule).*Dentist/ }), {
      dataTransfer,
    });
    fireEvent.drop(screen.getByRole('cell', { name: 'Friday 27 March 2026' }), { dataTransfer });

    expect(setProperties).toHaveBeenCalledWith('item-dentist', {
      starts: '2026-03-27T14:00:00-10:00[Pacific/Honolulu]',
    });
  });

  it('moves with a quick date and takes it back with Ctrl+Z, writing only what it changed', async () => {
    const person = user();
    const setProperties = renderMoments();

    await person.click(screen.getByRole('button', { name: /Reschedule Dentist/ }));
    await person.click(screen.getByRole('button', { name: 'Day later' }));
    expect(setProperties).toHaveBeenLastCalledWith('item-dentist', {
      starts: '2026-03-18T14:00:00-10:00[Pacific/Honolulu]',
    });

    await person.keyboard('{Control>}z{/Control}');
    expect(setProperties).toHaveBeenLastCalledWith('item-dentist', {
      starts: '2026-03-17T14:00:00-10:00[Pacific/Honolulu]',
    });
  });

  it('carries an item to a tapped day after Pick on calendar, and Cancel leaves it alone', async () => {
    const person = user();
    const setProperties = renderMoments();

    await person.click(screen.getByRole('button', { name: /Reschedule Dentist/ }));
    await person.click(screen.getByRole('button', { name: 'Pick on calendar' }));
    expect(screen.getByRole('status')).toHaveTextContent('Moving Dentist');
    await person.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(setProperties).not.toHaveBeenCalled();

    await person.click(screen.getByRole('button', { name: /Reschedule Dentist/ }));
    await person.click(screen.getByRole('button', { name: 'Pick on calendar' }));
    await person.click(screen.getByRole('cell', { name: 'Friday 27 March 2026' }));
    expect(setProperties).toHaveBeenCalledWith('item-dentist', {
      starts: '2026-03-27T14:00:00-10:00[Pacific/Honolulu]',
    });
  });
});

describe('colouring items by a select property', () => {
  const BLOCKED = itemOf('item-blocked', 'Blocked work', { due: '2026-03-17', status: 'blocked' });
  const STORED = 'nix.view.calendar-colour:view-schedule';

  beforeEach(() => {
    localStorage.removeItem(STORED);
  });

  it('colours by status at first, and keeps another choice on this device', async () => {
    renderCalendar({ children: [KICKOFF, BLOCKED] });
    const chip = screen.getByRole('button', { name: 'Kickoff' }).closest('[draggable]');

    expect(chip).toHaveClass('border-l-series-1', 'bg-series-1/15');
    expect(screen.getByRole('button', { name: 'Blocked work' }).closest('[draggable]')).toHaveClass(
      'border-l-series-2',
    );

    await user().selectOptions(screen.getByLabelText('Colour by'), 'Nothing');

    expect(chip).not.toHaveClass('border-l-series-1');
    expect(screen.queryByRole('button', { name: 'open, 1 item' })).not.toBeInTheDocument();
    expect(localStorage.getItem(STORED)).toBe('');
  });

  it('counts each kind and hides or shows one with a tap', async () => {
    const person = user();
    renderCalendar({ children: [KICKOFF, BLOCKED] });
    await person.selectOptions(screen.getByLabelText('Colour by'), 'status');

    const open = screen.getByRole('button', { name: 'open, 1 item' });
    expect(screen.getByRole('button', { name: 'blocked, 1 item' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await person.click(open);
    expect(open).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('button', { name: 'Kickoff' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Blocked work' })).toBeVisible();

    await person.click(open);
    expect(screen.getByRole('button', { name: 'Kickoff' })).toBeVisible();
  });
});

describe('jumping to a date from the heading', () => {
  function headingButton(): HTMLElement {
    return within(screen.getByRole('heading', { level: 2 })).getByRole('button');
  }

  it('opens a month with a dot on busy days and jumps to the day tapped', async () => {
    const person = user();
    renderCalendar({ children: [KICKOFF] });

    await person.click(headingButton());
    expect(
      screen.getByRole('button', { name: 'Tuesday 17 March 2026, has items' }),
    ).toBeInTheDocument();

    const picker = screen.getByRole('dialog', { name: 'Jump to a date' });
    await person.click(within(picker).getByRole('button', { name: 'Show next month' }));
    await person.click(within(picker).getByRole('button', { name: 'Wednesday 1 April 2026' }));

    expect(screen.queryByRole('dialog', { name: 'Jump to a date' })).not.toBeInTheDocument();
    expect(headingButton()).toHaveTextContent('April 2026');
  });

  it('closes on Escape and hands focus back to the heading', async () => {
    const person = user();
    renderCalendar({ children: [KICKOFF] });

    await person.click(headingButton());
    expect(screen.getByRole('dialog', { name: 'Jump to a date' })).toBeInTheDocument();
    await person.keyboard('{Escape}');

    expect(screen.queryByRole('dialog', { name: 'Jump to a date' })).not.toBeInTheDocument();
    expect(headingButton()).toHaveFocus();
  });
});
