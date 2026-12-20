import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { PropertyInput } from '@nix/web-collections/properties/property-input';
import { ListCell } from '../../../list/list-cell';
import { ValuePopover } from '@nix/web-collections/properties/value-popover';
import type { PropertyDefinition } from '@nix/web-collections/core/container-model';

const owner = { title: 'Plan', properties: {} };

function setup(type: 'text' | 'date') {
  const property: PropertyDefinition = {
    key: 'f',
    label: 'Field',
    type,
    options: [],
    required: false,
  };
  const onCommit = vi.fn();
  render(
    <ValuePopover item={owner} property={property} density="cell">
      <PropertyInput item={owner} property={property} density="panel" onCommit={onCommit} />
    </ValuePopover>,
  );
  return onCommit;
}

describe('a value popover', () => {
  it('commits typed text and closes on Enter', async () => {
    const person = userEvent.setup();
    const onCommit = setup('text');
    await person.click(screen.getByRole('button', { name: /Field for Plan/ }));
    await person.type(screen.getByRole('textbox', { name: /Field/ }), 'Q3 plan{Enter}');
    expect(onCommit).toHaveBeenCalledWith('Q3 plan');
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('copies a text value from inside the popover', async () => {
    const person = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText');
    const property: PropertyDefinition = {
      key: 'f',
      label: 'Field',
      type: 'text',
      options: [],
      required: false,
    };
    const filled = { title: 'Plan', properties: { f: 'Q3 plan' } };
    render(
      <ValuePopover item={filled} property={property} density="cell">
        <PropertyInput item={filled} property={property} density="panel" onCommit={vi.fn()} />
      </ValuePopover>,
    );
    await person.click(screen.getByRole('button', { name: /^Field for Plan/ }));
    await person.click(screen.getByRole('button', { name: 'Copy Field for Plan' }));
    expect(writeText).toHaveBeenCalledWith('Q3 plan');
  });

  it('closes on Enter in a date field', async () => {
    const person = userEvent.setup();
    const onCommit = setup('date');
    await person.click(screen.getByRole('button', { name: /Field for Plan/ }));
    await person.type(screen.getByLabelText(/Field/, { selector: 'input' }), '2026-03-17{Enter}');
    expect(onCommit).toHaveBeenCalledWith('2026-03-17');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps the popover open to show a refusal when the write behind Enter is refused', async () => {
    const person = userEvent.setup();
    const property: PropertyDefinition = {
      key: 'f',
      label: 'Field',
      type: 'text',
      options: [],
      required: false,
    };
    const onWrite = vi.fn().mockResolvedValueOnce('Field is locked.').mockResolvedValue(null);
    render(
      <ValuePopover item={owner} property={property} density="cell">
        <ListCell item={owner as never} property={property} onWrite={onWrite} density="panel" />
      </ValuePopover>,
    );
    await person.click(screen.getByRole('button', { name: /Field for Plan/ }));
    await person.type(screen.getByRole('textbox', { name: /Field/ }), 'Q3{Enter}');

    expect(await screen.findByText('Field is locked.')).toBeVisible();
    expect(screen.getByRole('dialog')).toBeVisible();

    // A retry that is stored closes it.
    await person.type(screen.getByRole('textbox', { name: /Field/ }), '!{Enter}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });
});
