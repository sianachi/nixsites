import type { NixClient } from '@nix/api-client';
import { workspaceToolSchema } from '@nix/companion/tool-args';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { UndoProperties, propertyChangeSentence } from '../../../pets/work-tools/property-change';

const itemId = '33333333-3333-4333-8333-333333333333';
const workspaceId = '11111111-1111-4111-8111-111111111111';

it('says what changed, and never guesses a value it did not see', () => {
  const written = { status: 'Doing', owner: 'Sam', due: null, done: true };
  expect(propertyChangeSentence('Outreach', { status: 'Doing' }, { status: 'To do' })).toBe(
    'Outreach: Status To do → Doing',
  );
  expect(propertyChangeSentence('Outreach', { status: 'Doing' }, undefined)).toBe(
    'Outreach: Status set to Doing',
  );
  expect(propertyChangeSentence('Outreach', { status: 'Doing' }, { status: 'Doing' })).toBe(
    'Outreach: Status already Doing',
  );
  expect(propertyChangeSentence('Outreach', written, { status: 'To do' })).toBe(
    'Outreach: Status To do → Doing, Owner empty → Sam, and 2 more',
  );
});

function show(current: Record<string, unknown>) {
  const execute = vi.fn(() => Promise.resolve({}));
  const client = {
    query: vi.fn(() => Promise.resolve({ id: itemId, parentId: null, properties: current })),
    execute,
    invalidate: vi.fn(),
  } as unknown as NixClient;
  render(
    <UndoProperties
      client={client}
      workspaceId={workspaceId}
      args={workspaceToolSchema.parse({
        operation: 'set_properties',
        itemId,
        parentId: '',
        title: '',
        markdown: '',
        query: '',
        propertiesJson: '{}',
        specJson: '',
      })}
      title="Outreach"
      written={{ status: 'Doing', owner: 'Sam', due: 'Mon' }}
      previous={{ status: 'To do', owner: null, due: 'Mon' }}
    />,
  );
  return execute;
}

it('puts back only the fields that changed, clearing one that was empty', async () => {
  const execute = show({ status: 'Doing', owner: 'Sam', due: 'Mon', note: 'later edit' });
  await userEvent.click(screen.getByRole('button', { name: /^Undo: Outreach/ }));
  expect(await screen.findByRole('button', { name: 'Undone' })).toBeDisabled();
  expect(execute).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ body: { properties: { status: 'To do', owner: null } } }),
  );
});

it('leaves a field someone has edited since alone, and says so', async () => {
  const execute = show({ status: 'Done', owner: 'Sam', due: 'Mon' });
  await userEvent.click(screen.getByRole('button', { name: /^Undo: Outreach/ }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Not undone');
  expect(execute).not.toHaveBeenCalled();
});
