import { useHiddenItems } from '@nix/web-collections/items/use-hidden-items';
import { publishNotice } from '@nix/web-foundation/lib/notices';
import { useItemDialog } from '@nix/web-foundation/lib/item-dialog-context';
import { Button, Segmented, Text, UndoRefusal, useUndo } from '@nix/ui';
import { useState, type ReactElement, type ReactNode } from 'react';
import { useNavigate, useOutletContext, useSearchParams } from 'react-router';

import { AllWorkspacesCalendar } from '../calendar/all-workspaces-calendar';
import { anchorOf, anchorText, grainOf, windowFor } from '../calendar/calendar-window';
import { CollatedCalendar } from '../calendar/collated-calendar';
import {
  filterByNotes,
  isDailyNote,
  noteOptions,
  notesParam,
  parseNotes,
  unplaceableEntryCount,
} from '../calendar/collated-entries';
import { NoteFilter } from '../calendar/note-filter';
import { useWorkspaceCalendar } from '../calendar/use-workspace-calendar';
import {
  ErrorPanel,
  LoadingPanel,
  PartialNotice,
} from '@nix/web-foundation/components/states/status-panels';
import { paneScroller } from '@nix/web-foundation/layout/regions';
import { useOpenItem } from '../tabs/use-open-item';
import { structure as coreStructure, type CalendarEntry } from '@nix/api-client';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { readerZone, writeTimestampValue } from '@nix/web-collections/core/timestamps';
import { shiftedEnd } from '../calendar/reschedule';
import { dayFromText, dayLabel, type CalendarDay } from '@nix/web-collections/core/calendar-dates';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { useDocumentTitle } from '@nix/web-foundation/lib/use-document-title';
import type { ShellContext } from '../shell/shell-context';

/**
 * The calendar destination: every calendar in the workspace, drawn as one.
 *
 * A date set in one container used to be invisible from every other. This collates them, so a date
 * is a date wherever it was set - which is only true because the server resolves each container's
 * own date property rather than the client guessing one for the workspace.
 *
 * **Three things it admits to, and none of them are decoration.** The entry ceiling, because a
 * truncated list looks short and announces itself while a truncated calendar looks like a calendar.
 * Containers that offer a calendar and name no property, because a reader who cannot tell "nothing
 * is scheduled" from "that one could not be read" will believe the first. And entries whose stored
 * value this build cannot place, counted rather than dropped.
 *
 * Opening an item goes through the same `useOpenItem` the tree and the palette use, so an item
 * opened from here lands in the pane a reader expects. The calendar does not own a second idea of
 * what is open.
 */

/**
 * The destination's frame: its heading, and whatever state it is in.
 *
 * The heading is outside the state fork on purpose. It answers "where am I", which is true while
 * the calendar is loading, true when it failed, and true when the workspace has nothing scheduled -
 * and a destination that only names itself once it has data leaves a reader on an untitled page in
 * exactly the moments they most need to know where they landed.
 */
function CalendarFrame({ children }: { readonly children: ReactNode }): ReactElement {
  const [params, setParams] = useSearchParams();
  const scope = params.get('scope') === 'all' ? 'all' : 'this';
  return (
    <div className={`${paneScroller} flex min-w-0 flex-col gap-3 p-3 sm:p-4`}>
      <header className="flex flex-wrap items-center gap-2">
        <Text variant="h4" as="h1" className="mr-auto">
          Calendar
        </Text>
        <Segmented
          label="Calendar scope"
          value={scope}
          options={[
            { value: 'this', label: 'This workspace' },
            { value: 'all', label: 'All my workspaces' },
          ]}
          onChange={(next) => {
            const updated = new URLSearchParams(params);
            if (next === 'all') updated.set('scope', 'all');
            else updated.delete('scope');
            setParams(updated, { replace: true });
          }}
        />
      </header>
      {scope === 'all' ? <AllWorkspacesCalendar /> : children}
    </div>
  );
}

/** Today, read once per mount rather than per render. */
function todayHere(): CalendarDay {
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth(), day: now.getDate() };
}

export function CalendarPage(): ReactElement {
  const [params] = useSearchParams();
  // The workspace calendar's own read and hooks stay unmounted while the all-workspaces mode shows.
  if (params.get('scope') === 'all') {
    return <CalendarFrame>{null}</CalendarFrame>;
  }
  return <WorkspaceCalendar />;
}

function WorkspaceCalendar(): ReactElement {
  const client = useApiClient();
  const { tree } = useOutletContext<ShellContext>();
  const visibility = useHiddenItems();
  const { workspaceId, workspace } = useWorkspace();
  useDocumentTitle('Calendar', workspace.name);
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { openPreview } = useOpenItem();
  const openDialog = useItemDialog();

  // Read once and held, so a page left open overnight does not silently change what "today" means
  // underneath a reader who is looking at last month.
  const [today] = useState(todayHere);

  const grain = grainOf(params.get('grain'));
  const anchor = anchorOf(params.get('on'), today);
  const window = windowFor(grain, anchor);

  const {
    status,
    calendar,
    knownDestinations,
    error,
    reload,
    write: writeEntry,
    addEndTimes,
    create,
    remove,
    complete,
  } = useWorkspaceCalendar(window.from, window.to);

  const undo = useUndo();

  /**
   * Writes an entry's own properties and offers to put them back. The previous values are read off
   * the entry as it is now, and the undo re-issues only those keys, so later edits survive it.
   */
  const moveEntry = (entry: CalendarEntry, values: Record<string, string | null>): void => {
    const before: Record<string, string | null> = {};
    for (const key of Object.keys(values)) {
      before[key] =
        key === entry.dateProperty
          ? entry.value
          : key === entry.endProperty
            ? entry.endValue
            : null;
    }
    const start = values[entry.dateProperty];
    const target = start === undefined || start === null ? null : dayFromText(start.slice(0, 10));
    const title = entry.title ?? 'Untitled';
    const label =
      target === null ? `Changed length of ${title}` : `Moved ${title} to ${dayLabel(target)}`;
    void writeEntry(entry.itemId, values).then((ok) => {
      if (ok) {
        undo.push(label, async () => {
          if (!(await writeEntry(entry.itemId, before))) {
            throw new UndoRefusal(`Could not restore the time for ${title}.`);
          }
        });
      } else {
        publishNotice({
          key: `calendar-move:${entry.itemId}`,
          message: `Could not reschedule ${title}.`,
        });
      }
    });
  };

  async function changeTime(
    entry: CalendarEntry,
    value: string,
    draftEnd?: string | null,
  ): Promise<void> {
    const timed = value.includes('T');
    try {
      const schema = await client.query(coreStructure.effectiveSchema(entry.itemId));
      const start = schema.properties.find((field) => field.key === entry.dateProperty);
      if (start?.type !== 'datetime') {
        publishNotice({
          key: `calendar-move:${entry.itemId}`,
          message: timed
            ? 'This entry uses a date-only field. Move it in the All day row.'
            : 'This entry uses a time-only field. Choose an hour slot.',
        });
        return;
      }
      const values: Record<string, string | null> = { [entry.dateProperty]: value };
      if (entry.endProperty !== null) {
        const field = schema.properties.find((property) => property.key === entry.endProperty);
        const end = draftEnd === undefined ? shiftedEnd(entry, value, readerZone()) : draftEnd;
        if (
          end !== null &&
          timed &&
          !end.includes('T') &&
          (field?.type === 'datetime' || field?.type === 'timestamp')
        ) {
          values[entry.endProperty] = writeTimestampValue(
            `${end}T${value.slice(11, 19)}`,
            readerZone(),
          );
        } else if (
          end !== null &&
          end.includes('T') &&
          field?.type !== 'datetime' &&
          field?.type !== 'timestamp'
        ) {
          values[entry.endProperty] = end.slice(0, 10);
        } else {
          values[entry.endProperty] = end;
        }
      }
      moveEntry(entry, values);
    } catch {
      publishNotice({
        key: `calendar-move:${entry.itemId}`,
        message: 'The calendar field could not be loaded.',
      });
    }
  }

  // Both replace rather than push: moving through a calendar is not a navigation, and a reader who
  // stepped through six weeks should not have to press Back six times to leave.
  const write = (next: { grain?: string; on?: string; notes?: string }): void => {
    const updated = new URLSearchParams(params);
    if (next.grain !== undefined) {
      updated.set('grain', next.grain);
    }
    if (next.on !== undefined) {
      updated.set('on', next.on);
    }
    if (next.notes !== undefined) {
      // Removed rather than set empty, so "every note" is spelled as absence. Two spellings of one
      // state would leave a later reader unable to tell "never filtered" from "filtered to all".
      if (next.notes.length === 0) {
        updated.delete('notes');
      } else {
        updated.set('notes', next.notes);
      }
    }
    setParams(updated, { replace: true });
  };

  if (status === 'loading') {
    return (
      <CalendarFrame>
        <LoadingPanel label="the workspace calendar" />
      </CalendarFrame>
    );
  }

  if (status === 'error' || calendar === null) {
    return (
      <CalendarFrame>
        <ErrorPanel
          title="The calendar could not be loaded"
          detail={error ?? 'Something went wrong reading this workspace.'}
          action={
            <Button
              onClick={() => {
                void reload();
              }}
            >
              Try again
            </Button>
          }
        />
      </CalendarFrame>
    );
  }

  const notes = parseNotes(params.get('notes'));
  // Daily notes are left off while the workspace has them switched off, whatever the read sent:
  // their chips open the day's note, which such a workspace no longer offers.
  const listed = workspace.canUseDailyNotes
    ? calendar.entries
    : calendar.entries.filter((entry) => !isDailyNote(entry));
  const visible = listed.filter((entry) => !visibility.hiddenSet.has(entry.itemId));
  const unplaceable = calendar.unplaceable.filter(
    (row) => !visibility.hiddenSet.has(row.itemId ?? row.containerId),
  );
  const unplaceableEntries = unplaceableEntryCount({ ...calendar, entries: visible });
  const unplaceableNotices = describeUnplaceable(unplaceable);
  const options = noteOptions(visible);
  const shown = filterByNotes(visible, notes);
  const fallback = new Map(knownDestinations.map((note) => [note.id, note]));
  for (const item of tree.items) {
    if (item.defaultViewKind === 'calendar' && !item.noChildren)
      fallback.set(item.id, { id: item.id, title: item.title || 'Untitled' });
  }

  return (
    <CalendarFrame>
      {calendar.entriesTruncated && (
        <PartialNotice
          pending={`Showing the first ${String(calendar.entryLimit)} items in this range. Some dated items are not drawn.`}
        />
      )}

      {unplaceableNotices.map((notice) => (
        <PartialNotice key={notice.reason} pending={notice.text} />
      ))}

      {unplaceableEntries > 0 && (
        <PartialNotice
          pending={`${String(unplaceableEntries)} ${unplaceableEntries === 1 ? 'item carries a date' : 'items carry dates'} this version cannot read, so ${unplaceableEntries === 1 ? 'it is' : 'they are'} not drawn.`}
        />
      )}

      {visible.length < listed.length || unplaceable.length < calendar.unplaceable.length ? (
        <Text role="status" variant="caption" tone="muted">
          Hidden items excluded
        </Text>
      ) : null}
      {options.length === 0 && notes.size === 0 ? null : (
        <NoteFilter
          options={options}
          selected={notes}
          onChange={(next) => {
            write({ notes: notesParam(next) });
          }}
        />
      )}

      <CollatedCalendar
        entries={shown}
        onCreateCalendar={() => void navigate(`/w/${workspaceId}/new/calendar`)}
        fallbackDestinations={[...fallback.values()].filter(
          (note) => !visibility.hiddenSet.has(note.id) && (notes.size === 0 || notes.has(note.id)),
        )}
        grain={grain}
        onGrain={(next) => {
          write({ grain: next });
        }}
        anchor={anchor}
        onAnchor={(next) => {
          write({ on: anchorText(next) });
        }}
        today={today}
        onOpen={(id, entry) => {
          if (openDialog === null) openPreview(id);
          else if (entry === undefined || isDailyNote(entry)) openDialog(id);
          else
            openDialog(id, {
              kind: 'event',
              startKey: entry.dateProperty,
              endKey: entry.endProperty,
              ...(entry.generated
                ? { occurrence: { start: entry.value, end: entry.endValue } }
                : {}),
            });
        }}
        onReschedule={(entry, value) => {
          moveEntry(entry, { [entry.dateProperty]: value });
        }}
        onWrite={moveEntry}
        onChangeTime={(entry, value, end) => {
          void changeTime(entry, value, end);
        }}
        onAddEndTimes={(entry) => {
          void addEndTimes(entry.containerId).then((refusal) => {
            publishNotice({
              key: `calendar-end:${entry.containerId}`,
              message:
                refusal ??
                `"${entry.containerTitle ?? 'Untitled'}" now has end times. Drag the foot of one of its items, or use Reschedule, to set how long it runs.`,
            });
          });
        }}
        onCreate={(containerId, title, day, end) =>
          create(
            containerId,
            title,
            day,
            (itemId) => {
              const when = dayFromText(day.slice(0, 10));
              undo.push(
                `Added ${title}${when === null ? '' : ` on ${dayLabel(when)}`}`,
                async () => {
                  if (!(await remove(itemId))) throw new UndoRefusal(`Could not remove ${title}.`);
                },
              );
            },
            end,
          )
        }
        onComplete={(entry, occurredOn) => {
          void complete(entry.itemId, occurredOn);
        }}
      />
    </CalendarFrame>
  );
}

/**
 * What the calendar could not draw, said one reason at a time.
 *
 * Four reasons reach this list and they are not the same fact: a container that never named a date
 * property is a setup somebody has to finish, while a repeating item that cannot be placed is a
 * different problem with a different fix. Collapsing them into one sentence - which this page did
 * while only the first reason existed - would tell three quarters of readers something untrue about
 * their own workspace.
 */
function describeUnplaceable(
  rows: readonly {
    readonly containerTitle: string | null;
    readonly itemTitle?: string | null;
    readonly reason: string;
  }[],
): readonly { readonly reason: string; readonly text: string }[] {
  const byReason = new Map<string, string[]>();
  for (const row of rows) {
    const named = row.itemTitle ?? row.containerTitle ?? 'Untitled';
    byReason.set(row.reason, [...(byReason.get(row.reason) ?? []), named]);
  }

  return [...byReason.entries()].map(([reason, names]) => ({
    reason,
    text: `${names.join(', ')} ${sentenceFor(reason, names.length === 1)}`,
  }));
}

/** The sentence for one reason, in the number the list needs. */
function sentenceFor(reason: string, singular: boolean): string {
  switch (reason) {
    case 'calendar_not_by_due_date':
      return singular
        ? 'repeats, but this calendar places by another property, so its occurrences are not drawn.'
        : 'repeat, but this calendar places by another property, so their occurrences are not drawn.';
    case 'no_due_date':
      return singular
        ? 'repeats but has no due date to repeat from, so nothing is drawn for it.'
        : 'repeat but have no due date to repeat from, so nothing is drawn for them.';
    case 'unreadable_rule':
      return singular
        ? 'carries a repeating rule this version cannot read, so it is not drawn.'
        : 'carry repeating rules this version cannot read, so they are not drawn.';
    default:
      return singular
        ? 'offers a calendar but names no date property, so nothing from it is drawn.'
        : 'offer calendars but name no date property, so nothing from them is drawn.';
  }
}
