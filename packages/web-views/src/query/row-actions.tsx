import { isNixApiError, structure as coreStructure } from '@nix/api-client';
import { Button, Checkbox, Icon, Input, Menu, Text, useUndo } from '@nix/ui';
import { CalendarClock } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { addDays, dayFromText, dayText } from '@nix/web-collections/core/calendar-dates';
import type { PropertyDefinition, PropertyValue } from '@nix/web-collections/core/container-model';
import { readerToday } from '@nix/web-collections/core/timestamps';

interface RowTarget {
  readonly itemId: string;
  readonly title: string;
  readonly properties: Readonly<Record<string, unknown>>;
  readonly onSaved: () => void;
}

/**
 * One write to a row's own item, with an Undo that says the row may have left the list. The caller
 * re-runs the query through `onSaved`, because the change can take the row out of it.
 */
function useRowWrite(target: RowTarget, property: PropertyDefinition) {
  const { itemId, title, properties, onSaved } = target;
  const client = useApiClient();
  const undo = useUndo();
  const [refusal, setRefusal] = useState<string | null>(null);

  async function write(value: PropertyValue, what: string): Promise<void> {
    setRefusal(null);
    const previous = properties[property.key] as PropertyValue;
    try {
      await client.execute(coreStructure.setItemProperties(itemId, { [property.key]: value }));
      onSaved();
      undo.push(`${what} ${title || 'Untitled'}; it may no longer match this list`, async () => {
        await client.execute(coreStructure.setItemProperties(itemId, { [property.key]: previous }));
        onSaved();
      });
    } catch (reason) {
      setRefusal(
        isNixApiError(reason)
          ? (reason.detail ?? 'That change could not be saved.')
          : 'That change could not be sent. Check the connection and try again.',
      );
    }
  }
  return { write, refusal };
}

/** The one done control of a row: ticks the row's own completion property. */
export function DoneTick(props: RowTarget & { readonly property: PropertyDefinition }): ReactNode {
  const { property, ...target } = props;
  const { write, refusal } = useRowWrite(target, property);
  const done = target.properties[property.key] === true;
  return (
    <>
      <Checkbox
        aria-label={`Mark ${target.title || 'Untitled'} done`}
        checked={done}
        onChange={(event) => {
          void write(
            event.target.checked,
            event.target.checked ? 'Marked done' : 'Marked not done',
          );
        }}
      />
      {refusal === null ? null : (
        <Text variant="note" as="span" role="alert">
          {refusal}
        </Text>
      )}
    </>
  );
}

/** Today, Tomorrow, Next week or a picked date for a row that has a due date field. */
export function RescheduleMenu(
  props: RowTarget & { readonly property: PropertyDefinition },
): ReactNode {
  const { property, ...target } = props;
  const { write, refusal } = useRowWrite(target, property);
  const [picking, setPicking] = useState(false);
  const label = `Reschedule ${target.title || 'Untitled'}`;

  function set(offset: number): void {
    const today = readerToday();
    const base = dayFromText(today);
    if (base !== null) void write(dayText(addDays(base, offset)), 'Rescheduled');
  }

  return (
    <div className="flex shrink-0 items-center gap-1">
      {picking ? (
        <Input
          type="date"
          aria-label={`Due date for ${target.title || 'Untitled'}`}
          ref={(node) => {
            node?.focus();
          }}
          onChange={(event) => {
            if (event.target.value === '') return;
            setPicking(false);
            void write(event.target.value, 'Rescheduled');
          }}
          onBlur={() => {
            setPicking(false);
          }}
        />
      ) : null}
      <Menu
        label={label}
        items={[
          {
            kind: 'action',
            label: 'Today',
            onSelect: () => {
              set(0);
            },
          },
          {
            kind: 'action',
            label: 'Tomorrow',
            onSelect: () => {
              set(1);
            },
          },
          {
            kind: 'action',
            label: 'Next week',
            onSelect: () => {
              set(7);
            },
          },
          {
            kind: 'action',
            label: 'Pick a date…',
            onSelect: () => {
              setPicking(true);
            },
          },
        ]}
      >
        {(trigger) => (
          <Button {...trigger} variant="subtle" aria-label={label}>
            <Icon icon={CalendarClock} size="sm" />
          </Button>
        )}
      </Menu>
      {refusal === null ? null : (
        <Text variant="note" as="span" role="alert">
          {refusal}
        </Text>
      )}
    </div>
  );
}
