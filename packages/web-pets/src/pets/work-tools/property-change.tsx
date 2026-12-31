import { items, structure, type NixClient } from '@nix/api-client';
import type { WorkspaceToolArgs } from '@nix/companion/tool-args';
import type { ReactElement } from 'react';
import { afterWrite } from '../approval/prepare-write';
import { fieldLabel } from '../approval/value-fields';
import { UndoChange } from './undo-change';

type Properties = Readonly<Record<string, unknown>>;

/** The plain fields a finished `set_properties` wrote, or undefined when it carries more than that. */
export function writtenProperties(args: WorkspaceToolArgs): Properties | undefined {
  try {
    const value: unknown = JSON.parse(args.propertiesJson);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
    const keys = Object.keys(value);
    return keys.length > 0 && !keys.some((key) => key.startsWith('$'))
      ? (value as Properties)
      : undefined;
  } catch {
    return undefined;
  }
}

function shortValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'empty';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  const text = Array.isArray(value)
    ? value.map(shortValue).join(', ')
    : typeof value === 'string'
      ? value
      : typeof value === 'number'
        ? String(value)
        : 'new details';
  return text.length > 40 ? `${text.slice(0, 39).trimEnd()}…` : text;
}

const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** "Beta outreach: Status To do → In progress". Without the earlier values (the chat was reopened
 * since) it says only what was set, never a guess at what was there. */
export function propertyChangeSentence(
  title: string,
  written: Properties,
  previous: Properties | undefined,
): string {
  const parts = Object.entries(written).map(([key, value]) =>
    previous === undefined
      ? `${fieldLabel(key)} set to ${shortValue(value)}`
      : same(value, previous[key])
        ? `${fieldLabel(key)} already ${shortValue(value)}`
        : `${fieldLabel(key)} ${shortValue(previous[key])} → ${shortValue(value)}`,
  );
  const more = parts.length - 2;
  return `${title}: ${parts.slice(0, 2).join(', ')}${more > 0 ? `, and ${String(more)} more` : ''}`;
}

/** Puts back only the fields this change wrote, and only while they still hold what it wrote. */
export function UndoProperties({
  client,
  workspaceId,
  args,
  title,
  written,
  previous,
}: {
  readonly client: NixClient;
  readonly workspaceId: string;
  readonly args: WorkspaceToolArgs;
  readonly title: string;
  readonly written: Properties;
  readonly previous: Properties;
}): ReactElement | null {
  const changed = Object.keys(written).filter((key) => !same(written[key], previous[key]));
  if (changed.length === 0) return null;
  async function undo(): Promise<void> {
    const item = await client.query(items.itemById(args.itemId), { forceRefresh: true });
    if (!changed.every((key) => same(item.properties[key], written[key])))
      throw new Error('Edited since.');
    await client.execute(
      structure.setItemProperties(
        args.itemId,
        Object.fromEntries(changed.map((key) => [key, previous[key] ?? null])),
      ),
    );
    afterWrite(client, workspaceId, args, {
      text: '',
      readOnly: false,
      touchedParents: [item.parentId],
      lockedContent: false,
    });
  }
  return (
    <UndoChange
      what={propertyChangeSentence(title, written, previous)}
      doneLabel="Undone"
      failure="Not undone. It may have been edited since; open the item to change it."
      undo={undo}
    />
  );
}
